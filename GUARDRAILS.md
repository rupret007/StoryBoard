# Guardrails

This file records permanent repository guardrails. Each entry names the failure, the invariant that now prevents it, and the test or check that holds the line.

## Round 3 (PR #418)

### Stage-mode offline E2E sign-out lives in the Menu drawer

Stage-mode offline journeys sign out from the Menu drawer. The Sign out control is not on the persistent phone chrome.

**Guardrail:** E2E that signs out must open the Menu drawer before clicking Sign out.

### Platform-admin job history is an explicit route exemption

`GET /admin/jobs` is a platform-admin route. Round 1's cross-band route inventory test failed until that path was registered as a platform-admin exemption.

**Guardrail:** every controller route must resolve band membership or appear as an exact method and path in `publicOrPlatform` in `apps/api/test/artist-routes.mjs`. Prefix or controller-wide exemptions are not allowed. `GET /admin/jobs` stays on that list.

## Round 8

### CSV import writes stay on the resolved band

Venue, contact, and song CSV import preview and apply through the current band. Duplicate checks read only that band. A 500-row import must land 0 rows in another band.

**Guardrail:** `apps/api/test/csv-import.test.mjs` imports 500 venue, contact, and song rows for one band and asserts the other band is unchanged. Cross-band requests to the new import routes return 403.

### Per-band export is owner-only and artist-scoped

`GET /artists/export.zip` writes one CSV per artistId-scoped table from the Round 1 inventory, plus the Artist row. Queries filter by the resolved band. Secret fields are redacted. The download records `artist.exported`.

**Guardrail:** `apps/api/test/artist-export.test.mjs` checks that the export contains only the requesting band's rows across those tables, that members and viewers are refused, and that a foreign band header is 403. `ARTIST_EXPORT_TABLES` must match every Prisma model with `artistId`.

### Band deletion waits 14 days and leaves other bands alone

Owners can request deletion and cancel during the grace period. After 14 days the per-band deletion scan revokes stored credentials, then deletes the artist so the existing cascade can run. Other bands stay untouched.

**Guardrail:** `apps/api/test/artist-deletion.test.mjs` covers request, cancel, due execution, credential revoke hooks, and isolation. Due deletion calls `IntegrationCredentialsService.disconnectAllForDeletion` so Round 4 provider disconnect runs before the cascade. Usage-event deletes during that cascade require the transaction-local `storyboard.allow_band_delete` flag so the append-only journal cannot block band deletion or be wiped by ordinary writes.

### New artist routes stay on the isolation inventory

Round 8 added membership-scoped artist export, deletion, contact import, and song CSV import routes.

**Guardrail:** `apps/api/test/route-artist-scope.test.mjs` and `apps/api/test/isolation-sweep.test.mjs` fail if a new route skips `MembershipService.resolveArtistId` or if an owner-only GET is missing from the owner GET set.

### SWC getter exports need default imports in API tests

Nest SWC compiles multi-export modules with a getter helper. Node cannot see those names as ESM named exports.

**Guardrail:** API tests import those modules with a default import and then destructure, matching `apps/api/test/band-assets.test.mjs`. Round 8 CSV, export-table, and deletion tests follow that pattern.

## Round 9

### Show-day Telegram reminders stay deduplicated across worker restarts

Show-day load-in, set time, settlement, and pre-show checks send through the existing Telegram urgent path. A restart must not send the same reminder twice.

**Guardrail:** `apps/api/test/show-day-reminders.test.mjs` claims persisted `TelegramUrgentDedupe` keys and asserts a simulated worker restart does not double-send. Alert copy is rejected if it contains dashes or contact details.

### Sentry tags a hashed band id and never band names or emails

Error reports need a stable band key without leaking PII.

**Guardrail:** `apps/api/test/observability.test.mjs` samples Sentry events and asserts the HMAC band tag is present while band names, emails, and raw artist ids are absent. `apps/api/test/round9-guardrails.test.mjs` allows only the known Sentry tag names.

### Stuck queues surface on health within the configured threshold

A stuck queue must be visible on `/health` and `/api/health` and alert once per episode.

**Guardrail:** `apps/api/test/stuck-queue-health.test.mjs` fires detection at the 5 minute threshold and asserts the alert stays quiet until recovery.

### One-band restore cannot copy another band

The extract-and-restore drill must keep exact row-count parity for one artist and zero rows from any other band, including artist-scoped credential tables such as `PersonalGoogleConnection`.

