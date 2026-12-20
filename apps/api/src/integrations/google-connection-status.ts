import type { ConfigService } from "@nestjs/config";
import type { PrismaService } from "../prisma/prisma.service";
import type { RequestOperator } from "../auth/request-operator";
import { googleOauthConnectConfigured } from "./oauth-configured";
import { GMAIL_READONLY_SCOPE, GOOGLE_CONNECTION_PROVIDER } from "./google-oauth.constants";
import { GOOGLE_RECONNECT_REQUIRED_STATUS } from "./google-auth-health";

/** Read only the signed-in operator's Gmail controls. No provider or token refresh. */
export async function googleConnectionStatus(
  db: PrismaService["client"], c: ConfigService, operator: RequestOperator, id: string
) {
  const devLogin = operator.devBypass === true;
  const [conn, personal] = await Promise.all([
    db.integrationConnection.findUnique({
      where: { artistId_provider: { artistId: id, provider: GOOGLE_CONNECTION_PROVIDER } },
      select: { status: true, accountLabel: true, scopes: true, encryptedSecrets: true }
    }),
    devLogin ? null : db.personalGoogleConnection.findUnique({
      where: { artistId_operatorId: { artistId: id, operatorId: operator.id } },
      select: { status: true, accountLabel: true, useForSending: true }
    })
  ]);
  const scopes = conn?.scopes ?? [];
  const readGranted = scopes.includes(GMAIL_READONLY_SCOPE);
  const replySyncOn = Boolean(c.get<boolean>("GMAIL_REPLY_SYNC_ENABLED"));
  return {
    personalGoogleConnection: personal,
    canMoveBandGoogleToPersonal: !personal && !devLogin && conn?.status === "active" && Boolean(conn.encryptedSecrets) &&
      Boolean(conn.accountLabel && conn.accountLabel.trim().toLowerCase() === operator.email?.trim().toLowerCase()) && scopes.includes("https://www.googleapis.com/auth/gmail.compose"),
    googleConnection: {
      status: conn?.status ?? "absent",
      provider: GOOGLE_CONNECTION_PROVIDER,
      scopes: conn?.scopes ?? [],
      accountLabel: conn?.accountLabel ?? null,
      hasEncryptedSecrets: Boolean(conn?.encryptedSecrets),
      reconnectRequired:
        conn?.status === GOOGLE_RECONNECT_REQUIRED_STATUS ||
        (Boolean(c.get<boolean>("GMAIL_REPLY_SYNC_ENABLED")) &&
          conn?.status === "active" &&
          !(conn.scopes ?? []).includes(GMAIL_READONLY_SCOPE)),
      readAccessGranted: conn?.status === "active" && readGranted,
      /** Reconnecting should ask for Gmail read again (reply sync or inbox reading needs it). */
      readAccessNeeded:
        (replySyncOn && conn?.status === "active" && !readGranted) ||
        (conn?.status === GOOGLE_RECONNECT_REQUIRED_STATUS && readGranted)
    },
    /** Dev login is a shared preview session: Google connect is refused for it. */
    googleConnectBlocked: devLogin ? ("dev_login" as const) : null,
    googleOauthConfigured: googleOauthConnectConfigured({
      GOOGLE_CLIENT_ID: c.get<string>("GOOGLE_CLIENT_ID"),
      GOOGLE_CLIENT_SECRET: c.get<string>("GOOGLE_CLIENT_SECRET"),
      GOOGLE_REDIRECT_URI: c.get<string>("GOOGLE_REDIRECT_URI"),
      INTEGRATION_SECRETS_ENCRYPTION_KEY: c.get<string>("INTEGRATION_SECRETS_ENCRYPTION_KEY"),
      INTEGRATION_SECRETS_KEYS: c.get<string>("INTEGRATION_SECRETS_KEYS")
    })
  };
}
