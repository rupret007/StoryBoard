# Google OAuth app verification checklist

Long-lead item for Round 4. Outside bands cannot connect Gmail until Google
verifies the BandDuder OAuth app for the Gmail **restricted** scopes. This page
tracks that work. It is a checklist, not evidence: tick an item only when the
artifact or Google's confirmation exists, and record where it lives.

Until verification is complete:

- Keep the OAuth consent screen limited to named test users (the pilot bands'
  own Google accounts). An unverified app caps sign-ups and shows an
  "unverified app" warning.
- In **Testing** publishing status, Google expires refresh tokens after about
  7 days. BandDuder marks the connection `reconnect_required` and the nightly
  token-health job records `needs_reconnect`. Expect weekly reconnects.
- The public site does not name Gmail or any social platform
  (`apps/web/test/public-leakage-guard.test.mjs`). Update `LIVE_PUBLIC_PLATFORMS`
  there only after a platform is live for outside bands.

## Scopes BandDuder requests

Source: `apps/api/src/integrations/google-oauth.constants.ts` and
`apps/api/src/social/social.constants.ts`.

| Scope | Used for | Google class | Verification |
| --- | --- | --- | --- |
| `openid`, `email` | Record which Google account was connected | Non-sensitive | Brand verification only |
| `https://www.googleapis.com/auth/gmail.compose` | Create pitch and reply **drafts** (and approval-gated send) | **Restricted** | Restricted-scope review plus annual security assessment |
| `https://www.googleapis.com/auth/gmail.readonly` | Optional inbox reading (reply checks) | **Restricted** | Restricted-scope review plus annual security assessment |
| `https://www.googleapis.com/auth/calendar.events` | Hold events from an approved `calendar_hold_batch` | Sensitive | Sensitive-scope review |
| `https://www.googleapis.com/auth/drive.file` | Files BandDuder creates (`drive_ensure_folder`) | Non-sensitive | Brand verification only |
| `https://www.googleapis.com/auth/youtube.force-ssl` | Approved uploads, visibility and schedule changes, and reading the connected channel and its videos back | Sensitive | Sensitive-scope review |

Connections made before the YouTube release choices hold `youtube.upload` and
`youtube.readonly`. Ask the owner to reconnect before any real upload or
visibility change, including the private default. No existing upload changes
visibility when a channel is connected.

Before submitting, re-check each scope's class in the Google Cloud console.
Google reclassifies scopes from time to time, and the console is the source of truth.

## Checklist

### 1. Project and brand

- [ ] One production Google Cloud project owns the OAuth client. Dev and pilot use separate clients.
- [ ] OAuth consent screen: app name "BandDuder", support email, and logo, matching the public site.
- [ ] Authorized domain verified in Google Search Console (the domain serving the public site and API).
- [ ] Home page URL is the public landing page, which describes what the app does.
- [ ] Privacy policy URL is on the verified domain (`apps/web/src/app/(public)/privacy/page.tsx`).
- [ ] Terms of service URL is on the verified domain.
- [ ] Brand verification approved. Record the date and the console screenshot location.

### 2. Privacy policy content (required for restricted scopes)

- [ ] Names each Google data type BandDuder reads or writes (Gmail drafts and messages, calendar events, Drive files it creates, YouTube channel and uploads).
- [ ] Includes the Google API Services User Data Policy **Limited Use** disclosure, word for word as Google requires.
- [ ] States that Google user data is not used to train generalized AI models and is not sold or shared for advertising.
- [ ] Describes storage: refresh tokens encrypted at rest (AES-256-GCM, `SecretBox` v2 with a rotatable keyring), and deleted on Disconnect.
- [ ] Describes deletion: owner-only Disconnect revokes at Google and deletes the stored rows; band deletion cascades.

### 3. Scope justification and demo

- [ ] Written justification for each sensitive or restricted scope: why the narrower scope is not enough (for example, why `gmail.compose` and not only `gmail.send`).
- [ ] Unlisted demo video: the full OAuth consent flow with the production client id visible in the URL, each scope in use, drafts staying drafts until an owner approves, and Disconnect.
- [ ] Remove any scope the product does not use before submitting (each extra scope slows review).

### 4. Restricted-scope security assessment

- [ ] Engage a Google-authorized assessor for the annual security assessment (CASA) the Gmail restricted scopes require.
- [ ] Assessment evidence gathered: encryption at rest (`apps/api/src/integrations/crypto/secret-box.ts`), key rotation runbook (`scripts/rotate-integration-secrets.mjs`, [runbook](developer-runbook.md#rotate-the-integration-secrets-key)), token revocation on Disconnect, no secrets in logs or Sentry (`apps/api/test/integration-secrets-no-leak.test.mjs`), dependency advisories, and access controls (owner-only credential controls).
- [ ] Assessment letter received. Record the date and the renewal date (12 months later).
- [ ] Calendar reminder set for the annual renewal.

### 5. Submission and launch

- [ ] Submitted for verification. Record the date and the reference.
- [ ] Google's questions answered. Keep the thread link here.
- [ ] Verification approved and publishing status set to **In production**.
- [ ] Confirm a refresh token survives 8 days (the Testing-mode expiry no longer applies).
- [ ] Add "Gmail" to `LIVE_PUBLIC_PLATFORMS` only if the public site will name it.

## Status log

| Date | Step | Notes |
| --- | --- | --- |
| 2026-12-20 | Checklist created (Round 4) | Not submitted. Pilot bands connect as test users. |
