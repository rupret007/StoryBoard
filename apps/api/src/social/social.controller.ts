import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyReply, FastifyRequest } from "fastify";
import { requireSocialApiUrl, socialConnectProviderSchema, YOUTUBE_MANAGE_SCOPE } from "@storyboard/shared";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { assertNotDevLogin } from "../auth/dev-login-guard";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { signOAuthState } from "../integrations/oauth-state";
import {
  META_OAUTH_SCOPES,
  TIKTOK_OAUTH_AUTHORIZE,
  TIKTOK_OAUTH_SCOPES
} from "./social.constants";
import { SocialMediaService } from "./social-media.service";
import { SocialService } from "./social.service";

@Controller("social")
@UseGuards(SessionAuthGuard)
export class SocialController {
  constructor(
    private readonly social: SocialService,
    private readonly media: SocialMediaService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly config: ConfigService
  ) {}

  private async artistId(
    operator: RequestOperator,
    req: FastifyRequest,
    headerArtistId?: string
  ) {
    return this.membership.resolveArtistId(
      operator.id,
      req.storyboardSession ?? null,
      headerArtistId
    );
  }

  @Get()
  async workspace(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    const role = await this.roles.getRole(operator.id, artistId);
    return this.social.workspace(artistId, role !== "viewer");
  }

  @Get("posts/:id")
  async getPost(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.social.getPost(artistId, id);
  }

  /** Saved private uploads this band may release again without another upload. No provider call. */
  @Get("youtube/uploads")
  async youtubeUploads(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.social.youtubeUploads(artistId);
  }

  /** Owner-only provider read for one saved result. It cannot upload, publish or resend. */
  @Post("posts/:id/youtube-check")
  async checkYouTube(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    assertNotDevLogin(operator);
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.social.checkYouTube(artistId, id, body, { label: operator.email, operatorId: operator.id });
  }

  @Post("media")
  async initMedia(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.media.init(artistId, body);
  }

  @Put("media/:id/chunks")
  async uploadChunk(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Headers("content-range") contentRange?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const raw = req.body;
    const bytes = Buffer.isBuffer(raw)
      ? raw
      : raw instanceof Uint8Array
        ? raw
        : null;
    if (!bytes) {
      throw new BadRequestException("Send the file chunk as application/octet-stream.");
    }
    return this.media.appendChunk(artistId, id, contentRange, bytes);
  }

  @Post("media/:id/complete")
  async completeMedia(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.media.complete(artistId, id);
  }

  @Get("media/:id/file")
  async mediaFile(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply,
    @Headers("x-artist-id") artistHeader?: string,
    @Query("artistId") tabArtistId?: unknown
  ) {
    // Native media elements cannot set the band header. Resolve the rendered
    // tab explicitly, then enforce the same membership and file ownership.
    if (tabArtistId !== undefined && (typeof tabArtistId !== "string" ||
      !tabArtistId.trim() || tabArtistId !== tabArtistId.trim() ||
      (artistHeader !== undefined && artistHeader !== tabArtistId))) {
      throw new BadRequestException("Check the selected band.");
    }
    const artistId = await this.artistId(operator, req, tabArtistId ?? artistHeader);
    await this.roles.assertCanRead(operator.id, artistId);
    const file = await this.media.openForArtist(artistId, id);
    return reply
      .header("Cache-Control", "private, no-store")
      .header("Content-Type", file.mimeType)
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "sandbox")
      .header("Content-Length", String(file.byteSize))
      .header("Content-Disposition", `inline; filename="${file.filename.replace(/"/g, "")}"`)
      .send(file.stream);
  }

  @Post("drops")
  async createDrop(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.social.createDrop(artistId, body, {
      label: operator.email,
      operatorId: operator.id
    });
  }

  /** Owner-only sweep of ready posts through the Controlled Automation dial. Approve first does nothing here. */
  @Post("auto-posts/run")
  async runAutoPosts(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.social.processScheduledAutoPosts(artistId);
  }

  @Post("save-draft")
  async saveDraft(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.social.saveDraft(artistId, body, { operatorId: operator.id, label: operator.email });
  }

  @Post("approve-and-post")
  async approveAndPost(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.social.approveAndPost(artistId, body, {
      label: operator.email,
      operatorId: operator.id
    });
  }

  @Get("connect/:provider/start")
  async connectStart(
    @Param("provider") providerRaw: string,
    @Query("artistId") queryArtistId: string | undefined,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const parsed = socialConnectProviderSchema.safeParse(providerRaw);
    if (!parsed.success) {
      throw new BadRequestException("Unknown social provider");
    }
    const artistId = await this.artistId(operator, req, queryArtistId ?? artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    const apiUrl = requireSocialApiUrl({
      apiUrl: this.config.get<string>("API_URL"),
      adapterMode: this.config.get<string>("SOCIAL_ADAPTER") === "real" ? "real" : "mock"
    });
    const state = signOAuthState(
      { artistId, issuedAt: Date.now(), operatorId: operator.id },
      this.config.getOrThrow<string>("SESSION_SECRET")
    );
    if (parsed.data === "meta") {
      const appId = this.config.get<string>("META_APP_ID")?.trim();
      if (!appId) {
        throw new ServiceUnavailableException("META_APP_ID is not configured");
      }
      const redirect = `${apiUrl}/auth/meta/callback`;
      const params = new URLSearchParams({
        client_id: appId,
        redirect_uri: redirect,
        state,
        scope: META_OAUTH_SCOPES,
        response_type: "code"
      });
      return reply.redirect(`https://www.facebook.com/v23.0/dialog/oauth?${params.toString()}`);
    }
    if (parsed.data === "youtube_publish") {
      const clientId = (
        this.config.get<string>("YOUTUBE_CLIENT_ID") ?? this.config.get<string>("GOOGLE_CLIENT_ID")
      )?.trim();
      if (!clientId) {
        throw new ServiceUnavailableException("YOUTUBE_CLIENT_ID or GOOGLE_CLIENT_ID is not configured");
      }
      const redirect = this.config.get<string>("YOUTUBE_PUBLISH_REDIRECT_URI")?.trim()
        ?? `${apiUrl}/auth/youtube-publish/callback`;
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirect,
        response_type: "code",
        // One scope covers channel reads, uploads, visibility updates, captions and thumbnails.
        scope: YOUTUBE_MANAGE_SCOPE,
        access_type: "offline",
        prompt: "consent",
        state
      });
      return reply.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
    }
    const key = this.config.get<string>("TIKTOK_CLIENT_KEY")?.trim();
    if (!key) {
      throw new ServiceUnavailableException("TIKTOK_CLIENT_KEY is not configured");
    }
    const redirect = `${apiUrl}/auth/tiktok/callback`;
    const params = new URLSearchParams({
      client_key: key,
      redirect_uri: redirect,
      response_type: "code",
      scope: TIKTOK_OAUTH_SCOPES,
      state
    });
    return reply.redirect(`${TIKTOK_OAUTH_AUTHORIZE}?${params.toString()}`);
  }
}
