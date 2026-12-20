/**
 * Provider calls for stored band credentials: revoke on Disconnect and a
 * read-only health check. Tokens go in headers or form bodies only, never in a
 * URL, log line, error message, or audit record.
 */

export const CREDENTIAL_PROVIDERS = ["google", "meta", "youtube_publish", "tiktok"] as const;
export type CredentialProvider = (typeof CREDENTIAL_PROVIDERS)[number];

export function isCredentialProvider(value: unknown): value is CredentialProvider {
  return typeof value === "string" && (CREDENTIAL_PROVIDERS as readonly string[]).includes(value);
}

export type StoredProviderSecrets = {
  accessToken?: string | undefined;
  refreshToken?: string | undefined;
  pageAccessToken?: string | undefined;
};

export type ProviderClientEnv = {
  GOOGLE_CLIENT_ID?: string | undefined;
  GOOGLE_CLIENT_SECRET?: string | undefined;
  YOUTUBE_CLIENT_ID?: string | undefined;
  YOUTUBE_CLIENT_SECRET?: string | undefined;
  TIKTOK_CLIENT_KEY?: string | undefined;
  TIKTOK_CLIENT_SECRET?: string | undefined;
};

/** revoked: provider confirmed. already_revoked: provider says the token is already dead. */
export type RevokeOutcome = "revoked" | "already_revoked" | "not_confirmed" | "no_token" | "kept_shared_grant";

export type TokenHealthStatus = "healthy" | "needs_reconnect" | "unreachable" | "unreadable";
export type TokenHealth = { status: TokenHealthStatus; detail: string };

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const PROVIDER_TIMEOUT_MS = 10_000;
const META_GRAPH = "https://graph.facebook.com/v23.0";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const TIKTOK_REVOKE_URL = "https://open.tiktokapis.com/v2/oauth/revoke/";
const TIKTOK_USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/?fields=open_id";

const PROVIDER_LABEL: Record<CredentialProvider, string> = {
  google: "Google",
  meta: "Facebook",
  youtube_publish: "YouTube",
  tiktok: "TikTok"
};

export function providerLabel(provider: CredentialProvider): string {
  return PROVIDER_LABEL[provider];
}

function cred(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed !== "replace-me" ? trimmed : undefined;
}

function googleClient(provider: CredentialProvider, env: ProviderClientEnv) {
  const clientId = provider === "youtube_publish" ? cred(env.YOUTUBE_CLIENT_ID) ?? cred(env.GOOGLE_CLIENT_ID) : cred(env.GOOGLE_CLIENT_ID);
  const clientSecret = provider === "youtube_publish"
    ? cred(env.YOUTUBE_CLIENT_SECRET) ?? cred(env.GOOGLE_CLIENT_SECRET)
    : cred(env.GOOGLE_CLIENT_SECRET);
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** OAuth client id a provider's grant belongs to; two rows on one client and one login share a grant. */
export function grantClientId(provider: CredentialProvider, env: ProviderClientEnv): string {
  if (provider === "google" || provider === "youtube_publish") return `google:${googleClient(provider, env)?.clientId ?? "unset"}`;
  return provider;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed = await response.json() as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function metaTokenDead(body: Record<string, unknown>): boolean {
  const error = body.error as { code?: unknown; type?: unknown } | undefined;
  return error?.code === 190 || error?.code === 102 || error?.type === "OAuthException" && error?.code === 200;
}

/**
 * Revokes the stored grant at the provider. Any provider error other than
 * "already revoked" is `not_confirmed`; the caller still deletes local rows.
 */
export async function revokeProviderCredential(input: {
  provider: CredentialProvider;
  secrets: StoredProviderSecrets;
  env: ProviderClientEnv;
  fetch?: FetchLike;
}): Promise<RevokeOutcome> {
  const doFetch = input.fetch ?? ((url, init) => fetch(url, init));
  const signal = () => AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
  const { provider, secrets } = input;
  try {
    if (provider === "google" || provider === "youtube_publish") {
      const token = cred(secrets.refreshToken) ?? cred(secrets.accessToken);
      if (!token) return "no_token";
      // The SDK's revokeToken puts the token in the URL. Use Google's form
      // endpoint so network instrumentation sees only a fixed path.
      const response = await doFetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }),
        signal: signal()
      });
      if (response.ok) return "revoked";
      const body = await readJson(response);
      return body.error === "invalid_token" || body.error === "invalid_grant" ? "already_revoked" : "not_confirmed";
    }
    if (provider === "meta") {
      // DELETE /me/permissions needs the user token; a Page token cannot remove the app.
      const token = cred(secrets.accessToken);
      if (!token) return cred(secrets.pageAccessToken) ? "not_confirmed" : "no_token";
      const response = await doFetch(`${META_GRAPH}/me/permissions`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        signal: signal()
      });
      const body = await readJson(response);
      if (response.ok && body.success === true) return "revoked";
      return metaTokenDead(body) ? "already_revoked" : "not_confirmed";
    }
    const token = cred(secrets.accessToken) ?? cred(secrets.refreshToken);
    const key = cred(input.env.TIKTOK_CLIENT_KEY);
    const secret = cred(input.env.TIKTOK_CLIENT_SECRET);
    if (!token) return "no_token";
    if (!key || !secret) return "not_confirmed";
    const response = await doFetch(TIKTOK_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_key: key, client_secret: secret, token }),
      signal: signal()
    });
    const body = await readJson(response);
    const error = typeof body.error === "string" ? body.error : (body.error as { code?: unknown } | undefined)?.code;
    if (response.ok && (!error || error === "ok")) return "revoked";
    return error === "invalid_token" || error === "access_token_invalid" ? "already_revoked" : "not_confirmed";
  } catch {
    return "not_confirmed";
  }
}

