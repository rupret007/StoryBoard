# StoryBoard — Google OAuth (phase 2B)

This document describes the **integration** Google OAuth flow (Calendar / Gmail / Drive tokens per artist). **Operator sign-in** uses a separate callback and scopes — see `docs/auth-operators.md`.

## Prerequisites in Google Cloud Console

1. Create an OAuth 2.0 Client (Web application).
2. Add **Authorized redirect URIs**:
   - **`GOOGLE_REDIRECT_URI`** — integration connect (e.g. `http://localhost:4000/auth/google/callback`).
   - **`GOOGLE_OPERATOR_REDIRECT_URI`** — operator login (e.g. `http://localhost:4000/auth/operator/google/callback`).
3. The base scopes in `GOOGLE_OAUTH_SCOPES` cover Gmail compose, Calendar events,
   Drive file, and the Google account email (`openid email`). The default
   connect never asks for Gmail read. `gmail.readonly` is requested only when an
   owner chooses **Connect inbox reading** (`access=inbox_read`); see
   [Owner setup for inbox reading](#owner-setup-for-inbox-reading-gmailreadonly).

## Environment

| Variable | Purpose |
|----------|---------|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | OAuth client; required for **real** Google adapters and for exchanging the authorization code. |
| `GOOGLE_REDIRECT_URI` | Must match the callback URL registered in Google Cloud. |
| `GOOGLE_OPERATOR_REDIRECT_URI` | Operator sign-in callback (for example `https://api.example.com/auth/operator/google/callback`). Defaults to a localhost URL in the API, so set it on any deployed host and register the same exact URI in Google Cloud. Separate from `GOOGLE_REDIRECT_URI`. |
| `INTEGRATION_SECRETS_ENCRYPTION_KEY` | Encrypts refresh (and optional access) token material stored in `IntegrationConnection.encryptedSecrets`. Without this, `/integrations/google/authorize` returns 503. |
| `GOOGLE_OAUTH_REFRESH_TOKEN` | **Optional env fallback** when no DB connection exists; assumes scopes equivalent to the connect flow. Ignored whenever `AUTH_DEV_BYPASS` is on, and never used by the inbox reader. |
| `GOOGLE_CALENDAR_DEFAULT_ID` | Calendar id for real adapter (default `primary`). |
| `GOOGLE_DRIVE_ROOT_FOLDER_ID` | Optional parent folder for Drive operations. |

## Flow

1. Signed-in operator opens **`GET {API_URL}/integrations/google/authorize?artistId={id}`** (StoryBoard UI exposes a link; route requires session + an **owner membership** for `artistId`). Add `&access=inbox_read` to ask only for `gmail.readonly` plus `openid` and `email`, with `include_granted_scopes=true` so permissions already granted stay. Any other `access` value is a 400. Both connects use PKCE S256. The verifier is stored in Redis under a single-use nonce. The signed `state` carries that nonce and not the verifier, so the same state cannot be exchanged twice.
2. User signs in and consents; Google redirects to **`GET {API_URL}/auth/google/callback?code=…&state=…`**.
3. API validates `state` (HMAC with `SESSION_SECRET`, includes `operatorId` — must match session), exchanges `code`, **upserts** `IntegrationConnection` with `provider = "google"`, `status = "active"`, and encrypted secrets `{ blob: … }`.
4. User is redirected to **`WEB_URL/?googleConnected=1`** (or `googleError=…` on failure). An inbox-reading connect returns to **`WEB_URL/booking-inbox?googleConnected=1&inboxReading=on`**, or `inboxReading=not_granted` when the owner unticked Gmail read on the consent screen.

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
- **Env fallback:** If no usable connection row, StoryBoard falls back to `GOOGLE_OAUTH_REFRESH_TOKEN` + client id/secret when set; scopes are treated as sufficient for all three surfaces (`scopes: null` path). The fallback is dropped from the integration config whenever `AUTH_DEV_BYPASS` is on, so a Dev login deployment can't reach a real mailbox through it.

## Owner setup for inbox reading (`gmail.readonly`)

The booking inbox **Inbox** card reads the band's last 30 days of mail
(at most 25 messages, subject, sender, date and snippet or plain text only; no
attachments, no stored bodies), sorts it into offers, hold requests, inquiries,
confirmations and advance or logistics mail, and suggests a next step. It never
sends, marks mail read or changes labels. **Draft reply** puts a draft in
Approvals; a person still approves it, and executing it creates a Gmail draft.

Inbox reading is off until all of these are done:

1. **Google Cloud, Data Access (OAuth consent screen).** Add the scope
   `https://www.googleapis.com/auth/gmail.readonly`. Google lists it as a
   **restricted** scope. Keep the existing `gmail.compose`, `calendar.events`,
   `drive.file`, `openid` and `email` scopes.
2. **Testing mode.** While the app's publishing status is *Testing*, add each
   owner's Google account under **Audience, Test users**. Accounts not on the
   list can't grant the scope, and Testing-mode grants expire after 7 days, so
   owners reconnect weekly until the app is verified. Publishing to
   *In production* with a restricted scope requires Google's OAuth verification
   and a security assessment.
3. **API environment.** Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
   `GOOGLE_REDIRECT_URI` (the exact integration callback registered on the
   client, for example `https://api.example.com/auth/google/callback`) and
   `INTEGRATION_SECRETS_ENCRYPTION_KEY` (`openssl rand -base64 32`). Without the
   key, authorize returns 503. `AUTH_DEV_BYPASS` must be off: Dev login can't
   connect Google at all (see below). No new variable is needed.
4. **Reconnect with read access.** A band owner, signed in with Google, opens
   **Booking inbox** and taps **Connect inbox reading**. That authorize link
   asks Google only for `gmail.readonly` (and which account it is).
   `include_granted_scopes=true` keeps compose, Calendar and Drive if they were
   already allowed. StoryBoard saves the granted scopes and turns the reader on
   only when they include `gmail.readonly`.

Notes:

- Only owners can connect, reconnect or turn off inbox reading, and only
  owners see the Inbox list. Members see a short note to ask an owner.
- A later default **Reconnect Gmail** asks only for the base scopes, so it
  turns inbox reading off again. Use **Connect inbox reading** to keep it.
- **Turn off inbox reading** revokes the band's Google grant at Google (this
  also stops Gmail drafts, Calendar and Drive until the owner reconnects),
  deletes the stored tokens, drops `gmail.readonly` from the stored scopes and
  clears the in-memory read cache. Nothing read from the inbox is stored in the
  database.