**Guardrail:** `scripts/test/band-extract-restore.test.mjs` restores one band into a scratch catalog and fails if another band's rows or operators appear.

### Typecheck rebuilds shared dist after a rebase

Web typecheck reads `@storyboard/shared` from `dist/`. After `origin/main` moved, a stale dist hid new exports and failed typecheck.

**Guardrail:** root `pnpm typecheck` rebuilds `@storyboard/shared` first. `scripts/test/shared-dist-current.test.mjs` fails if dist is missing a source re-export, including directory modules such as `social`.

### Public landing copy cannot name unlaunched platforms

The public leakage scan already forbids naming platforms that are not live. The landing automation showcase must stay inside that scan.

**Guardrail:** `apps/web/test/public-leakage-guard.test.mjs` asserts `automation-dial-showcase.tsx` is included and that public files do not name Facebook, Instagram, TikTok, YouTube, Metricool, or Gmail.

## Round 10

### Platform band console is admin-only and content-free

`GET /admin/bands` and kill-switch toggles are platform-admin routes. A band owner who is not the platform admin must receive 403. The payload may include band id, slug, name, plan, usage, failed jobs, connection health, and kill-switch flags. It must never include emails, pitches, messages, songs, notes, or venue contacts.

**Guardrail:** `apps/api/test/round10-pilot-readiness.test.mjs` asserts non-admins get 403 and that the list payload has none of those content keys. `GET /admin/bands` and `PATCH /admin/bands/:artistId/kill-switches` stay on the exact `publicOrPlatform` list in `apps/api/test/artist-routes.mjs`.

### Band console views and kill-switch toggles are audited

Opening `/admin/bands` and changing `aiDisabled`, `jobsPaused`, or `integrationsPaused` are operator actions. They must leave an audit row.

**Guardrail:** `apps/api/test/round10-pilot-readiness.test.mjs` asserts a successful list writes `admin.bands.viewed` and a toggle writes `admin.bands.kill_switch.updated`.

### Per-band kill switches stop AI, jobs, and outbound integrations

A paused band must not consume an AI call, must not retry skipped jobs, and must not dispatch outbound provider actions.

**Guardrail:** `apps/api/test/round10-pilot-readiness.test.mjs` turns each switch on and asserts AI reservation returns 403 with zero quota writes, paused jobs return a clean skip, and outbound adapter methods refuse to send. A missing `ArtistPlan` table during rollout reads as switches off so existing quota checks still run.

### Anonymized monthly proof stays a draft and strips identity

The monthly What Worked proof is a draft pending owner approval. It must not include band names, member names, venue names, or emails, and it must never auto-publish.

**Guardrail:** `apps/api/test/round10-pilot-readiness.test.mjs` builds a proof from numbers plus identity fixtures and asserts the snippet contains none of those strings, is marked draft, and is not published.

## Round 7

### Home Gmail banner still loads when the shell seed is missing

Round 7 seeded `ConnectGmailBanner` from `/auth/me?shell=1`. Making `initialStatus` required, and skipping the mount fetch, crashed tests that omitted the seed and left the banner blank when the shell snapshot had no Gmail status.

**Guardrail:** `apps/web/test/connect-gmail-banner.test.mjs` requires a seeded status to render immediately and a missing seed to wait for the client read. `apps/web/test/round7-home-guardrails.test.mjs` keeps the loading return and the seeded-skip fetch in source.

### Dashboard stats fixtures must expose `task.count`

Home metrics switched overdue work from `findMany` to `count`. Approval-lifecycle callers failed with `db.task.count is not a function`.

**Guardrail:** `apps/api/test/approval-lifecycle-callers.test.mjs` stubs `task.count` on the dashboard stats fixture.

### Allowlist is a valid `SIGNUP_MODE`

Env validation and signup-policy tests still treated `allowlist` as unknown after the mode was added.

**Guardrail:** `apps/api/test/signup-policy.test.mjs` accepts `invite_only`, `allowlist`, and `open`, and rejects unknown values such as `invite`. Allowlist eligibility may open the first-workspace form; creating that workspace still requires a valid code.

### Invite-only first-workspace creation still fails before any write

Removing the controller precheck made invite-only `POST /onboarding/artist` skip `ForbiddenException` until later.

**Guardrail:** `apps/api/src/memberships/onboarding.controller.ts` still calls `mayCreateFirstWorkspace` outside allowlist mode. `apps/api/test/allowlist-cohorts.test.mjs` asserts that source check, and allowlist requests without a code fail before `createFirstArtist`.

