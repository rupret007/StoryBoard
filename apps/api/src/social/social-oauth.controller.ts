import { Controller, Get, Query, Req, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  isDemoBand,
  planMetaPageBind,
  requireSocialApiUrl,
  resolveSocialVoice,
  storedAdapterMode,
  type MetaPageCandidate,
  type SocialPlatform
} from "@storyboard/shared";
import { AuthService } from "../auth/auth.service";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import { SecretBox } from "../integrations/crypto/secret-box";
import { verifyOAuthState } from "../integrations/oauth-state";
import { PrismaService } from "../prisma/prisma.service";
import {
  META_CONNECTION_PROVIDER,
  TIKTOK_CONNECTION_PROVIDER,
  TIKTOK_OAUTH_TOKEN,
  YOUTUBE_PUBLISH_CONNECTION_PROVIDER,
  GOOGLE_TOKEN_URL
} from "./social.constants";

const STATE_TTL_MS = 15 * 60 * 1000;
const OAUTH_FETCH_TIMEOUT_MS = 10_000;
const PAGE_SELECTION_TTL_MS = 15 * 60 * 1000;

@Controller("auth")
export class SocialOAuthController {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly secretBox: SecretBox,
    private readonly auth: AuthService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  @Get("meta/callback")
  async metaCallback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") oauthError: string | undefined,
    @Req() req: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply
  ) {
    return this.finish(
      reply,
      req,
      code,
      state,
      oauthError,
      META_CONNECTION_PROVIDER,
      async (tokenCode, redirectUri) => {
        const appId = this.config.get<string>("META_APP_ID")?.trim();
        const secret = this.config.get<string>("META_APP_SECRET")?.trim();
        if (!appId || !secret) throw new Error("meta_not_configured");
        const url = new URL("https://graph.facebook.com/v23.0/oauth/access_token");
        url.searchParams.set("client_id", appId);
        url.searchParams.set("client_secret", secret);
        url.searchParams.set("redirect_uri", redirectUri);
        url.searchParams.set("code", tokenCode);
        const shortLived = await this.oauthFetch(url);
        const shortData = (await shortLived.json()) as Record<string, unknown>;
        if (!shortLived.ok || typeof shortData.access_token !== "string") {
          throw new Error("meta_token_exchange_failed");
        }
        const longUrl = new URL("https://graph.facebook.com/v23.0/oauth/access_token");
        longUrl.searchParams.set("grant_type", "fb_exchange_token");
        longUrl.searchParams.set("client_id", appId);
        longUrl.searchParams.set("client_secret", secret);
        longUrl.searchParams.set("fb_exchange_token", shortData.access_token);
        const longLived = await this.oauthFetch(longUrl);
        const longData = (await longLived.json()) as Record<string, unknown>;
        const userToken = longLived.ok && typeof longData.access_token === "string" ? longData.access_token : shortData.access_token;
        const pages = await this.oauthFetch(
          "https://graph.facebook.com/v23.0/me/accounts?fields=id,name,access_token,instagram_business_account",
          { headers: { Authorization: `Bearer ${userToken}` } }
        );
        const pageData = (await pages.json()) as { data?: Array<Record<string, unknown>> };
        if (!pages.ok) throw new Error("meta_page_unavailable");
        const candidates: MetaPageCandidate[] = [];
        for (const page of pageData.data ?? []) {
          if (typeof page?.id !== "string" || typeof page.access_token !== "string" || typeof page.name !== "string") continue;
          const ig = page.instagram_business_account as { id?: string } | undefined;
          let instagramUsername: string | null = null;
          if (ig?.id) {
            const profile = await this.oauthFetch(
              `https://graph.facebook.com/v23.0/${encodeURIComponent(ig.id)}?fields=id,username`,
              { headers: { Authorization: `Bearer ${page.access_token}` } }
            );
            const profileData = await profile.json() as Record<string, unknown>;
            if (!profile.ok || profileData.id !== ig.id || typeof profileData.username !== "string") {
              throw new Error("instagram_account_unavailable");
            }
            instagramUsername = profileData.username;
          }
          candidates.push({
            id: page.id,
            name: page.name,
            accessToken: page.access_token,
            instagramBusinessId: ig?.id ?? null,
            instagramUsername
          });
        }
        const plan = planMetaPageBind(candidates);
        if (plan.action === "none") throw new Error("meta_select_one_page");
        const scopes = String(shortData.scope ?? "").split(",").filter(Boolean);
        if (plan.action === "pick") {
          return {
            secrets: { v: 1 as const, accessToken: userToken },
            accountLabel: "Choose a Facebook Page",
            scopes,
            accounts: [],
            pendingPages: candidates
          };
        }
        const page = plan.page;
        const accounts: Array<{ platform: SocialPlatform; externalAccountId: string; accountLabel: string }> = [
          { platform: "facebook", externalAccountId: page.id, accountLabel: page.name }
        ];
        if (page.instagramBusinessId && page.instagramUsername) {
          accounts.push({
            platform: "instagram",
            externalAccountId: page.instagramBusinessId,
            accountLabel: page.instagramUsername
          });
        }
        return {
          secrets: {
            v: 1 as const,
            accessToken: userToken,
            pageAccessToken: page.accessToken,
            pageId: page.id,
            instagramBusinessId: page.instagramBusinessId ?? undefined
          },
          accountLabel: page.name,
          scopes,
          accounts
        };
      },
      `${this.apiOrigin()}/auth/meta/callback`
    );
  }

  @Get("youtube-publish/callback")
  async youtubeCallback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") oauthError: string | undefined,
    @Req() req: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply
  ) {
    const apiUrl = this.apiOrigin();
    const redirect = this.config.get<string>("YOUTUBE_PUBLISH_REDIRECT_URI")?.trim()
      ?? `${apiUrl}/auth/youtube-publish/callback`;
    return this.finish(
      reply,
      req,
      code,
      state,
      oauthError,
      YOUTUBE_PUBLISH_CONNECTION_PROVIDER,
      async (tokenCode) => {
        const clientId = (
          this.config.get<string>("YOUTUBE_CLIENT_ID") ?? this.config.get<string>("GOOGLE_CLIENT_ID")
        )?.trim();
        const clientSecret = (
          this.config.get<string>("YOUTUBE_CLIENT_SECRET") ?? this.config.get<string>("GOOGLE_CLIENT_SECRET")
        )?.trim();
        if (!clientId || !clientSecret) throw new Error("youtube_not_configured");
        const response = await this.oauthFetch(GOOGLE_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code: tokenCode,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirect,
            grant_type: "authorization_code"
          })
        });
        const data = (await response.json()) as Record<string, unknown>;
        if (!response.ok || typeof data.refresh_token !== "string" || typeof data.access_token !== "string") {
          throw new Error("youtube_token_exchange_failed");
        }
        const channelResponse = await this.oauthFetch("https://www.googleapis.com/youtube/v3/channels?part=id,snippet&mine=true", {
          headers: { Authorization: `Bearer ${data.access_token}` }
        });
        const channelData = await channelResponse.json() as { items?: Array<{ id?: string; snippet?: { title?: string } }> };
        const channel = channelData.items?.[0];
        if (!channelResponse.ok || channelData.items?.length !== 1 || !channel?.id || !channel.snippet?.title) {
          throw new Error("youtube_channel_unavailable");
        }
        return {
          secrets: {
            v: 1 as const,
            refreshToken: data.refresh_token,
            accessToken: data.access_token,
            channelId: channel.id
          },
          accountLabel: channel.snippet.title,
          scopes: typeof data.scope === "string" ? data.scope.split(" ").filter(Boolean) : [],
          accounts: [{ platform: "youtube" as const, externalAccountId: channel.id, accountLabel: channel.snippet.title }]
        };
      },
      redirect
    );
  }

  @Get("tiktok/callback")
  async tiktokCallback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") oauthError: string | undefined,
    @Req() req: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply
  ) {
    const apiUrl = this.apiOrigin();
    const redirect = `${apiUrl}/auth/tiktok/callback`;
    return this.finish(
      reply,
      req,
      code,
      state,
      oauthError,
      TIKTOK_CONNECTION_PROVIDER,
      async (tokenCode) => {
        const key = this.config.get<string>("TIKTOK_CLIENT_KEY")?.trim();
        const secret = this.config.get<string>("TIKTOK_CLIENT_SECRET")?.trim();
        if (!key || !secret) throw new Error("tiktok_not_configured");
        const response = await this.oauthFetch(TIKTOK_OAUTH_TOKEN, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_key: key,
            client_secret: secret,
            code: tokenCode,
            grant_type: "authorization_code",
            redirect_uri: redirect
          })
        });
        const data = (await response.json()) as Record<string, unknown>;
        if (!response.ok || typeof data.access_token !== "string" || typeof data.open_id !== "string") {
          throw new Error("tiktok_token_exchange_failed");
        }
        const profileResponse = await this.oauthFetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name", {
          headers: { Authorization: `Bearer ${data.access_token}` }
        });
        const profile = await profileResponse.json() as { data?: { user?: { open_id?: string; display_name?: string } }; error?: { code?: string } };
        const user = profile.data?.user;
        if (!profileResponse.ok || profile.error?.code !== "ok" || user?.open_id !== data.open_id || !user.display_name) {
          throw new Error("tiktok_account_unavailable");
        }
        return {
          secrets: {
            v: 1 as const,
            accessToken: data.access_token,
            refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : undefined,
            openId: typeof data.open_id === "string" ? data.open_id : undefined
          },
          accountLabel: user.display_name,
          scopes: typeof data.scope === "string" ? data.scope.split(",").filter(Boolean) : [],
          accounts: [{ platform: "tiktok" as const, externalAccountId: data.open_id, accountLabel: user.display_name }]
        };
      },
      redirect
    );
  }

  private async finish(
    reply: FastifyReply,
    req: FastifyRequest,
    code: string | undefined,
    state: string | undefined,
    oauthError: string | undefined,
    provider: string,
    exchange: (code: string, redirectUri: string) => Promise<{
      secrets: Record<string, unknown>;
      accountLabel: string;
      scopes: string[];
      accounts: Array<{ platform: SocialPlatform; externalAccountId: string; accountLabel: string }>;
      pendingPages?: MetaPageCandidate[];
    }>,
    redirectUri: string
  ) {
    const webUrl = this.config.getOrThrow<string>("WEB_URL");
    const fail = (reason: string) =>
      reply.redirect(`${webUrl}/social?connectError=${encodeURIComponent(reason)}`);
    if (oauthError) return fail("provider_authorization_failed");
    if (!code?.trim() || !state?.trim()) return fail("missing_code_or_state");
    if (!this.secretBox.configured()) return fail("encryption_not_configured");
    const st = verifyOAuthState(state, this.config.getOrThrow<string>("SESSION_SECRET"), STATE_TTL_MS);
    if (!st) return fail("invalid_state");
    const operator = await this.auth.operatorFromRequestCookies(req);
    if (!operator || operator.id !== st.operatorId) return fail("session_mismatch");
    try {
      await this.membership.assertMembership(operator.id, st.artistId);
      await this.roles.assertOwner(operator.id, st.artistId);
      const exchanged = await exchange(code.trim(), redirectUri);
      if (exchanged.pendingPages && exchanged.pendingPages.length > 1) {
        const selection = await this.prisma.client.socialPageSelection.create({
          data: {
            artistId: st.artistId,
            operatorId: operator.id,
            encryptedPayload: this.secretBox.encryptJson({
              v: 1,
              scopes: exchanged.scopes,
              userAccessToken: typeof exchanged.secrets.accessToken === "string" ? exchanged.secrets.accessToken : undefined,
              pages: exchanged.pendingPages
            }),
            expiresAt: new Date(Date.now() + PAGE_SELECTION_TTL_MS)
          }
        });
        await this.prisma.client.auditEvent.create({
          data: {
            artistId: st.artistId,
            aggregateType: "SocialPageSelection",
            aggregateId: selection.id,
            action: "social.connection.page_picker",
            actorLabel: operator.email,
            actorOperatorId: operator.id,
            metadata: {
              provider,
              pageCount: exchanged.pendingPages.length,
              pageNames: exchanged.pendingPages.map((page) => page.name)
            }
          }
        });
        return reply.redirect(`${webUrl}/social?pagePicker=${encodeURIComponent(selection.id)}`);
      }
      const blob = this.secretBox.encryptJson(exchanged.secrets);
      await this.prisma.client.$transaction(async (tx) => {
        const artist = await tx.artist.findUniqueOrThrow({ where: { id: st.artistId } });
        const accountMode = isDemoBand(artist) || storedAdapterMode(artist.socialAdapterMode) !== "real" ? "mock" : "real";
        const connection = await tx.integrationConnection.upsert({
          where: { artistId_provider: { artistId: st.artistId, provider } },
          create: {
            artistId: st.artistId,
            provider,
            status: "active",
            accountLabel: exchanged.accountLabel,
            scopes: exchanged.scopes,
            encryptedSecrets: { blob }
          },
          update: {
            status: "active",
            healthStatus: null, healthCheckedAt: null, healthDetail: null,
            accountLabel: exchanged.accountLabel,
            scopes: exchanged.scopes,
            encryptedSecrets: { blob },
            updatedAt: new Date()
          }
        });
        for (const account of exchanged.accounts) {
          await tx.socialAccount.upsert({
            where: { artistId_platform: { artistId: st.artistId, platform: account.platform } },
            create: { artistId: st.artistId, ...account, voiceKey: resolveSocialVoice(artist.name), status: "active", scopes: exchanged.scopes, adapterMode: accountMode },
            update: { ...account, voiceKey: resolveSocialVoice(artist.name), status: "active", scopes: exchanged.scopes, adapterMode: accountMode }
          });
        }
        await tx.auditEvent.create({
          data: {
            artistId: st.artistId,
            aggregateType: "IntegrationConnection",
            aggregateId: connection.id,
            action: "social.connection.connected",
            actorLabel: operator.email,
            actorOperatorId: operator.id,
            metadata: { provider, platforms: exchanged.accounts.map((account) => account.platform) }
          }
        });
      });
      return reply.redirect(`${webUrl}/social?connected=${encodeURIComponent(provider)}`);
    } catch {
      return fail("connect_failed");
    }
  }

  private apiOrigin(): string {
    return requireSocialApiUrl({
      apiUrl: this.config.get<string>("API_URL"),
      adapterMode: this.config.get<string>("SOCIAL_ADAPTER") === "real" ? "real" : "mock"
    });
  }

  private oauthFetch(url: string | URL, init?: RequestInit): Promise<Response> {
    return fetch(url, { ...init, signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS) });
  }
}