- Reply checks (`GMAIL_REPLY_SYNC_ENABLED`) use the same read grant, so they
  also need **Connect inbox reading**.
- Email content is untrusted. The classifier is deterministic rules, no model
  reads the mail, text shown on screen has bidi and control characters removed,
  and instructions inside emails are never followed. Logs and audit events
  carry band ids, counts and category tokens only, never senders, subjects or
  bodies.
- The `demo-band` workspace always shows made-up fixture mail.

## Dev login can't use Google

Dev login (`AUTH_DEV_BYPASS`) signs every visitor in as the same shared
operator, so it fails closed for anything that would touch a real Google
account. A Dev login session is marked in its signed session cookie (and also
recognized by the seeded operator email while the bypass is on). For that
session:

- `GET /integrations/google/authorize`, with or without `access=inbox_read`,
  returns **403** with code `dev_login_google_blocked` before any band lookup.
  From the browser it redirects back with `googleError=dev_login_blocked`.
- The Google callback refuses to save a connection.
- Approvals, reply triage, integration status and every other Google read
  resolve to mock adapters, and executing an approval that would use a band's
  real Google connection returns the same 403. No Gmail draft is created.
- A job queued during that request is stamped `originatedFromDevLogin: true`.
  The worker uses mock Google adapters for it, and any job that job queues
  inherits the same stamp. A job queued outside a request, or by a job stamped
  false, is stamped false and uses the band's real Gmail. An invite, approval
  notification, membership, integration, venue or research job that is already
  waiting with no stamp (queued before this stamp existed) still uses mock
  adapters until BullMQ finishes it. On startup, a booking-agent schedule a
  Dev login session armed is removed and is not rewritten as an ordinary job.
- The Inbox card shows a **Preview** badge with made-up mail; Draft reply is a
  preview only and saves nothing.
- The Gmail banner and the Settings status strip show **Preview** and a
  disabled connect button.
- `GOOGLE_OAUTH_REFRESH_TOKEN` is ignored while `AUTH_DEV_BYPASS` is on.

Band access is unchanged: the Dev login operator can only read or switch to
bands it is an actual member of. Every band route checks membership, and
`POST /auth/session/artist` refuses a band without a membership.

## Key generation

For `INTEGRATION_SECRETS_ENCRYPTION_KEY`, prefer **32 bytes of random data, base64-encoded**, for example:

```bash
openssl rand -base64 32
```

A long passphrase is also accepted (derived with scrypt internally); base64 key is recommended.