### Weekly summary helpers cannot hide the service constructor from ESM `import()`

Exporting `weeklyRecommendations` from `weekly-summary.service.ts` made SWC emit getter exports. Node ESM `import()` then saw `WeeklySummaryService` as not a constructor.

**Guardrail:** `apps/api/test/cjs-named-exports.test.mjs` requires `weekly-summary.service.ts` to export only the service class and requires `WeeklySummaryService` to be a function after `import()`. Shared recommendation copy lives in `weekly-recommendations.ts`.

### Onboarding analytics stubs must implement `SignupPolicyService.mode()`

`OnboardingController.createArtist` now branches on `signupPolicy.mode()`. The analytics stub omitted `mode`, so band-created analytics failed.

**Guardrail:** `apps/api/test/analytics.test.mjs` stubs `mode()` on the onboarding policy. `apps/api/test/allowlist-cohorts.test.mjs` asserts the controller reads `this.signupPolicy.mode()`.

### Cohort codes store hashes and cannot overspend under concurrent claims

Allowlist first-workspace creation spends a cohort invite. Plaintext storage, a missing usage check, or a non-atomic claim would let two operators share one use.

**Guardrail:** `prisma/migrations/20261220150000_waitlist_cohorts/migration.sql` is additive, stores `codeHash` only, and checks `maxUses > 0 AND usedCount BETWEEN 0 AND maxUses`. Claims increment with `usedCount < maxUses` inside a Serializable workspace transaction. `apps/api/test/allowlist-cohorts.test.mjs` and `apps/api/test/integration/waitlist-cohorts.test.mjs` cover hash bind, concurrent claims, hash-only persistence, admin-only issuance, missing codes, and additional workspaces that do not spend a code. Existing memberships skip the onboarding gate.

### Extracted Google connection status still honors the SecretBox keyring

Round 7 moved Gmail status into `google-connection-status.ts`. After rebasing onto Round 4, that helper still omitted `INTEGRATION_SECRETS_KEYS`, so a keyring-only deployment would look unconfigured.

**Guardrail:** `apps/api/test/google-connection-status.test.mjs` treats a keyring or the legacy encryption key as OAuth-configured, and asserts both the helper and booking-agent status pass `INTEGRATION_SECRETS_KEYS`.

### New Prisma migrations cannot reuse another folder's timestamp

Round 7 originally used `20261220120000`, which later collided with migrations already on `main`. After Round 10 landed `20261220140000_artist_plan_kill_switches`, the cohort folder reused that same timestamp.

**Guardrail:** `apps/api/test/prisma-migration-ids.test.mjs` requires the `waitlist_cohorts` migration timestamp to be unique among Prisma folders. The Round 7 migration is `20261220150000_waitlist_cohorts`.

## Clear Deals UX

### Seeded demo records must say Sample data, and every source card must open its source or say why not

"Hangar 9 Listening Room" was fictional demo data seeded inside a real band (venue notes "Fictional demo venue", an `.example.test` booking email, a reply with recipient `demo-rcpt-hangar-nine` and channel Instagram). Deals and Booking Inbox showed it with no Sample data label and no way to open the Instagram message, so it read as a real offer that could not be opened.

**Guardrail:** `packages/shared/src/provenance.ts` owns `isSampleRecord` and `resolveRecordProvenance`. A record is sample data when the workspace is Demo Band, or when it carries a seeded marker: a `demo-` recipient id, an `.example.test` or `@example.com` address, notes saying "Fictional demo venue" or "Sample data", or an explicit `isDemo` / `isSample` flag. Every deal, reply, pipeline, venue, pitch, post, and calendar card renders `ProvenanceBadge` or `SampleDataBadge` from `apps/web/src/components/provenance-badge.tsx`. That shows an amber Sample data badge with its reason, a plain-English Source label, and either a working link or an honest explanation. External links must be `http(s)` URLs with real hosts. They open with `target="_blank" rel="noopener noreferrer"`. `javascript:`, protocol-relative, and reserved test hosts are never linked. `/deal-flow` computes `provenance` on the server so buyer emails stay off the wire. `packages/shared/test/provenance.test.mjs` pins the Hangar 9 markers and the URL safety rules. `apps/web/test/provenance-clarity-guardrails.test.mjs` fails if Deals, Booking Inbox, Dashboard, Social, Calendar, or Venues drop the shared components, if external links lose `rel="noopener noreferrer"`, or if a card with no link stops explaining why.
