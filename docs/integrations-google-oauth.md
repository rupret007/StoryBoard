# StoryBoard — Google OAuth (phase 2B)

This document describes the **integration** Google OAuth flow (Calendar / Gmail / Drive tokens per artist). **Operator sign-in** uses a separate callback and scopes — see `docs/auth-operators.md`.

## Prerequisites in Google Cloud Console

1. Create an OAuth 2.0 Client (Web application).
2. Add **Authorized redirect URIs**:
   - **`GOOGLE_REDIRECT_URI`** — integration connect (e.g. `http://localhost:4000/auth/google/callback`).
   - **`GOOGLE_OPERATOR_REDIRECT_URI`** — operator login (e.g. `http://localhost:4000/auth/operator/google/callback`).
3. The base scopes in `GOOGLE_OAUTH_SCOPES` cover Gmail compose, Calendar events,
   Drive file, and the Google account email (`openid email`). Gmail read access
   is requested only when the deployment enables reply sync.

## Environment

| Variable | Purpose |
|----------|---------|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | OAuth client; required for **real** Google adapters and for exchanging the authorization code. |
| `GOOGLE_REDIRECT_URI` | Must match the callback URL registered in Google Cloud. |
| `GOOGLE_OPERATOR_REDIRECT_URI` | Operator sign-in callback (for example `https://api.example.com/auth/operator/google/callback`). Defaults to a localhost URL in the API, so set it on any deployed host and register the same exact URI in Google Cloud. Separate from `GOOGLE_REDIRECT_URI`. |
| `INTEGRATION_SECRETS_ENCRYPTION_KEY` | Encrypts refresh (and optional access) token material stored in `IntegrationConnection.encryptedSecrets`. Without this, `/integrations/google/authorize` returns 503. |
| `GOOGLE_OAUTH_REFRESH_TOKEN` | **Optional env fallback** when no DB connection exists; assumes scopes equivalent to the connect flow. |
| `GOOGLE_CALENDAR_DEFAULT_ID` | Calendar id for real adapter (default `primary`). |
| `GOOGLE_DRIVE_ROOT_FOLDER_ID` | Optional parent folder for Drive operations. |

## Flow

1. Signed-in operator opens **`GET {API_URL}/integrations/google/authorize?artistId={id}`** (StoryBoard UI exposes a link; route requires session + an **owner membership** for `artistId`).
2. User signs in and consents; Google redirects to **`GET {API_URL}/auth/google/callback?code=…&state=…`**.
3. API validates `state` (HMAC with `SESSION_SECRET`, includes `operatorId` — must match session), exchanges `code`, **upserts** `IntegrationConnection` with `provider = "google"`, `status = "active"`, and encrypted secrets `{ blob: … }`.
4. User is redirected to **`WEB_URL/?googleConnected=1`** (or `googleError=…` on failure).

The callback saves the verified email of the authorized Google account as the
connection's `accountLabel`. On reconnect it replaces the old label. If Google
does not provide a verifiable email, the connection can still succeed with an
empty label. Existing connections pick up a label the next time an owner
reconnects.

On a booking morning, owners reconnect from the amber **Reconnect Gmail**
banner. That uses this same authorize route, replaces stored tokens, and
sends nothing. Operator steps are in [`MORNING.md`](MORNING.md).

## Connection vs env gating

- **Per-artist:** If an active `IntegrationConnection` exists for `google`, refresh token and **recorded `scopes`** determine whether Gmail, Calendar, and Drive use **real** or **mock** adapters (see `build-registry.ts` + `scopeAllows`).
- **Env fallback:** If no usable connection row, StoryBoard falls back to `GOOGLE_OAUTH_REFRESH_TOKEN` + client id/secret when set; scopes are treated as sufficient for all three surfaces (`scopes: null` path).

## Key generation

For `INTEGRATION_SECRETS_ENCRYPTION_KEY`, prefer **32 bytes of random data, base64-encoded**, for example:

```bash
openssl rand -base64 32
```

A long passphrase is also accepted (derived with scrypt internally); base64 key is recommended.