/**
 * Read-only health check. Google and YouTube exchange the refresh token
 * (Google keeps the refresh token unchanged); Facebook and TikTok read the
 * account id. Nothing is posted or stored by the provider call.
 */
export async function checkProviderCredential(input: {
  provider: CredentialProvider;
  secrets: StoredProviderSecrets;
  env: ProviderClientEnv;
  fetch?: FetchLike;
}): Promise<TokenHealth> {
  const doFetch = input.fetch ?? ((url, init) => fetch(url, init));
  const { provider, secrets } = input;
  const label = providerLabel(provider);
  const reconnect = { status: "needs_reconnect" as const, detail: `${label} no longer accepts this connection. Reconnect before a live post or send.` };
  const unreachable = { status: "unreachable" as const, detail: `${label} could not be reached. The connection was kept; nothing was posted.` };
  try {
    if (provider === "google" || provider === "youtube_publish") {
      const token = cred(secrets.refreshToken);
      const client = googleClient(provider, input.env);
      if (!token) return { status: "needs_reconnect", detail: `No ${label} refresh token is saved. Reconnect ${label}.` };
      if (!client) return { status: "unreadable", detail: `${label} OAuth client settings are missing on this server.` };
      const response = await doFetch(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, refresh_token: token, grant_type: "refresh_token" }),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
      });
      if (response.ok) return { status: "healthy", detail: `${label} accepted this connection.` };
      const body = await readJson(response);
      return body.error === "invalid_grant" || body.error === "unauthorized_client" || response.status === 401 ? reconnect : unreachable;
    }
    if (provider === "meta") {
      const token = cred(secrets.pageAccessToken) ?? cred(secrets.accessToken);
      if (!token) return { status: "needs_reconnect", detail: "No Facebook Page token is saved. Reconnect Facebook." };
      const response = await doFetch(`${META_GRAPH}/me?fields=id`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
      });
      if (response.ok) return { status: "healthy", detail: "Facebook accepted this Page token." };
      const body = await readJson(response);
      return metaTokenDead(body) || response.status === 401 ? reconnect : unreachable;
    }
    const token = cred(secrets.accessToken);
    if (!token) return { status: "needs_reconnect", detail: "No TikTok token is saved. Reconnect TikTok." };
    const response = await doFetch(TIKTOK_USER_INFO_URL, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
    });
    if (response.ok) return { status: "healthy", detail: "TikTok accepted this connection." };
    return response.status === 401 ? reconnect : unreachable;
  } catch {
    return unreachable;
  }
}
