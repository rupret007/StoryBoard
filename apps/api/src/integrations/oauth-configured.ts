import { cred } from "./build-registry";

export type GoogleOauthConnectEnv = {
  GOOGLE_CLIENT_ID?: string | undefined;
  GOOGLE_CLIENT_SECRET?: string | undefined;
  GOOGLE_REDIRECT_URI?: string | undefined;
  INTEGRATION_SECRETS_ENCRYPTION_KEY?: string | undefined;
  INTEGRATION_SECRETS_KEYS?: string | undefined;
};

/** True only when Google authorize can start. Placeholders and blank values stay unconfigured. */
export function googleOauthConnectConfigured(env: GoogleOauthConnectEnv): boolean {
  return Boolean(
    cred(env.GOOGLE_CLIENT_ID) &&
    cred(env.GOOGLE_CLIENT_SECRET) &&
    cred(env.GOOGLE_REDIRECT_URI) &&
    (cred(env.INTEGRATION_SECRETS_ENCRYPTION_KEY) || cred(env.INTEGRATION_SECRETS_KEYS))
  );
}
