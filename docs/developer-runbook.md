# StoryBoard Developer Runbook

## 1. Prerequisites

- **Node.js** `22.22.x` (see root `package.json` `engines`)
- **pnpm** `10.x` — enable via Corepack (matches `packageManager` field):
  ```bash
  corepack enable
  corepack prepare pnpm@10.32.0 --activate
  ```
- **Docker** with Compose v2 (Docker Desktop or Linux engine) for Postgres and Redis

## 2. Clone and install

```bash
git clone <your-fork-or-origin> StoryBoard
cd StoryBoard
pnpm install
```

This uses the committed `pnpm-lock.yaml`, links workspace packages, and runs **`prepare`**, which builds `@storyboard/shared` into `dist/` (required for `@storyboard/shared` imports in the API and web).

## 3. Environment file

```bash
cp .env.example .env
```

Edit `.env` only as needed. For local boot **without** OpenAI or other live APIs:

- Keep `OPENAI_ENABLED=false` (default in `.env.example`)
- Keep `GMAIL_REPLY_SYNC_ENABLED=false` unless the Google project is prepared for restricted Gmail scopes. Enabling it requires owners to reconnect Google before per-artist synchronization can be enabled.
- Placeholders like `replace-me` are acceptable only for disabled integrations;
  configure real credentials before enabling Google, Ticketmaster, or
  Bandsintown behavior

The API validates required vars at startup (see `apps/api/src/config/env.validation.ts`). If boot fails, the error message points you at `.env.example`.

### Optional observability

`SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_POSTHOG_KEY`, and
`POSTHOG_KEY` are unset in `.env.example` and stay commented. Leave them unset
for local dev and CI: nothing loads and nothing is sent. `NEXT_PUBLIC_*` values
are baked in at `next build`, including Docker builds of `Dockerfile.web` (pass
the same names as build args). Reports scrub tokens, emails, and phone numbers.
Product analytics is described below. See also the root README.

### Analytics (PostHog)

Product analytics is off unless the operator sets a key. There is no consent
banner; the browser client honours Do Not Track.

| Variable | Used by | When read |
| --- | --- | --- |
| `NEXT_PUBLIC_POSTHOG_KEY` | web | build time (`next build`) |
| `NEXT_PUBLIC_POSTHOG_HOST` | web; default `https://us.i.posthog.com` | build time |
| `POSTHOG_KEY` | API | process start |
| `POSTHOG_HOST` | API; default `https://us.i.posthog.com` | process start |

The web and API keys are independent. With a key unset, that side loads no
PostHog code, creates no client, and writes no cookie or storage. With the web
key set, `posthog-js` runs with memory-only persistence, page views,
autocapture, session recording, surveys and flags off, and inputs masked.

#### Events

Every event carries `is_demo` (boolean). Property values are internal ids,
closed enums or booleans. The catalog is
`packages/shared/src/analytics-events.ts`.

| Event | Properties besides `is_demo` | Sent by |
| --- | --- | --- |
| `sign_in_succeeded` | `method` (google, dev) | API |
| `band_created` | `band_id`, `first` | API |
| `band_joined` | `band_id`, `role` | API |
| `today_opened` | `band_id` | web |
| `pitch_drafted` | `band_id`, `campaign_id` | web |
| `pitch_approved` | `band_id`, `approval_id`, `send` | API |
| `reply_classified` | `band_id`, `category`, `source` (rules, model, person) | API |
| `hold_confirmed` | `band_id`, `opportunity_id`, `source` (manual, reply, slate) | API |
| `booking_confirmed` | `band_id`, `opportunity_id`, `source` (deal, booked, stage) | API |
| `show_settled` | `band_id`, `status`, `outcome` (sign of the net only) | API |
| `money_page_viewed` | `band_id` | web |
| `invoice_draft_viewed` | `band_id`, `show_id`, `kind` | API |
| `manager_suggestion_feedback` | `band_id`, `helpful` | web |
| `band_switched`, `booking_draft_created`, `setlist_edited`, `stage_mode_opened`, `calendar_ics_copied` | `surface`, `action` | web |
| `grokbot_handoff_created`, `_approved`, `_retried`, `_copied` | `type`, `dispatchStatus` | web |
| `offer_evaluated` | `verdict` | web |
| `hold_created`, `show_created` | `status` | web |
| `hold_released` | `reason`, `status` | web |

`hold_created` and `show_created` record a tap in the web app.
`hold_confirmed` and `booking_confirmed` record what the API saved; do not add
them together. Both are sent only when the state changes: a hold that is newly
placed (not moved or extended), and a booking that was not already confirmed. A
repeated request sends nothing. Server events count the action routes, so
background jobs (such as the scheduled Gmail reply check) are not counted.

`invoice_draft_viewed` is sent each time a member or owner opens an invoice or
deposit draft, not when one is created: drafts are computed on read and not
saved. Viewers cannot open drafts, so they send nothing.

#### PII rules

- Identify with the internal user id only. No person properties. Sign-out calls
  `posthog.reset()`.
- Never send email, name, phone, venue contacts, message bodies, subject lines,
  venue, artist or band names, free text, or money amounts.
- A property is sent only if the event lists its key and the value matches: a
  cuid or uuid shaped id, an enum member, a boolean, or a bounded `_count`.
  Keys containing words such as name, email, amount, fee or address are refused
  even if listed. The web `before_send` hook also drops unknown events and
  `$set` properties.
- Also turn on "Discard client IP data" in the PostHog project. The API client
  disables GeoIP, and browser events set `$geoip_disable`.

#### Demo tagging

`is_demo` is true for the Demo Band workspace (`demo-band`, see
[demo-workspace.md](demo-workspace.md)) and for Dev login sessions, and false
otherwise. Filter dashboards on `is_demo = false` to see real use. The API
decides it from the workspace and session; the web app from `/auth/me`
(`devLogin` is present only for Dev login) and the active workspace.

#### Testing locally

`pnpm test` covers the catalog, the no-key behaviour, demo tagging and shutdown
with stub clients; it needs no PostHog account. To watch payloads by hand, set
the web and API keys to a placeholder such as `phc_local_test` and point both
hosts at a local HTTP listener (for example `http://localhost:8010`), rebuild
the web app, and read the requests there.

#### Turning it on for a self-hosted demo (the Nuc)

1. In the env file used by Compose, set `NEXT_PUBLIC_POSTHOG_KEY` and
   `POSTHOG_KEY` (and the two `_HOST` values for a non-US project). Never commit
   the file.
2. Rebuild, because `NEXT_PUBLIC_*` values are baked into the web image:
   `docker compose -f docker-compose.app.yml up --build -d` (add the flags you
   normally use).
3. The demo stack runs with Dev login, so its events arrive with
   `is_demo: true`.

To turn it off, clear the values and rebuild.

#### Adding an event safely

1. Add the name and its property specs to `packages/shared/src/analytics-events.ts`.
   Use only `id` (key ends `_id`), `oneOf(...)`, `bool`, or a count (key ends
   `_count`).
2. Web: call `track(name, props)` from `lib/observability/analytics`. API: call
   `analytics.captureFor(operator, artistId, name, props)` after the change is
   committed. Do not call PostHog anywhere else.
3. Add the row above and run `pnpm test`; the catalog tests reject private keys
   and direct PostHog calls.

`DIRECT_DATABASE_URL` is optional. Set it to a direct Postgres URL (Neon’s
non-pooled host) so `prisma migrate deploy` avoids the pooler. When it is
unset, migrations use `DATABASE_URL`. The API process always uses
`DATABASE_URL`.

## 4. Start PostgreSQL and Redis

From the repo root (Compose reads `.env` automatically):

```bash
pnpm infra:up
```

Defaults: Postgres `localhost:5432`, Redis `localhost:6379`, matching `DATABASE_URL` and `REDIS_URL` in `.env.example`.

Check containers:

```bash
docker compose ps
```

Stop:

```bash
pnpm infra:down
```

Stream logs:

```bash
pnpm infra:logs
```

### Guarded Nuc releases

The self-hosted Nuc uses a user-level systemd timer to check the latest
`quality.yml` run on `main` every five minutes. The release service requires
that run to succeed and its SHA to match the current main head. It invokes the
host's `~/storyboard-demo/release-verified.sh` for a different eligible SHA.
The script builds in isolation, checks a backup and restore rehearsal, applies
compatible migrations, switches the app, and verifies health. A failed cutover
rolls the application back while preserving current writes.

Inspect the timer, service journal and deployed SHA from the Nuc user session.

```bash
systemctl --user list-timers --all storyboard-auto-release.timer
systemctl --user status storyboard-auto-release.service --no-pager
journalctl --user -u storyboard-auto-release.service -n 50 --no-pager
cat ~/storyboard-demo/run/built.sha
bash ~/storyboard-demo/status.sh
```

The watcher and unit templates live in [`ops/nuc-release`](../ops/nuc-release).
The private `release-verified.sh`, environment, data and toolchain are
provisioned separately on the Nuc. The watcher expects the Nuc's GitHub CLI
and Node paths. Review those paths before installing on another host.

To install a reviewed watcher revision, disable the timer and wait for the
service to become idle first. From the reviewed checkout on the Nuc, install
the files and reload the user manager.

```bash
systemctl --user disable --now storyboard-auto-release.timer
systemctl --user status storyboard-auto-release.service --no-pager
# Continue only after the service is idle.
install -m 700 ops/nuc-release/auto-release.sh ~/storyboard-demo/auto-release.sh
install -m 644 ops/nuc-release/storyboard-auto-release.service ~/.config/systemd/user/
install -m 644 ops/nuc-release/storyboard-auto-release.timer ~/.config/systemd/user/
systemctl --user daemon-reload
~/storyboard-demo/auto-release.sh --check
systemctl --user enable --now storyboard-auto-release.timer
```

The timer skips an already-live SHA. A failed automatic release records `run/auto-failed-<sha>`
and creates `run/auto-release-paused`, which blocks subsequent automatic
releases until reviewed. The release script may also record `run/failed-<sha>`
after a failed cutover. An interrupted release leaves `run/auto-release-in-progress`
and blocks retries until reviewed. These files live under `~/storyboard-demo`.

The release script verifies the current main SHA and successful Quality jobs
even when invoked manually. It refuses migration changes by default. The
`--compatible-migrations` flag is an operator attestation that the previous
application can safely use the migrated schema and any new writes. Application
rollback does not reverse database migrations. A failed rollback can require
manual recovery.

For an incident, disable the timer durably and inspect the service. If it is
activating, let the release finish and inspect its journal. Avoid interrupting
a migration or cutover.

```bash
systemctl --user disable --now storyboard-auto-release.timer
systemctl --user status storyboard-auto-release.service --no-pager
loginctl show-user "$USER" -p Linger
```

The user manager needs lingering for operation after logout. The host and WSL
distribution must also be running. Check the private release directory under
`~/storyboard-demo/archive` for logs, the backup and `SHA256SUMS`. A checksum
checks integrity and cannot establish that restoring is safe. Preserve the
current database and stop writes before any incident-approved restore, since
an older backup omits later writes.

The release script takes its own exclusive release lock. Keep the timer disabled
and confirm the service is idle throughout manual recovery.

An operator should verify the running SHA, API and web health, database
migration state and protected records before retrying. After incident review,
archive the applicable pause, in-progress and failure markers, select the current main SHA
with successful Quality, and invoke the verified script if a retry is needed.

```bash
bash ~/storyboard-demo/status.sh
# Set SHA to the reviewed full main SHA with successful Quality.
bash ~/storyboard-demo/release-verified.sh "$SHA"
```

Add `--compatible-migrations` only after the compatibility review described
above. After recovery and health verification, re-enable the timer with
`systemctl --user enable --now storyboard-auto-release.timer`.

### Containerized local demo

The existing `docker-compose.yml` starts infrastructure for host-based `pnpm`
development. To run the complete application in production-built containers,
use the separate application bundle. Container-only users can skip
`pnpm install`; run this from the cloned repository root:

```bash
docker compose -f docker-compose.app.yml up --build
```

It runs Postgres, Redis, forward-only Prisma migrations, the idempotent seed,
the Nest API (including the current in-process BullMQ worker), and Next.js.
The command stays attached and shows service logs; keep that terminal open, or
use `docker compose -f docker-compose.app.yml up --build -d --wait` for
background startup. Open `http://localhost:3000` and use the development login.
Stop containers without deleting data with
`docker compose -f docker-compose.app.yml down`. With Node and pnpm installed,
`pnpm container:up` / `pnpm container:down` are equivalent convenience
wrappers. Only use
`docker compose -f docker-compose.app.yml down -v` when intentionally removing
local Postgres and Redis data.

Allocate at least 2 GB of memory to Docker Desktop; image compilation includes
TypeScript, Prisma client generation, and Next.js production builds.

The API and web images pin Node 22.22.0 to match the repository's declared
22.22.x engine instead of drifting with the floating Node 22 tag. The API image
uses Nest's SWC emitter after Prisma generation to keep image
assembly within small Docker Desktop memory limits. This does not replace the
strict `pnpm typecheck`/`pnpm test` release gate; CI runs those before the
container smoke. `.dockerignore` excludes workspace builds, generated Prisma
output, and browser artifacts so local state is never copied into the image.

Defaults make this runnable without a checked-in secret. To override them,
copy `.env.compose.example` and pass it explicitly:

```bash
docker compose --env-file .env.compose -f docker-compose.app.yml up --build
```

The example also lists optional host-port overrides. For production operator
sign-in, configure the operator redirect. To let artists connect Gmail,
Calendar, or Drive, additionally set `GOOGLE_REDIRECT_URI` and a 32-byte
base64-encoded `INTEGRATION_SECRETS_ENCRYPTION_KEY`; sign-in alone does not
enable per-artist integrations.

`NEXT_PUBLIC_API_URL` is browser code and is compiled into the web image. Set
it, `WEB_URL`, and `API_URL` to public HTTPS URLs and rebuild the web image for
any public deployment. Production must set `NODE_ENV=production`, disable
`AUTH_DEV_BYPASS`, supply a strong `SESSION_SECRET`, and configure Google OAuth;
the local demo profile is not appropriate for an internet-facing deployment.
Server-rendered requests prefer `INTERNAL_API_URL`; the local container bundle
sets it to `http://api:4000` so web-to-API traffic stays on the Compose network
while browsers continue using `NEXT_PUBLIC_API_URL`. The production override
also requires a non-default `POSTGRES_PASSWORD` and removes the host-published
Postgres and Redis ports; those services remain reachable by the application on
the private Compose network.
Use `docker-compose.production.yml` as the production override template:

```bash
docker compose --env-file .env.production -f docker-compose.app.yml -f docker-compose.production.yml up --build
```

## 5. Prisma (ORM 7)

StoryBoard uses **Prisma 7**: connection URL and migration paths live in root `prisma.config.ts` (loads `.env` via `dotenv`). The schema is `prisma/schema.prisma`. The generated client is output under `apps/api/src/generated/prisma/` (gitignored); run generate after clone or schema changes.

```bash
pnpm db:generate
```

Create/apply migrations against your local database (requires Postgres up):

```bash
pnpm db:migrate
```

The repo ships migrations under `prisma/migrations/` (including the bootstrap
init and follow-on MVP alignment). The first time you run `db:migrate`, Prisma
applies pending SQL and records state in `_prisma_migrations`.

`nurture` is a `BookingStage` value (migration
`20261214010000_booking_stage_nurture`): a "try us again later" reply parks
the booking there instead of closing it. Postgres cannot drop that enum
value in place. To put those rows back on `conversation`, run
[`scripts/down-migrate-nurture-to-conversation.sql`](../scripts/down-migrate-nurture-to-conversation.sql)
after a backup. It updates `BookingOpportunity.stage` and leaves
`Venue.nextContactAt` as the re-pitch reminder.

Inspect data:

```bash
pnpm db:studio
```

### Seed operator + default artist (phase 3A)

After migrations, create the default artist, a local `Operator` (`SEED_OPERATOR_EMAIL`, default `dev@localhost`), and an **owner** `ArtistMembership`:

```bash
pnpm db:seed
```

This runs the repository's idempotent `prisma/seed.mjs` directly. It does not
use Prisma's legacy seed configuration, which Prisma 7 no longer reads from
`package.json`.

Configure `SEED_OPERATOR_EMAIL` / `SEED_OPERATOR_NAME` in `.env` if needed. Seed is optional: new operators can **create a first artist** or **accept an invite** (phase 3B) without `db:seed`.

The default local artist starts without regional venue packs or imported songs. To add the regional packs to that artist, set `SEED_DFW_VENUE_PACKS=true` before seeding. To seed from an explicit local `app_api.json` export, set `VAULT_CATALOG_PATH` to its path. Set `VAULT_CATALOG_APPLY=true` to apply the selected file.

### Phase 3B: invitations and onboarding

- **`INVITE_EXPIRY_DAYS`** — optional (default `14`), see `.env.example`.
- **Owner** creates invites: `POST /memberships/invites` or use the **Team** page in the web app. The API returns a token and **`acceptUrl`** pointing at `/onboarding?invite=…`.
- **Accept:** signed-in operator (matching invite email) calls `POST /memberships/invites/accept` with `{ token }` (web onboarding UI does this).
- **First artist:** operator with **no** memberships calls `POST /onboarding/artist` with `{ name, slug? }` (web onboarding form).
- **Docs:** `docs/invitations.md`, role matrix in `docs/auth-operators.md`.

### Operator authentication

- **Google:** set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and register **`GOOGLE_OPERATOR_REDIRECT_URI`** (`http://localhost:4000/auth/operator/google/callback` by default). Start from the web sign-in screen or `GET /auth/operator/google/start`.
- **Dev bypass:** `AUTH_DEV_BYPASS=true` only with `NODE_ENV=development`. Open `GET /auth/dev/login` (linked from the sign-in screen in dev). Rejected in production by env validation.
- **Cookies:** set **`COOKIE_DOMAIN=localhost`** when the web app and API use different ports so Next.js server fetches can forward the same session cookie. Browsers send `credentials: "include"` on API calls from the web.
- **Mutating API + CSRF guard:** in **production**, POST/PUT/PATCH/DELETE require **`Origin` or `Referer`** aligned with **`WEB_URL`**. Server-side Next fetches set **`Origin`** from `WEB_URL` in `serverApiFetch`. Pure CLI tools must send an allowed Origin or use GET-only endpoints.
- **Details:** `docs/auth-operators.md`.

## 6. Build shared library (API consumers)

`@storyboard/shared` compiles to `dist/` as **CommonJS** so the Nest API can resolve it without pulling TypeScript sources outside `apps/api/src`. The recursive `pnpm build` builds packages in dependency order; for API-only iteration:

```bash
pnpm --filter @storyboard/shared build
pnpm --filter @storyboard/api build
```

## 7. Run the API

Development (watch):

```bash
pnpm dev:api
```

Production-style (after `pnpm --filter @storyboard/api build`):

```bash
pnpm --filter @storyboard/api start
```

Smoke:

```bash
curl -s http://localhost:4000/health
curl -s http://localhost:4000/ready
curl -s http://localhost:4000/meta | head
```

`/health` and `/api/health` confirm that the HTTP process is responding and
include a `queue` object with depth, failed-job counts, and stuck-queue state.
Those fields are counts and booleans only, with no job IDs or payloads. If the
queue cannot be read, `queue` is `null` and liveness stays `ok`. A queue is
stuck when waiting or active work sits past `STUCK_QUEUE_THRESHOLD_MS`
(default 5 minutes). The worker checks that condition every minute and reports
a stuck episode once. `/ready` is a public dependency probe that returns `503`
if either Postgres or Redis is unavailable. Alongside the database, Redis, and
worker flags, `queueCounts` reports whole-queue totals by job state. It
contains counts only, with no job IDs or payloads. A failed or timed-out count
read returns `null` for `queueCounts` and preserves the dependency status. A
`503` also returns `queueCounts: null`.

The API uses plain text Nest logs with ANSI color disabled when
`NODE_ENV=production`.

**Tasks API semantics:**

- `GET /tasks/overdue` — tasks with `dueAt` before now (not `done`), same rule as the dashboard overdue count.
- `GET /tasks/stale-followups?days=7` — incomplete tasks whose `updatedAt` is older than `days` (stale follow-ups).
- `POST /tasks` and `PATCH /tasks/:id` accept nullable artist-owned
  `opportunityId`, `projectId`, and active `bandMemberId` links. Each relation
  is checked before write; a foreign ID returns generic not-found with no audit
  event. `bandMemberId: null` unlinks the owner. Do not send `bandMemberId` and
  legacy `ownerLabel` together.
- Linked `bandMemberId` is canonical and `ownerLabel` is its display snapshot.
  Setting a legacy label clears the link for import compatibility; no migration
  automatically guesses or rewrites historical labels.
- A task with `status: "blocked"` requires `blockedReason`; `waitingOn` may name
  the person or organization holding the next step. Moving an incomplete task
  to a later date (or clearing an existing date) increments `deferralCount` and
  records `lastDeferredAt`.
- Task patches use tenant-scoped compare-and-set updates. A stale screen returns
  an error without overwriting newer status, ownership, blocker, or date data.
- `POST /tasks/:id/prerequisites` with `{ "prerequisiteTaskId": "..." }`
  adds one idempotent artist-owned prerequisite;
  `DELETE /tasks/:id/prerequisites/:prerequisiteTaskId` removes it. The service rejects
  self-links, cycles, cross-artist IDs, and a prerequisite due after the task it
  unlocks. A dependent task cannot be completed until every prerequisite is
  done, and a completed prerequisite cannot be reopened while completed
  downstream work still depends on it. The Tasks page manages these links.

### Private calendar subscriptions

The Calendar page lets each band member manage their own subscription link.
Use the public `API_URL` for subscriptions. The feed includes events starting
from 30 days ago through 365 days ahead, including cancellations marked
`CANCELLED`. Times use UTC and events without an end time last two hours.
Fastify request logging is silent, and its request serializer redacts feed
paths if logging is enabled. Apply the same path redaction at any ingress
that logs requests.

The public feed route is rate limited in the API process: 120 requests per
10 minutes per client address, checked before any token parsing or lookup.
Over the limit, every link (valid or not) gets the same `429` with
`Retry-After` and the feed's no-store/noindex/no-referrer headers. The limiter
is in memory (no new dependency), per API process, and fails closed: a missing
address, a full table of live windows (10,000 addresses) or an internal error
denies the request. The key is the socket address because `trustProxy` is off,
so forwarded headers cannot choose the bucket. Behind a reverse proxy, all
subscribers share the proxy's bucket. Add per-client limiting at that ingress,
or enable `trustProxy` for that proxy only after a security review.

### Sign-in and integration request limits

The API allows 30 requests per minute for each registered `/auth` and
`/integrations` route per socket address. `/auth/me` and `/integrations/status`
each allow 300 per minute for routine app reads. When enabled in development,
Dev login also allows 300 per minute for local browser workflows. A limit
returns `429` with `Retry-After` in seconds. The fixed windows live in memory
on each API process.
The limiter takes the address directly from the socket, so clients behind the
same proxy or NAT share that address's per-route limits. CORS preflight and
the Stripe, Telegram, and Grok Bot delivery routes are exempt.

## Ask Manager (`POST /manager/assistant`)

Owners and members send `{ "message": string, "conversationId"?: string }` with
`x-artist-id`. Viewers are rejected. The reply is one object: `answer`, `mode`,
`records`, `proposals`, `suggestGrokBot`, `grokKind`, and `conversationId`.
Band questions use the existing ask path. Directions use manager chat.
Structured command reads run immediately. Drafts and research queues come back
as confirmation cards and are not executed until the person confirms. Outside
web or call requests set `suggestGrokBot` so the app can create a Grok Bot
handoff that still waits for owner approval. With `OPENAI_ENABLED` off, answers
stay deterministic. Optional `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL`
point the OpenAI SDK at a compatible endpoint and fall back to the existing
OpenAI settings when unset.

### Duder weekly review

Ask Duder for the weekly plan or choose **Plan my week**. The read-only
`GET /manager/weekly-plan` groups the open band’s waiting approvals, oldest
first, into up to five pitches, three follow-ups and two posts. Each item
represents one approval request, which can cover multiple recipients. The
drawer also lets members and owners confirm or archive saved memory.
Profile facts stay under band setup.

Members and owners can call `POST /approvals/batch-approve` with
`{ approvalIds: string[], batchKey?: string }` and the band header. A batch
accepts up to 25 IDs. Each distinct approval commits with its own audit event.
The batch key groups those events. Retrying an approved ID reports
`already_approved` and leaves the decision intact. Check `results` for each
outcome, including foreign IDs reported as `not_found` and owner-only social
approvals refused to members. This operation never executes a draft.

### System mail

BandDuder system email is separate from a band's Gmail. Set
`SYSTEM_MAIL_HTTP_URL`, `SYSTEM_MAIL_HTTP_TOKEN`, and `SYSTEM_MAIL_FROM`
together to deliver through an HTTPS API in production. Leave them blank for
the in-memory mock outbox in development and tests, and a safe no-op in
production. Development and tests also stay on the mock when those settings
name a non-loopback provider. Operators manage `GET`/`PATCH /notification-preferences`.
A mail client can open `GET /public/unsubscribe?token=…`, and a provider can
submit `POST /public/unsubscribe?token=…`. Neither path reads band data.

## Commands (`POST /commands/execute`)

The body is JSON validated with Zod. Provide **either** natural language **`text`** or a structured **`intent`** (optional **`payload`**). If **both** are present, **`intent`** takes precedence over substring parsing on **`text`**.

**Structured intents** (stable API; avoid NL ordering surprises):

| `intent` | `payload` | Behavior |
| ---------- | ---------- | ---------- |
| `list_pending_approvals` | — | Pending approval rows |
| `list_overdue_tasks` | — | Tasks past `dueAt`, not `done` |
| `list_stale_followups` | `{ "days": 7 }` optional | Incomplete tasks with `updatedAt` older than `days` (default 7) |
| `booking_pipeline_health` | — | Stage counts for booking opportunities |
| `draft_venue_outreach` | — | Draft email previews + **approval** row (no send) |
| `rank_venues_by_fit` | — | Rank only stored artist-owned venues by `fitScore` |
| `draft_release_checklist` | — | Checklist steps + **approval** row |
| `research_booking_intel` | `{ "city"?: string }` optional | Read-only active-artist event context from Bandsintown plus Ticketmaster intel (`providerModes` in result) |
| `enqueue_research_refresh` | `{ "city"?: string }` optional | Enqueues BullMQ job `research.refresh` on `storyboard-enrichment` when Redis is up |

Optional body field **`dryRun`** (boolean, default **`true`**): stored on `CommandRun`; keeps commands non-destructive unless you pass `dryRun: false`.

The strict `research_booking_intel` payload derives the artist name from the
active tenant and accepts only an optional non-empty city. It rejects unknown
fields rather than allowing callers to select another artist or imply an
unsupported search radius.

**Natural language (examples, not exhaustive):** pending approvals; “overdue” / “follow up” (due-based), or “7” / “seven” with follow-up (stale 7d); booking pipeline / health; draft + outreach/email/venue; venue + rank/fit/driving; release + checklist; enqueue + research/refresh; research / bandsintown / ticketmaster / show calendar.

## Phase 2B providers (real vs mock, artist-aware Google)

Integration env vars are **optional**. **Google surfaces** (Gmail, Calendar, Drive) resolve per **`artistId`**: if an active `IntegrationConnection` (`provider = google`) exists with encrypted refresh token and recorded scopes, real adapters are used when scopes match; otherwise StoryBoard falls back to env `GOOGLE_OAUTH_REFRESH_TOKEN` when set with client id/secret. The env fallback is ignored while `AUTH_DEV_BYPASS` is on, and Dev login sessions never use a real Google connection. Missing scope or credentials → **mock** adapters (StoryBoard always boots).

| Provider | Credentials | Behavior |
| -------- | ----------- | -------- |
| Gmail / Calendar / Drive | Per-artist DB connection **or** env `GOOGLE_*` trio (refresh optional if DB only) | Gmail: draft-only by default, or an explicitly selected approval-gated immediate-send batch of at most 25 recipients; draft batches have the same 25-recipient cap. Each real Google API request has a 30-second timeout. Calendar: hold events via approval `calendar_hold_batch`. Drive: `drive_ensure_folder` approval. Connect flow: `docs/integrations-google-oauth.md` (`INTEGRATION_SECRETS_KEYS` or `INTEGRATION_SECRETS_ENCRYPTION_KEY` required to persist). Outside bands need Google app verification first: [checklist](google-oauth-verification-checklist.md). |
| Bandsintown | `BANDSINTOWN_APP_ID` | Artist-owned event context only; never market/competitor venue discovery. |
| Ticketmaster | `TICKETMASTER_API_KEY` | Bounded city-first venue/event signals for Find shows; unavailable mode is manual, with no synthetic rows. |

### Stored band credentials (SecretBox v2, Disconnect, token health)

Every stored OAuth secret (`IntegrationConnection.encryptedSecrets.blob`,
`PersonalGoogleConnection.encryptedSecrets.blob`,
`SocialPageSelection.encryptedPayload`) is an AES-256-GCM envelope from
`apps/api/src/integrations/crypto/secret-box.ts`.

- **Keys.** `INTEGRATION_SECRETS_KEYS` is a keyring of comma-separated
  `kid:base64key` entries (each `openssl rand -base64 32`). The first entry
  encrypts new secrets as `v: 2` payloads that carry its `kid`; the others only
  decrypt. `INTEGRATION_SECRETS_ENCRYPTION_KEY` stays the legacy key: with no
  keyring, BandDuder still writes `v: 1` payloads, and `v: 1` payloads are always
  read with it, so a rollback to the previous release keeps working.
- **Startup gate.** With `NODE_ENV=production`, the API refuses to start when a
  real adapter switch is on (`SOCIAL_ADAPTER=real`,
  `BOOKING_AGENT_REAL_SEND_ENABLED=true`, `BOOKING_GMAIL_REQUIRE_REAL=true`, or
  a `GOOGLE_REDIRECT_URI`) and neither key is configured. A malformed keyring
  fails validation without echoing the key.
- **Disconnect (owner-only).** `DELETE /integrations/connections/:provider`
  (`google`, `meta`, `youtube_publish`, `tiktok`) first revokes at the provider:
  Google and YouTube with a [form POST to Google](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke), Facebook with
  `DELETE /me/permissions`, and TikTok with `/v2/oauth/revoke/`. It then deletes
  the band's connection row (and, for Facebook, every Page-picker row), marks the
  linked social accounts `disconnected`, and writes an
  `integration.disconnected` audit event with the revoke outcome. A token the
  provider already revoked, or a provider error, still deletes the local rows;
  the response says whether the provider confirmed. If the same owner has another
  band on the same provider (and OAuth client), the provider grant is kept
  (`kept_shared_grant`), so disconnecting one band does not cut off the other.
- **Token health.** `integrations.token-health` is a per-band scan in the
  scheduled fan-out (default daily, `INTEGRATION_TOKEN_HEALTH_MS`, minimum one
  minute). It makes read-only provider calls and records `healthStatus`
  (`healthy`, `needs_reconnect`, `unreachable`, `unreadable`), `healthCheckedAt`
  and `healthDetail` on the row. It never changes the connection status or the
  token. Moving into an unhealthy state writes one
  `integration.token_health.changed` audit event. Owners can run it with
  `POST /integrations/connections/health` or **Social → Connections → Check
  connection**.
- **Logs.** Tokens go only in headers or form bodies. Logs, audit metadata and
  Sentry never carry a token, an encrypted blob or a key. The Sentry scrubber
  also filters SecretBox blobs and Facebook and TikTok token shapes
  (`apps/api/test/integration-secrets-no-leak.test.mjs`).

### YouTube release choices

`GET /social/youtube/uploads` lists reusable private uploads from saved records
(any member may read it). `POST /social/posts/:id/youtube-check` with
`{ "targetId": "..." }` is an owner-only provider read. Dev login cannot use it.

**Deploy**

1. `pnpm db:generate`, then apply `20261223120000_youtube_release_visibility`. It
   adds three nullable columns and one unique index to `SocialPostTarget`. It
   publishes nothing and changes no existing row.
2. Add `youtube.force-ssl` to the Google OAuth consent screen before deploying.
   Connect requests only that scope for YouTube.
3. Deploy the API, then the web app.
4. Each owner with upload-only access must reconnect before any real upload,
   even a private one. The app checks the channel and reads back the video.
   Connecting changes no video. Re-review any old approval missing the account
   mode before live execution.

**Roll back**

- First pause new executions for affected bands and account for in-flight
  attempts. The band switch `integrationsPaused` stops new releases and
  provider checks. It does not hide data returned by older read endpoints.
- Preserve the three columns, claims and logs. Check for non-null
  `youtubeRelease`, `youtubeReceipt` or `youtubeSourceTargetId` before
  reverting. With no release activity, roll back the API and web together.
- If any release data exists, retain the current API protections or restrict
  access to Social, approval and related read endpoints until a compatible
  fix is ready. The earlier API exposes video IDs to members on private and
  unlisted results, treats schedules as private uploads and cannot protect
  against another release of a claimed source. A schema-compatible rollback
  alone is unsafe. Check read responses before restoring access.
- YouTube still publishes a confirmed schedule at the saved time. Inspect it
  in Studio. Changing or cancelling it requires separate owner authorization.
  Never retry an upload to recover a missing receipt.
- Older code rejects approved payloads containing new release fields. Keep
  those approvals held for review after restoring a compatible version.

**Uncertain result.** Use **Check YouTube** on the Social page. Do not draft
another upload first. Checks require a recorded video ID. If that was lost,
inspect YouTube Studio on the approved channel. Never associate a video from
title or time alone. A mismatch can mean an early release. Inspect it in
Studio immediately. Check the current release, not a historical source row.

**Saved drafts.** Save keeps the selected visibility and time on the pending
review. It creates no provider job. Reopening a saved existing upload requires
the owner to verify the video again. Recheck the channel, audience, time and
zone before approval. Only the owner approval and execution path can release it.

**Live verification (pending).** Use the next approved real release, never a
test video or a repeat of an earlier one. Record the date, channel owner, choice,
confirmed time and the readback after release in private notes. Keep links, IDs
and media out of the repository. A release made in YouTube Studio does not verify
this path.

### Rotate the integration secrets key

The rotation script re-encrypts all three columns in batches. Each batch runs
inside one transaction with its rows locked (`FOR UPDATE`). It is a dry run by
default. A row that does not decrypt rolls its batch back and stops the run. It
never touches `updatedAt`, so a rotation does not look like a reconnect. Output
names row ids, counts and key ids only.

```bash
pnpm --filter @storyboard/api build
# 1. Add the new key first; keep every old key configured.
#    INTEGRATION_SECRETS_KEYS=k2:<new>,k1:<old>   (and INTEGRATION_SECRETS_ENCRYPTION_KEY while v: 1 rows remain)
# 2. Deploy, so new secrets are written with k2.
node scripts/rotate-integration-secrets.mjs                 # dry run: counts per model
node scripts/rotate-integration-secrets.mjs --apply         # re-encrypt every row under k2
node scripts/rotate-integration-secrets.mjs                 # confirm 0 rows "would be re-encrypted"
# 3. Only then remove the old key from the environment.

# Roll back (before removing old keys):
node scripts/rotate-integration-secrets.mjs --apply --target-kid k1   # back to a previous keyring key
node scripts/rotate-integration-secrets.mjs --apply --rollback        # v: 1 under INTEGRATION_SECRETS_ENCRYPTION_KEY (previous release)
```

Options: `--batch-size <n>` (default 100) and `--artist-id <id>` (repeatable,
for a staged rotation). The script uses `DIRECT_DATABASE_URL`, else
`DATABASE_URL`. Never run it against a real database from an agent session.
Proof: `apps/api/test/integration/rotate-integration-secrets.test.mjs`.

`GET /integrations/status?artistId=` — requires a signed-in operator and membership; returns `providers` modes plus `googleConnection` summary. Artist context is resolved like other modules (`artistId` query, `x-artist-id`, session current artist, or first membership).

**BullMQ:** Queue `storyboard-enrichment`; worker runs inside the API unless `ENABLE_QUEUE_WORKER=false`. Jobs include `venue.enrich`, `research.refresh` (stubs), phase **4A** workflow jobs, phase **4B** **`digest.generate.daily`** / **`digest.generate.weekly`**, Manager **`manager.schedule.scan`**, and phase **5A** **`urgent.telegram.scan`** (same repeat interval as overdue/stale) — see `docs/workflow-automation.md`. Optional env: **`WORKFLOW_STALE_FOLLOWUP_DAYS`** (default `7`), **`WORKFLOW_AUTOMATION_REPEAT_MS`** (overdue/stale/telegram repeat, default 6 hours), **`WORKFLOW_DIGEST_DAILY_MS`**, **`WORKFLOW_DIGEST_WEEKLY_MS`** (digest intervals; defaults 1 day and 7 days), and **`MANAGER_SCHEDULE_SCAN_MS`** (default 15 minutes, minimum one minute). **Telegram:** optional **`TELEGRAM_BOT_TOKEN`** — without it, urgent Telegram sends use the **mock** path (audited, no network). **Phase 5B:** **`TELEGRAM_BOT_USERNAME`** (deep links), **`TELEGRAM_REGISTRATION_TTL_MINUTES`**, **`TELEGRAM_WEBHOOK_SECRET`** (optional; Telegram `secret_token` must match **`X-Telegram-Bot-Api-Secret-Token`**). Public webhook: **`POST /integrations/telegram/webhook`** — configure via Bot API **`setWebhook`**. See `docs/telegram-alerts.md`.

### Pro billing

Apply the ArtistPlan migration before enabling billing. Set `WEB_URL` to the web origin and enable the Stripe customer portal. Configure `STRIPE_SECRET_KEY`, `STRIPE_PRO_PRICE_ID` (a licensed $10 monthly USD price), and `STRIPE_WEBHOOK_SECRET` from the same Stripe environment. Missing values disable Checkout and Portal. Use test mode for verification.

Register one endpoint at `POST /billing/webhook` or the existing `POST /integrations/stripe/webhook`. Subscribe to `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, and `invoice.payment_failed`. Both routes update ArtistPlan in the event claim transaction. Members can read `GET /billing/status`. Only owners can start `POST /billing/checkout` or `POST /billing/portal`.

Each webhook route verifies **`Stripe-Signature`** with **`STRIPE_WEBHOOK_SECRET`** (rejects the request if the secret is unset), then claims the Stripe **`evt_`** id with a short processing lease so a retried delivery cannot run the handler twice. A crash before apply leaves an expired-lease retry path; a successful side effect writes **`appliedAt`** before **`completed`**, so a later lease expiry cannot re-run the handler. An in-flight unfinished claim returns **503** so Stripe keeps retrying. Complete and expire updates are conditional on **`leaseOwner`**. This path does not apply invoice payments.

**Workflow notifications API** (session + artist context via `x-artist-id` / session):

- `GET /workflow/notifications?limit=&unreadOnly=`
- `PATCH /workflow/notifications/:id/read`

**Workflow settings (phase 4B + 5A Telegram):**

- `GET` / `PATCH /workflow/preferences` — notification prefs for the signed-in operator on the active artist.
- `GET` / `PATCH /workflow/escalation` — read for any member; **PATCH owner-only** (artist thresholds).
- `GET` / `PATCH /workflow/telegram` — **GET** any member (readiness + owner-only fields redacted for non-owners); **PATCH owner-only** (per-artist Telegram urgent toggle, chat id, category flags). Does not replace membership email/in-app prefs.

**Operational intelligence (phase 5A):**

- `GET /dashboard/insights` — session + artist context; returns deterministic **booking health**, **opportunity risk** levels, **priority actions**, and **urgent signal** counts (used by the dashboard, booking pipeline badges, and weekly briefing snapshot).
  Approval signals use `approval_lifecycle_v2`: pending decisions,
  approved-ready execution, and unresolved unknown/failed outcomes are counted
  separately rather than collapsed into one pending total. Fresh
  `execution_in_progress` claims and conclusive provider checks remain
  available as informational state but stay outside live attention.

**Booking advisor:** `POST /booking-advisor/generate` creates a reviewable
booking brief and `GET /booking-advisor/latest` returns it. Members can record
`POST /booking-advisor/:id/feedback` with `{ "helpful": true | false }`.
When `OPENAI_ENABLED=false`, StoryBoard uses deterministic facts. The default
`OPENAI_ADVISOR_CONTEXT=aggregate` sends only counts and market metadata; the
explicit `full` setting can include CRM contact context. Advisor runs never
receive raw Gmail bodies and never perform provider actions.

## Manager OS and band operations

The booking advisor remains available for compatibility. New cross-functional
work starts in **Manager** (`/manager`) and **Band operations** (`/operations`).
Viewer access is read-only; members and owners can mutate normal workflow data;
only owners can change Manager AI/schedule settings or create/activate legal
document templates.

Manager routes:

- `GET` / `PUT /manager/profile`; `POST /manager/intake/complete`. Completing
  intake generates the saved preferred daily or weekly cadence so the first
  subsequent cache-only brief read has an immediate result.
- `GET` / `POST /manager/members`, `/manager/goals`, and
  `/manager/initiatives`; `PATCH /manager/members/:id`,
  `/manager/goals/:id`, and `/manager/initiatives/:id`
- `GET /manager/plan-health`; `GET` / `POST /manager/goals/:id/progress`
- `GET /manager/goal-measurements` — current `manager_goal_measurement_v1`
  projection for every goal, including source, observed/recorded values, drift,
  and bounded evidence IDs
- `POST /manager/goals/:id/sync-progress` with the last displayed
  `{ "observedValue": 2 }`; the API recomputes inside the transaction, rejects
  stale evidence with `409`, and creates an audited progress event only when
  the value changes
- `GET /manager/goal-paths` — read-only `manager_goal_path_v1` joins each active
  goal to its measurement, initiative, linked work, and ready prerequisite. It
  exposes missing/blocked/conflicting paths and never predicts effort,
  conversion, duration, or private capacity.
- `GET /manager/commitment-health` — ranked blocked, overdue, deferred,
  waiting, ownerless, due-soon, and unscheduled task commitments
- `GET /manager/context-health` — a deterministic, tenant-scoped projection of
  recorded identity, people, business, and current-execution context
- `GET /manager/knowledge-health` — consistency, confirmation, confidence, and
  review age for the caller-visible Manager memory. Owners include sensitive
  rows; restricted values remain excluded from provider context.
- `GET /manager/evidence-health` — read-only `manager_evidence_v1` coverage for
  live work, booking, projects, money, goals, and the working team. Each area is
  current, needs confirmation, stale, missing, or conflicted and carries a
  bounded next question plus tenant evidence IDs.
- `GET /manager/work-sequence` — read-only `manager_work_sequence_v1` task
  ordering. It separates ready-now work, in-progress work, manual blockers,
  unfinished prerequisites, and invalid historical order; and identifies which
  actionable task unlocks downstream commitments.
- `GET /manager/plan`; `POST /manager/plan/ensure` fills only missing
  `manager_plan_v1` records and never replaces user edits
- `GET` / `POST /manager/decisions`; `PATCH /manager/decisions/:id` records a
  choice, rationale, expected result, and review date; and
  `POST /manager/decisions/:id/review` records one immutable outcome lesson
- `GET /manager/brief?cadence=daily|weekly` and
  `POST /manager/brief/generate`
  `GET` is a cache-only read: it returns the latest current, shareable run or
  `null` and never generates, calls a provider, or writes. The member/owner-only
  `POST` is the explicit generation boundary.
  The Manager page requests the operating profile's saved cadence on first
  render and exposes both views. It renders every bounded output section:
  Today (maximum five), This week, Decisions needed, Waiting on, and Risks and
  opportunities. Manual cadence selection stays active until the operator
  changes it or switches artists; Refresh regenerates the cadence currently on
  screen. Risk percentages are record-confidence labels, not forecasts.
- `POST /manager/ask` accepts `{ "question": "What's pending for OKC?" }`.
  Open **Hey Duder** as a band member or owner. The answer
  includes links to records from the selected band. Common questions cover
  open bookings by city or venue, unanswered campaign pitches, finalized
  show pay, the next confirmed show and its advance, and named venue contacts.
  Other questions can use the existing Manager model when both the deployment
  and band have AI enabled. The model gets structured facts with numbered
  references. For those general questions the band audit keeps the question and answer,
  with their text removed from Activity and audit exports.
  “Prepare a follow-up for Example Hall” can offer an explicit **Prepare
  follow-up** button. It creates a draft approval through the booking workflow.
- A private booking request in Hey Duder keeps only routing metadata in its
  audit entry. A complete plan checks up to 31 nights without calling a model.
  Recheck uses `POST /manager/ask/calendar` with just city, month, year,
  weekdays (`days`, Sunday is 0) and slot. Both paths use the member or owner
  check and the same actor and band rate limit. Never submit draft wording to
  the calendar endpoint. A null calendar is unknown. If `revise` is true,
  update the dates or destination. An empty calendar still needs confirmation from the band.
  A source link checks `planBand` against the current session before loading
  records. Switching back requires an explicit selection in the band menu.
- `POST /manager/chat`; standalone, unambiguous feedback about the directly
  preceding answer is classified by `manager_natural_feedback_v1`, stored
  through the same audited per-operator feedback record, and acknowledged
  without a provider call. Mixed/action/completion language is not a verdict.
  The response includes `feedbackApplied` only when an exact answer was rated,
  so clients can update that message immediately.
  The same route uses `manager_context_capture_v1` after a code-owned context
  answer asks one exact question. Supported profile answers produce a previewed
  `update_profile_context` recommendation; the reply itself does not write.
  Accepting revalidates the original user answer and optimistic profile version
  before an audited atomic update. Sensitive, ambiguous, lineup, goal, and
  commitment answers are never coerced into profile fields.
  Explicit “add a task to …” and shared “remind us to …” requests route through
  `manager_task_capture_v1` without a provider call. The reply previews one
  title, optional date-only deadline, and an unassigned owner; it does not
  write. Relative dates require the saved Manager timezone. Ambiguous dates,
  personal reminders, multiple tasks, credential values, questions, and
  implicit plans fail closed. Acceptance re-parses the exact tenant source
  message, rejects equivalent open work, and creates one source-keyed Task in
  the recommendation transaction. The provider output schema cannot emit this
  action.
  Explicit existing-task requests route separately through
  `manager_task_update_v1`: complete/finish, start/in-progress, resume/unblock,
  block with a reason, reschedule/clear due date, and set/clear a waiting party.
  StoryBoard resolves one current artist Task and returns a preview; the chat
  turn does not write. Acceptance re-parses the exact source message, requires
  the same Task version, and compare-and-sets the mutation in the recommendation
  transaction. Pronouns, collisions, no-ops, credential values, unsupported or
  timezone-less relative dates, completed-task reopening, unfinished
  prerequisites, and impossible dependency dates fail closed. Provider output
  cannot emit this action.
  Explicit direct ownership requests route through
  `manager_task_assignment_v1`. For example, `assign "Confirm load-in" to
  Morgan` previews one current Task, one active band member, the owner
  transition, and the latest voluntary availability status. The chat turn does
  not write. Acceptance re-parses the source and compare-and-sets the same Task
  version, previous owner, active member, and current check-in inside the
  recommendation transaction. Ambiguous first names, task collisions,
  pronouns, implicit ownership, unavailable members, completed tasks, and
  no-ops fail closed. Limited or unknown capacity remains visible for the human
  decision. The provider cannot emit this action, and neither model context nor
  audit metadata receives check-in notes.
  Explicit project requests route through `manager_project_capture_v1`. Use an
  exact project kind, name, and date, for example `Create a release project
  called "Autumn EP" due 2027-10-15`. The response previews the active project
  and every dated `project_plan_v1` milestone. Acceptance reloads and re-parses
  the source message and atomically creates the artist-scoped project plus all
  source-keyed tasks. Equivalent type/name/date projects, vague or missing
  dates, multiple projects, implicit plans, questions, and credential values
  are refused. This action is code-owned and is absent from the provider output
  schema.
  Explicit event requests route through `manager_event_capture_v1`. For
  example, `Schedule a rehearsal called "Album run-through" on 2026-10-15 at
  7:00 PM`. The saved Manager timezone is required; the preview shows the exact
  status, local start, location, and active-lineup count. Acceptance reloads
  and re-parses the source, rechecks duplicate events and the exact active
  lineup, then atomically creates the artist event and one `unknown`
  availability row per active member. Events default to `draft`; `hold` or
  `confirmed` must be explicit. Missing/invalid timezones, DST gaps or repeated
  local times, multiple/implicit events, questions, secrets, stale lineups, and
  duplicate type/title/start combinations are refused. Provider output cannot
  emit this action, and acceptance never contacts anyone or writes Calendar.
  One-person event responses route separately through
  `manager_event_availability_v1`. Supported examples include `Mark Morgan
  available for "Album run-through"`, `Morgan can't make "Bluebird show"`,
  and explicit tentative/unknown changes. The preview shows the exact event,
  active member, and previous → next response. Acceptance reloads and re-parses
  the source, rechecks event/member resolution plus the current participant
  response/timestamp, and compare-and-sets or creates one `EventParticipant`
  inside the recommendation transaction. No-op, ambiguous, multi-member,
  sensitive, stale, and provider-generated changes are refused. It does not
  notify the member and does not copy a personal explanation into notes.
- `POST /manager/messages/:id/feedback` with `{ "helpful": true }` or
  `{ "helpful": false, "reason": "too_vague", "note": "..." }`. The write
  rechecks the persisted message visibility and current linked-memory boundary;
  a hidden response ID returns generic not-found without feedback or audit.
- `GET /manager/conversations?limit=1..20` — newest-first summaries with the
  latest message and total message count — and `GET /manager/conversations/:id`
  (bounded to 50 messages and the requesting operator's feedback). The web
  client merges late server summaries by ID/timestamp so a refresh cannot erase
  a new thread, and clears conversation state when the active artist changes.
- `GET /manager/memory`, `PATCH /manager/memory/:id`, and
  `GET /manager/learning`
- `GET /manager/follow-through` — tenant-scoped
  `manager_follow_through_v1`, bounded to the 200 most recently updated matching
  rows. It includes accepted and blocked recommendations, completed and
  approval-rejected recommendations resolved in the last 30 days, and older
  completed recommendations whose linked Task, Decision, Project, or Event is
  still active. It derives current state and, when applicable, a safe
  application destination from linked Tasks, Decisions, Projects, Events,
  memory facts, and Approvals; it never creates a parallel work record. Members
  and viewers receive only normal-sensitivity memory receipts. Owners may also
  see current sensitive or restricted receipts; archived or missing memory
  facts are omitted for everyone. Conversation-backed memory also requires an
  exact persisted source-message ID/timestamp binding; legacy unbound proposals
  are hidden and cannot expose an Accept control. Each projected receipt
  includes `canMutate` and `canReconcile`; sanitized member receipts derived
  from owner-private work set both false. Clients must also apply the operator's
  membership role before rendering any mutation control.
- `GET /manager/recommendation-eval-review?limit=3` — owner-only, read-only
  queue of completed, dismissed, or blocked recommendations from the last 90
  days that have no reviewed example for that observed stable-key result.
  `limit` accepts 1–5. Suggested and accepted work is excluded; fetching never
  infers usefulness, audits, promotes, or activates anything.
- `GET /manager/response-review?limit=3` — member/owner-only, read-only queue
  of the current operator's unrated answers from the last 90 days. `limit`
  accepts 1–5. Candidates are tenant-scoped, require a persisted Manager run
  and exact preceding question, and return at most one answer per conversation.
  Deterministic feedback acknowledgements are excluded so review cannot recurse.
  Reading never records a verdict; submit the existing
  `POST /manager/messages/:id/feedback` action explicitly.
- `GET /manager/response-eval-review?limit=3` — owner-only, read-only queue of
  the current owner's rated answers that do not yet have a response-eval row.
  It uses the same 1–5 limit, 90-day window, exact question/run requirement,
  tenant boundary, and one-answer-per-conversation selection. Reading never
  promotes or activates anything.
- `GET /manager/outcome-review?days=90` — read-only, tenant-scoped derived
  outcomes; `days` accepts 7–365 and defaults to 90
- `GET /manager/team-load` — read-only `manager_team_load_v2` projection over
  active members, open tasks, and current voluntary capacity check-ins. It
  distinguishes linked owners, exact-name legacy matches, system placeholders,
  and unknown labels; it reports recorded pressure and check-in freshness,
  never an estimate of hours or personal circumstances.
- `GET /manager/member-check-ins` and
  `POST /manager/members/:id/check-ins` — read append-only check-in history or
  record `available`, `limited`, or `unavailable` with optional `note` and
  offset-datetime `effectiveUntil`. Viewers read; members/owners write. Expiry
  must be future, cross-artist/inactive member IDs return not found, and note
  content is never copied to provider context or audit metadata.
- `GET /manager/eval-examples` and
  `POST /manager/recommendations/:id/promote-eval` (owner-only;
  `needs_revision` requires a 10–2000 character `notes` explanation)
- `GET /manager/response-eval-examples`,
  `POST /manager/messages/:id/promote-eval`, and
  `POST /manager/response-eval-examples/:id/resolve` (owner-only). Promote only
  after the same owner rates the answer; negative examples require
  `expectedBehavior` and a later code-registered `candidateVersion` to resolve.
- `GET /manager/evaluations/latest` and `POST /manager/evaluations/run`
  (owner-only; currently accepts only the code-registered `manager_os_v33`)
- `POST /manager/recommendations/:id/accept|dismiss|complete`; the optional
  body is `{ "reason": "wrong_priority", "note": "Release comes first" }`.
  Accept requires a supported typed action. Advice without one uses reviewed
  completion (`reason=already_handled`) or dismissal; legacy accepted/unlinked
  rows remain visible until a member resolves them. `reason=reconciled` requires
  a note of at least 10 characters and may close only a simulated or
  typed-but-orphaned Manager receipt. It records receipt closure without
  claiming that provider work succeeded. A receipt linked to a failed or
  `execution_unknown` Approval cannot use this path and must be reconciled in
  Approvals first.
- `GET` / `PUT /manager/settings` (PUT owner-only)
- `GET /manager/provider-context-policy` (owner-only; counts and active policy,
  never memory values)

Manager cadence is off by default. The owner-facing Manager card controls
`scheduleEnabled`, IANA `timezone`, local `dailyHour`, ISO-style `weeklyDay`
(Monday `1` through Sunday `7`), and `scheduleAudience` (`owners` or `team`).
The cadence itself comes from `ArtistOperatingProfile.communicationCadence`.
The repeatable `manager.schedule.scan` BullMQ job checks enabled rows every 15
minutes by default (`MANAGER_SCHEDULE_SCAN_MS`) and catches up after the chosen
hour within the same local day/week. A compare-and-set claim plus unique
`ManagerRun.scheduleKey` makes the local period idempotent; a stale claim may be
retried after 30 minutes. The run, completed claim, and in-app
`manager_brief_ready` rows are one database transaction.

Scheduled output remains deterministic unless the owner separately enables
both Manager AI and `scheduledAiEnabled`. This separation prevents normal chat
AI consent from silently creating recurring provider calls. `fullContextEnabled`
is still a separate owner data-policy choice. Disabling the schedule clears
`scheduledAiEnabled`, so recurring model use cannot reactivate silently.
Scheduled briefs create no email,
Telegram, calendar, Drive, legal, financial, or other provider action and never
accept their own recommendations.

The provider projection enforces source precedence, freshness, and sensitivity
before the read tool is called. `ArtistOperatingProfile` is authoritative for
`band_mode`, `home_market`, `twelve_month_ambition`, and `constraints`; every
profile write synchronizes those compatibility memory rows in one transaction,
and generic memory PATCH rejects them. `manager_knowledge_v1` labels conflicting,
unconfirmed, low-confidence, and stale facts so neither fallback nor model prose
treats them as settled. Standard redacted context may include `normal` memory
only. Full-context owner consent may add `sensitive` memory and CRM/operating
notes only to that owner's interactive chat. Shared and scheduled briefs always
use the redacted projection. Full-context chat marks the initiating user
message `owner_only` before any provider call and marks its assistant response
the same even when the provider fails, returns rejected output, or fallback is
deterministic. The message-visibility migration backfills both sides of
historical trace-bound full-context turns, quarantines conversations whose
legacy user/assistant counts reveal an unmatched request, and neutralizes empty
legacy titles. Non-owner
conversation/history/review reads hide those turns, while legacy unbound runs
hide the entire bounded window. `restricted`
memory is never supplied to the model. Model citations are
validated against the same projected ID set, and `ManagerRun.inputFacts`
remains redacted in all modes. Run traces record only policy summaries plus
whether provider context was attempted and accepted;
`GET /manager/provider-context-policy` exposes the same value-free summary to
owners.

Recommendations created from a full-context turn retain that provenance even
when the provider output was not used.
Only an owner may accept, dismiss, or complete them; a non-owner gets the same
generic not-found response whether or not they learned the opaque ID from audit
history. Normal/shared follow-through and provider-redacted history omit the
private title, reason, next action, priority, and preview. After an owner accepts
work into a shared authoritative Task, Event, Project, or Approval, teammates
may see only a generic receipt rebuilt from that record's current title/state.
Shared deterministic briefs/chat suppression and member-visible
`GET /manager/learning` results omit owner-only recommendation history,
outcomes, answer feedback, and recommendation reviews; owners retain their
private view.

`manager_follow_through_v1` is the read model for the closed recommendation
loop. `needs_action`, `in_motion`, `blocked`, and `completed` are projections,
not editable status columns. A linked Task, Decision, Project, Event, memory
fact, or Approval remains authoritative. Recommendation mutations return the
same projected receipt, and `GET /manager/conversations/:id` rebuilds each
stored action from its relational recommendation before returning it. A stale
message payload therefore cannot restore **Accept** after a hard reload.

Resolved memory recommendations also inherit the current memory record's
visibility. Archived or missing facts are omitted, members and viewers receive
only normal facts, and owners may inspect current sensitive or restricted
receipts. The resolved saved value is never copied back from conversation
preview JSON. Conversation titles, messages, proposed actions, continuity, and
provider history are re-projected from the fact's current visibility on every
read. Provider context remains separately constrained by the Manager
provider-context policy; owner UI visibility does not broaden model context.

Explicit remember directives use `manager_memory_capture_v3` and are classified
locally before provider routing. The complete value is scanned before the
1,000-character storage limit, including known credential-token shapes. If the
statement is sensitive, the persisted operator message contains only
`[Sensitive memory request removed before storage.]`, and the submitted value
is never sent to OpenAI. Ready proposals carry the exact persisted source
message ID and timestamp; acceptance reloads and rechecks that turn. New fact
keys are opaque SHA-256 digests. If that key already identifies archived,
sensitive, or restricted memory, recommendation acceptance fails closed for
every role before mutation or audit. Only an active normal fact may be refreshed
through chat; private/archive changes stay in the owner-controlled memory
editor. New Manager-memory audit metadata omits the key,
and Activity/weekly-summary read projections recursively strip historical
memory-key fields without altering stored audit rows. Ordinary non-memory
conversation continues through the configured deterministic or provider-backed
path.

Approval projection deliberately separates pending human review from an
approved request that is ready for explicit execution. An approved request
with a fresh `executionAttemptedAt` claim is `execution_in_progress` for one
hour. It is excluded from live attention and cannot be reconciled, replaced, or
closed from Manager while the original provider call may still be running. If
no final result exists when that lease expires, it becomes `execution_unknown`
and is blocked for append-only provider reconciliation; it is never represented
as executable or safe to retry. This stale uncertain attempted state wins
over failed, rejected, or expired sibling requests in a mixed approval batch,
so a known sibling result cannot make the unknown provider write retryable.
Failed, rejected, expired, and
mock-simulated provider work also remain blocked. Rejected and expired receipts
are terminal and cannot be reconciled from Manager. A member may use **Close
after review** only for a simulated or typed-but-orphaned Manager receipt after
recording what was verified. Linked failed and uncertain Approvals instead use
the Approval Center's immutable evidence history. `still_unknown` keeps the
Manager item blocked. `no_external_effect_observed` keeps the original request
closed and blocked but permits a separate newly reviewed request if the work is
still needed. `external_effect_observed` also keeps linked Manager work blocked
for manual repair; it is a human observation, not a recovered provider success
response. Viewer access is read-only. External execution still happens only in
Approvals.

The global Approval Center, dashboard, desktop/mobile shell, Manager brief,
weekly summary, and digests use the same `approval_lifecycle_v2` projection.
They distinguish a decision waiting on a human from authorized work waiting on
execution, a fresh leased execution, unresolved provider work, conclusive
reconciliation history, and approved records with no provider step. Approval event notifications deep-link
to the current Approval Center but remain historical until read. A failed
work-queue read is displayed as unavailable; it must not be converted into a
zero-count all-clear.

`manager_evidence_v1` is a separate, non-persistent operating-coverage check.
It composes the existing show/project readiness, goal measurement, booking
timestamps, open financial records, and working lineup without replacing any
of them. Missing means StoryBoard lacks a source; it never means the real-world
fact is false. Booking signals become needs-confirmation after 21 days and stale
after 45 days; old draft deals and settlements are called out explicitly. The
same result is shown in Manager, included in the redacted provider snapshot and
trace, and applied after either deterministic or model response generation. At
most one relevant record check is appended to a normal answer. A direct
confidence question returns the highest-risk areas and proposes no action.

`manager_work_sequence_v1` is also derived rather than editable. The source of
truth remains Tasks plus their explicit prerequisite links. It ranks ready work
by overdue state, downstream unlocks, and due date; waiting work stays distinct
from manual blockers. Direct sequence questions use this code-owned result and
bypass provider improvisation. Optional-model briefs and other chat responses
are rejected when they present a downstream task without its ready prerequisite.
The policy never estimates effort, duration, or actual member capacity.

Owner-reviewed response evals store a bounded question/answer/feedback snapshot
and refer back to the assistant message's linked, already-redacted
`ManagerRun.inputFacts` during offline replay. Useful examples must pass the
natural-response and grounding rules. Unresolved negative examples block the
candidate that produced them; only a later code-registered version can be
marked as resolving the expected behavior. Promotion, resolution, and eval runs
are artist-scoped and audited, and none of them changes the active version.

`OPENAI_ENABLED=false` is fully supported. With OpenAI enabled, set
`OPENAI_MANAGER_MODEL` (default `gpt-5.6-terra`). Manager inputs are
tenant-scoped snapshots covering operating goals/tasks plus current events,
booking replies and follow-ups, prospects, approvals, deals, invoices,
settlements, and the shared evidence-backed outcome review. CRM/provider text
is treated as untrusted data. Prompt/policy
version `manager_os_v33` with offline dataset `manager_evals_v45` retains the
current operator question and at most 12
recent messages; it rejects the entire model result when any cited or
recommendation evidence ID is unknown. Stored traces contain facts read, policy checks,
structured output, prompt/model version, and latency—not hidden reasoning.
Brief generation first collects all deterministic candidates rather than
stopping at the response limit. After repeat suppression,
`manager_priority_v1` ranks the full set using bounded record-derived factors
for event timing/readiness, unavailable members, commitment state, reply age,
approval state, overdue invoices, due reviews/follow-ups, and project health.
Grounded model candidates are merged into that set, evidence-overlap duplicates
retain the deterministic stable key, and the same ranking is applied before the
five-item Today limit. `ManagerRun.trace.priorityRanking` records factor codes,
plain-language labels, integer impacts, and omitted candidates; it contains no
hidden reasoning. The Manager UI surfaces the first item's non-baseline factors.
Cached briefs with an older prompt/policy version or a newer audited change to
the relevant operating aggregate set regenerate on read. Manager-run and eval
bookkeeping is not in that aggregate set, preventing a brief from invalidating
itself immediately after persistence.
Conversation may propose one `create_decision` draft only for an explicit
two-option choice. Acceptance creates an open, linked, tenant-owned decision;
the band must save real framing in a separate write before it can choose.
Conversation may also propose `remember_fact` only when the current operator
explicitly asks to remember the exact normal-sensitivity statement. The value
is displayed before acceptance and saved with operator-confirmation provenance
only after **Remember this**. Ordinary conversation and scheduled briefs cannot
write memory; operating-profile facts redirect to Band context, and credentials,
financial identifiers, and health information are refused before provider
routing or raw-value persistence.
Explicit education questions use `manager_coaching_v1` before provider
reasoning. The reviewed catalog covers common booking/deal structures, show
production, settlement, and release-rights concepts. Each response explains
the concept, why it matters, where it belongs in StoryBoard, and a bounded
caution; it may cite only current-artist records. Coaching is read-only,
records its topic IDs/provider bypass in the redacted run trace, and never
creates a recommendation. The external-action refusal runs first. The Manager
UI builds its **Learn as you go** prompts from `educationTopics`, with safe
defaults when no topics are saved.
Generated briefs remain limited to code-owned, typed proposals: low-risk
internal task/assignment, show-advance, and project-plan work plus
`event_logistics_v1` approval preparation. Event logistics acceptance creates
review rows only; provider execution still requires a separate human action in
Approvals. Briefs cannot invent tool names, create arbitrary records, or
execute an outside action.
Each assistant message links to the exact `ManagerRun` that produced it.
Members can record one idempotent feedback row per response/operator; feedback
is tenant-scoped and audited. Only aggregate helpful/correction signals enter
future response guidance—free-text notes are not injected into prompts.
Code maps common corrections (`incorrect`, `missed_question`, `too_vague`,
`too_long`, `wrong_tone`, and `missing_context`) to bounded presentation rules.
`manager_response_adaptation_v1` applies the relevant rules to future
deterministic and provider-backed answers for the artist using the existing
90-day feedback window. It can reduce deterministic list depth, remove a small
allowlist of canned phrases, repeat the exact current recommendation next step,
or ask one question already present in evidence health. It never consumes the
free-text note and cannot create evidence, change a recommendation, invoke a
tool, or expand authority. `ManagerRun.trace.responseAdaptation` retains only
the policy version, flags, list limit, and bounded correction reason codes.
A deterministic post-output gate rejects canned openings, assistant/meta
language, excessive length/formatting, and claims of completed outside actions;
the deterministic manager answer is used when model output fails the gate.
Chat may return one reviewable recommendation through the same recommendation
API. Acceptance permits `create_task`, an open `create_decision` draft, a
role-grounded `assign_task`, or one of two readiness-bound internal operations:
`generate_event_advance` and `generate_project_plan`. A deterministic brief may
also offer `prepare_event_logistics_approvals`; accepting it creates reviewable
Calendar/Drive approvals only, never a provider write. Assignment requires the
exact current-artist open task to still be unowned or system-labeled plus the
exact active member selected by the deterministic team-load view; equal role
matches remain unchosen and urgent recorded workloads are excluded. The
generators only create source-keyed internal Tasks, require the cited current
target to belong to the artist, recheck the event/project date, and commit with
the recommendation claim. Those internal actions cannot call a provider or
prepare/execute an Approval. Event-logistics acceptance instead creates or
reuses source-keyed pending approvals after rechecking the current event
fingerprint; it still cannot approve, execute, or call the provider.
For commitment questions, code requires the top recorded pressure item as
evidence and rejects duplicate task proposals. Generated briefs must keep a
high-severity commitment first or fall back to deterministic output. The model does not
receive provider-write, SQL, or arbitrary tool execution. Sending, signing,
publishing, payments, legal conclusions, and provider writes stay in Approvals.
Recommendation acceptance uses a transaction so concurrent clicks cannot
create duplicate tasks. Finishing a linked task attributes completion back to
the recommendation. Accepted work stays suppressed while its task is open;
accepted advice with no linked work is not suppressed indefinitely. Completed
work has a 14-day cooldown and dismissed work a 7-day cooldown.
Manager decisions use compare-and-set writes so concurrent choices cannot
silently overwrite each other. A choice becomes immutable once recorded; its
expected result and review date create a checkpoint, and a reviewed outcome is
append-only from the application's perspective. Open, due, and recently
reviewed decisions are included in the bounded Manager context.
`ManagerContextHealth` is derived rather than editable. Its four 25-point
dimensions and ordered missing questions come from the operating profile,
working lineup/responsibilities, active goals, events, projects, and booking
opportunities. A zero-dollar budget is known context. The score describes
record coverage only; it is never a judgment or forecast about the artist.
Dismissal reasons, response helpfulness, correction reasons, and 90-day
acceptance/completion metrics are visible in the Manager workspace. Members
edit profile-owned facts through Band context. Other normal memory can be
confirmed, corrected, or archived by members; sensitive/restricted memory and
sensitivity changes remain owner-controlled. Archiving memory removes it from
reasoning without deleting audit history.
An owner may promote a decided recommendation to the local eval set with
`{ "label": "useful|not_useful|needs_revision", "notes": "..." }`.
The snapshot contains the bounded recommendation/outcome shape, not full input
facts, conversation history, or provider data. Promotion is idempotent per
recommendation and never activates a prompt/policy version.

Goal progress accepts exactly one of `value` or `delta`; a delta requires an
existing current value. Each update transactionally changes the goal and adds
an immutable `ManagerGoalProgressEvent` with the prior value, actor, and note.
Numeric goals use `targetDirection=at_least|at_most|exact`; omitted create
values default to `at_least`, while PATCH requests apply only fields explicitly
sent. The shared `manager_goal_target_v1` projection is the source of target
state and language in goal paths, plan health, chat, and acceptance checks.
Goals default to `measurementKind=manual`. A member may instead select
`qualified_prospects`, `confirmed_gigs`, `completed_gigs`, or
`completed_projects`. Qualified prospects count the current qualified/converted
pool. Gig counts use the goal creation/deadline performance window. Completed
projects count only projects explicitly linked by `goalId`. The Manager exposes
drift but never synchronizes it automatically; unsupported metrics remain
manual. Repeated synchronization at the same observed value is a no-op.
`GET /manager/plan-health` is deterministic: it scores active goals from
deadlines, recorded measurements, linked initiatives, blocked work, and linked
task state, and returns the reasons/evidence for every classification.
Plan health also flags unassigned open tasks, but does not infer linear pace or
the probability of hitting a target. An “on track” result means only that the
recorded work contains no contradiction or blocker. Intake creates two band-mode-specific
goals, one initiative per goal, and three dated starter tasks per initiative.
Tasks start unassigned intentionally; use the Tasks workspace to choose a
linked active band member. Legacy text labels remain visible for existing
imports, but new UI assignments use member IDs. Blocked tasks need a reason;
the workspace can also record a waiting party and reschedule a date.
`ManagerCommitmentHealth` is
derived from current task facts and deferral history, never edited as a score.
Re-running plan ensure is idempotent.

Manager chat supports a bounded set of natural follow-ups—“why that?”, “is
that still right?”, “what is blocking it?”, “tell me more”, and “do that”.
`manager_conversation_continuity_v1` uses only the immediately preceding
structured recommendation in the same conversation. It rechecks that exact
stable key or typed action against current deterministic projections. If the
reference is absent or ambiguous, the response asks the operator to name the
task, show, goal, or project. A pronoun never accepts or duplicates work; the
original reviewed action remains the only acceptance surface.

Direct named-record questions use `manager_subject_reference_v1`. Candidate
goals, tasks, shows, projects, decisions, opportunities, prospects, offers,
invoices, and settlements come only from the active artist's bounded Manager
snapshot. The resolver accepts full labels, quoted fragments, or a unique
distinctive token paired with a compatible record-kind word. It asks which
record was meant when names collide and returns an explicit missing-record
question for an unmatched quoted name. Resolved and ambiguous routes bypass
the optional model so OpenAI-on and deterministic operation enforce the same
tenant and evidence boundary.

The Learning from your choices panel uses `manager_response_review_v1` to
recover recent answers that the current operator has not rated. It displays one
at a time with the original question, answer, and a plain selection reason.
Opening or refreshing the inbox is side-effect free. Helpful or Needs work uses
the existing tenant-scoped audited feedback write, immediately refills the
queue, and still requires a separate owner action to enter the evaluation set.
No feedback automatically edits or activates prompts, policy, schema, or code.

Owners also see `manager_response_eval_review_v1` beside the ordinary review
inbox. A helpful answer can be added explicitly as `useful`; a Needs work
answer requires a 10–3000 character expected behavior before it can be added as
`needs_revision`. Both reuse the audited promotion route and disappear from
the triage queue only after that write succeeds. Promotion merely adds a local
regression example: it does not resolve a failure, pass the offline gate, or
activate a Manager version.

Owners see `manager_recommendation_eval_review_v1` in the same Learning panel.
It retains the finished recommendation, outcome reason/note, prompt version,
evidence IDs, and current linked task or decision state. One latest item per
stable recommendation key is presented; an existing review suppresses older
duplicates through that observed outcome, but not a genuinely later result.
The owner explicitly keeps the pattern as `useful`, marks it `not_useful`, or
adds a written `needs_revision` case. A successful promotion refills the queue
and updates the 90-day advice-review metrics. It does not edit or activate a
Manager version.

The Manager page loads ten recent conversation summaries and opens the newest
thread initially. New conversation preserves that history; choosing another
thread replaces the visible message set through the tenant-scoped detail route
and clears any unsent draft. New replies update the local title, latest-message
preview, count, and ordering. Follow-up continuity and named-record resolution
therefore stay within the selected conversation rather than merging context.

The evaluation runner is offline and makes no provider request. It executes
the code-registered golden scenarios and checks owner-reviewed examples. An
unresolved `needs_revision` example for the candidate version fails the run.
Results are stored in `ManagerEvaluationRun` for review; there is deliberately
no activation endpoint. `pnpm manager:eval` runs the golden gate without a
database; the owner-only UI/API adds the artist's promoted examples and stores
the result.

`pnpm test:e2e` resets only the explicitly named test database after validating
that its name contains `test`, then seeds it. Browser coverage therefore
exercises first-time intake on every run instead of inheriting old test data.
The runner forces its production build environment internally, so an unrelated
shell-level `NODE_ENV` cannot invalidate Next.js prerendering.
The Playwright Chromium suite in `apps/web/e2e` establishes its own domain
prerequisites and covers booking (including approved immediate-send execution
and follow-up creation), Manager, operations, finance, tasks, two-band pilot
access, approval-gated event logistics, and the day-of live-run cursor without
depending on a previous case's records.
Gig-title asserts on Band operations stay scoped to the event card so
show-control and live-run cannot trip Playwright strict mode. The approval lifecycle journey also
invalidates prepared logistics by changing the event, verifies that execution
fails closed, and confirms the quarantined result stays visible and
non-retryable across Dashboard, Approvals, and Operations. That same existing
journey now records an append-only no-effect provider check, verifies the
reconciled history after reload, confirms live dashboard attention clears, and
shows that Operations offers only a separate newly reviewed Calendar approval.
The responsive-shell journey also verifies that crossing the desktop breakpoint
closes the mobile navigation drawer and restores document scrolling.
It never exposes Retry or re-executes the original request. The cases still
share the same reset database, and per-test retries remain intentionally disabled so a
retry cannot hide state leakage or an idempotency regression. Failed runs
retain a Playwright trace and should restart from the database reset. If
`3000` or `4000` is occupied locally, the runner now auto-picks nearby free
ports (and logs the fallback). You can still set `E2E_WEB_URL` and/or
`E2E_API_URL` explicitly when you need fixed endpoints.
The CI container smoke waits for API and web readiness independently, verifies
that the landing page renders a host-resolvable Dev login URL rather than the
internal Compose hostname, and then verifies that dev login writes an
`sb_session` cookie. Playwright follows that same visible link in every focused
browser journey.

Operations routes:

- `GET` / `POST /events`, `GET` / `PATCH /events/:id`,
  `POST /events/from-opportunity/:opportunityId`, participant upsert, and
  advance generation
- `POST /events/:id/prepare-logistics-approvals` — for a confirmed gig with an
  exact start, end, and IANA timezone, create or reuse one pending approval for
  each missing Calendar and/or Drive channel. The route never calls Google.
  A rejected channel can use this explicit route to create a new reviewed
  attempt. A failed provider attempt cannot be prepared again until a member
  checks the provider in Approvals. `still_unknown` remains quarantined;
  no-effect evidence permits a separate newly reviewed attempt;
  external-effect evidence blocks a duplicate and requires manual repair.
- `GET /events/readiness?days=90` and `GET /events/:id/readiness` — bounded,
  tenant-scoped, read-only readiness signals with category scores, confidence,
  evidence IDs, and prioritized gaps; `days` accepts 1–365
- `GET /events/:id/day-of` — the tenant-scoped event, active lineup, shared
  readiness result, deterministic current/next show-day view, and
  `ops_live_run_v1` live-run projection. Day-of no longer invents a four-hour
  live window when `endsAt` and `curfewAt` are missing; started-with-no-end is
  post-show / overdue, not live. Operator document URLs accept only
  credential-free `http:` / `https:`.
- `POST /events/:id/live-set-position` — owner/member write of the recorded
  live-set cursor on the assigned set only. Null clears it. A missing set
  fails closed (`will not substitute a set`). A foreign item is 404. Same
  cursor is a no-op. Returns the full day-of payload.
- `POST /events/:id/after-show` — owner/member `ops_after_show_v1` write of
  attendance, gross revenue, lessons, and relationship outcome. Requires the
  read receipt in `expectedUpdatedAt`. The service compares that value inside
  a serializable transaction, writes only those four facts, and records
  `event.after_show_recorded` in the same transaction. A stale receipt
  returns `409` without changing facts, status, or audit. Upcoming, undated,
  and non-gig events fail closed. Same-facts replay is a no-op. The write
  never marks the gig completed and never creates a settlement. Returns the
  full day-of payload. `PATCH /events/:id` cannot include wrap-up fields.
- `POST /events/:id/schedule`, `PATCH /events/:id/schedule/:itemId`, and
  `DELETE /events/:id/schedule/:itemId` — strict, tenant-scoped custom
  run-of-show checkpoints; owner/member writes only. Day-of checkpoint
  editors interpret `datetime-local` values in the event IANA timezone.
- `GET` / `POST /songs`, `/setlists`, and `/projects`; item updates use
  `PATCH /songs/:id`, `/setlists/:id`, and `/projects/:id`. `POST /songs/import`
  dry-runs (default) or applies a local Vault `app_api.json` StoryBoard feed
  and/or Show Night `show.json` or a local official-set dump onto the current
  artist only. The Vault `master_catalog.json` spine is rejected as an import
  file. Public suggestions are not the official set.
  When a Vault payload is present, Show Night binds a running order to planned
  Vault titles and does not mint covers or unknown songs. Default planning
  consumes Vault's published default-live slice; parked catalogs stay out unless opted in.
  Band operations → Music & setlists can preview and apply the same local JSON.
  Setlist reads include the derived
  `setlist_summary_v1` timing summary; writes replace the submitted ordered
  item list atomically after validating every song belongs to the active artist.
  `PATCH /setlists/:id` requires the read receipt in `expectedUpdatedAt`. The
  service compares that value inside a serializable transaction, advances the
  version with the setlist and item write, and records the audit event in the
  same transaction. A stale receipt returns `409` without replacing items or
  writing audit; clients must refresh and let the person reapply the edit.
- `GET /projects/readiness`, `GET /projects/:id/readiness`, and
  `POST /projects/:id/generate-plan` — explainable active-project health plus
  idempotent type-specific milestone generation
- `GET` / `POST /deals`, `PATCH /deals/:id`, document generation, and
  approval-gated delivery preparation
- `GET` / `POST /document-templates`, `PUT /document-templates/:id/activate`
  (owner-only writes)
- `GET` / `POST /invoices`, `PATCH /invoices/:id`,
  `POST /invoices/:id/record-payment`
- `GET` / `POST /expenses`, `PATCH /expenses/:id` for event/project costs
- `GET` / `POST /settlements`, `PATCH /settlements/:id`,
  `POST /settlements/:id/finalize`
- `GET /ledger/members`, `GET /ledger/members/:bandMemberId`, and
  `GET /ledger/export.csv` accept a single `currency` (default USD).
  `GET /ledger/currencies` lists the band's currencies from manual entries
  and finalized settlements, with USD always included. Owners and members
  can use `POST /ledger/entries` with a three-letter `currency` (default USD)
  and `DELETE /ledger/entries/:id`.

In the Operations Deals ledger, a positive balance means the band owes the
member. Finalized settlement splits add earnings on the UTC finalization date.
A split marked paid subtracts its amount on the UTC paid date. Manual
reimbursements add to the balance, payments and advances subtract from it, and
adjustments retain their sign. Manual entries use the selected currency and
the entered calendar date. The CSV lists activity for the selected currency
chronologically with signed amounts and a separate running balance for each
member. Manual entry changes are audited
without their note text.

All relationships are re-checked in the service layer. Cross-artist IDs return
a generic not-found result before write/audit. Payments require an artist-wide
idempotency key, exact currency, positive integer minor units, and cannot
overpay. Invoice PATCH uses the same serializable `paidMinor` compare-and-set:
it cannot mark paid without `PaymentRecord` rows, cannot lower the total below
recorded payments, and cannot change currency after a payment. Voided invoices
are immutable (no payments, no later PATCH, no un-void). An invoice with
recorded payments cannot be voided. One event has at most one settlement; a
duplicate create fails closed. Finalized settlements freeze included expenses
and the PDF snapshot; later event expense creates and patches fail closed.
Agreement
templates include a not-legal-advice disclaimer and must be activated by an
owner. PDFs have a one-page limit of 58 rows after wrapping at 92 characters,
including the title, blank rows, and disclaimer. Oversized content returns a
400 validation error before any agreement/snapshot write or success audit;
shorten the title or reviewed text, or remove extra blank lines, while keeping
all required terms and disclaimers. Pagination is not supported.
Current Gmail delivery prepares a reviewed draft referencing the
StoryBoard PDF snapshot; attach the PDF manually until binary Drive/Gmail
adapters are implemented and provider-tested.

Show readiness is derived from current StoryBoard records and is not stored as
an editable truth. The 100-point score covers people (25), schedule (20),
contacts (10), deal/payment (20), advance (15), and performance preparation
(10). A missing date or unavailable active performer blocks readiness. Missing
premises lower confidence, and proximity raises unresolved gaps to higher
urgency. Manager briefs and chat consume this same result.

The default seed skips catalog import. Set `VAULT_CATALOG_PATH` to preview an
explicit local `app_api.json` export and `VAULT_CATALOG_APPLY=true` to apply it.
StoryBoard also imports catalog JSON through `POST /songs/import` or
`pnpm catalog:import -- --source ./app_api.json` (dry-run by default).
`GET /songs/status` reports the recorded library and import provenance. Use
local JSON in `app_api.json` format. Details:
[`catalog-import.md`](catalog-import.md) and [`APPS.md`](../APPS.md).
`SEED_DEMO_OPS=true` can add generic demo songs/invoice rows for local UI
practice; prefer Vault import. It does not load a live catalog.

`ops_next_action_v1` is the shared next-step projection for existing Band
operations, booking pipeline, and Booking inbox surfaces. Event cards repeat
`ShowReadiness.nextAction` and deep-link setlist attach, duration gaps, and
unpaid deposits to the matching tab. `ops_show_control_v1` sits above the
Band operations tab strip: it selects the live, overdue, or next recorded gig
(without inventing live from a missing end), names the exact assigned set or
an honest unassigned/unavailable/missing state, and shows Travis's open
booking posture. The single next action is navigate-only; viewers and members
use the same deep-link. It is rendered before the compact recorded-posture
cards, with a code-owned source label such as Live show, Set readiness, Show
money, or Booking pipeline. Those show/set/booking cards are evidence for the
priority and expose no additional controls. A booking-read failure does not
lock event or setlist edits. After the recorded show window, the same control opens the existing
day-of after-show wrap-up before stale pre-show or future-show readiness gaps;
it still does not invent results or close the gig. Once wrap-up facts exist,
the same control hands off to a draft settlement on Deals (`focus=money`)
without creating or finalizing money. Day-of then runs
`ops_live_run_v1`: the assigned set is advanced only
from an explicit recorded cursor, after-show facts stay closed until the
recorded start, wrap-up uses the dedicated version-bound write, and wrap-up
never auto-completes the gig. Invoice rows refuse payment on voided
invoices, keep a stable payment idempotency key for a retry, and require an
optional show link so deposit readiness can see the invoice. Settlement create
is labeled as a draft write. Booking cards name Travis's next recorded step
and warn that confirming creates a gig; they never auto-pitch.

Open **Music & setlists** in Band operations to correct duration/key and build
running orders after Vault import. Song duration uses `m:ss` in the UI and remains
nullable. A setlist may contain up to 100 ordered songs, breaks, and notes;
every break/note requires a label, and only song rows may reference a saved
song. Reorder controls, transition cues, set notes, and draft/active/archive
status are persisted through `PATCH /setlists/:id`. The displayed duration is
song time only. Breaks are excluded because their duration is not modeled, and
missing song durations remain explicit. Show readiness awards full setlist
timing credit only when at least one song is present and every song duration is
known. The editor sends its explicitly reviewed base `updatedAt` with every
save, not a newer value that happened to arrive as refreshed page props.
`packages/shared/src/setlist-draft.ts` owns the browser-memory draft lifecycle:
new saved snapshots cannot replace dirty fields, save attempts bind an exact
submitted draft/revision, and only a matching same-record, newer saved receipt
can confirm that write. Missing versions, malformed responses, and uncertain
writes disable saving until a fresh read can be reviewed.

**Review latest saved version** uses the existing band-scoped `GET /setlists`
and requires exactly one matching record. The inline comparison shows name,
status, set notes, every ordered song/break/note, and transition cues. **Keep my
draft** changes only the reviewed base; **Use latest saved version** explicitly
discards the whole local draft. Neither sends a request to save. The separate
**Save running order** still refuses a concurrent save made after that review.
There is no automatic merge, resend, localStorage, or second setlist store.

`operations/setlist-builder.tsx` stays mounted with a stable setlist ID within a
band-keyed music workspace. Switching Operations tabs or receiving a background
refresh preserves drafts. An incomplete workspace read retains only the last
complete view for that same band, marks it as stale, and pauses edits. Initial
read failures never claim the library is empty. **Retry workspace** is outside
the disabled edit fieldset and calls `router.refresh`, retaining the draft
while a new view loads. Review/save requests have a 15-second deadline covering
the response body too; timeout is an uncertain result requiring a fresh review,
not proof that no server write happened. Reads and writes are pinned to
the confirmed band; a confirmed band change resets the music editors. A full
reload, leaving Operations, closing the page, or changing bands **does not
persist unsaved drafts**. Save before doing those things. Catalog preview/apply
also pins its requests and reviewed payload to this band. The Music grid fits a
phone viewport; below the desktop breakpoint, shell command/integration tools
remain below content instead of sticking over the setlist editor.

Verification for the 2026-09-04 setlist draft slice: 83 shared tests (21 new
draft-lifecycle cases), 295 API unit tests, 5 disposable database integration
workflows, and 24 Chromium journeys including stale/repeated conflicts,
explicit no-write review, tab/refresh retention, interrupted saves, and failed
review reads, real request deadlines, injected loader-failure/in-place retry,
mobile layout, and band-pinned catalog requests. Typecheck, lint, both production builds, and 99 Manager evaluation
checks also pass locally. Local test PostgreSQL is 15.18 with Redis 7.4.11;
hosted Quality remains the PostgreSQL 16/container verification authority.

In Band operations, expand **Manage readiness details** on an event to record
each active member's availability, attach an artist-owned venue/contact/setlist,
and edit the location, show-day schedule, guarantee/deposit, production notes,
and technical URLs. For gigs, **After the show** is a separate save:
attendance, gross revenue, lessons, and the buyer/venue relationship outcome
go through `POST /events/:id/after-show` with the last-seen event `updatedAt`.
Saving event details cannot overwrite those facts. Blank values remain
unknown. Relationship IDs are revalidated by the API. Schedule
patches are validated against both the submitted fields and the event's saved
timestamps; load-in, soundcheck, doors, set, and curfew cannot be reordered by
a partial update. Every successful event or availability write is audited.

Use **Time off** in Band operations to record vacations and other blocked days.
`GET /members/unavailability` accepts optional `from` and `to` calendar dates
(`YYYY-MM-DD`) and returns ranges overlapping that window, including both
boundaries. A block covers up to 366 calendar days, including the start and
end. Owners and members can add and remove blocks for any band member.
Viewers can read the list. The upcoming list starts on the current UTC date.

Use **Repeats** for weekly or monthly time off. The start and optional end
dates are inclusive. Days 29–31 are skipped in months without that date.
Owners and members can add and remove up to 20 rules per band member through
`POST /time-off/rules` and `DELETE /time-off/rules/:id`.
All band roles can use `GET /time-off/rules` with an optional `bandMemberId`
filter. Recurring occurrences count as time off in event and rehearsal
warnings. Expansion is limited to the first 400 calendar days per window.

`GET /events/:id/conflicts` checks only the event's start date in its recorded
timezone. It uses UTC when the timezone is missing or invalid. Matching blocks
take precedence over an unavailable event response for the same member, and
identical ranges appear once. For an undated event, only event responses apply
and the response dates are null. Warnings are informational and saving remains
available.

The same editor shows the `event_logistics_v1` Calendar and Drive state. A gig
must be `confirmed` and have `startsAt`, `endsAt`, and `timezone`; the end must
follow the start. **Prepare approvals** creates or reuses only the one or two
review records needed for the currently missing or explicitly re-preparable
channels.
After a member approves and executes them from Approvals, the provider Calendar
event ID and Drive folder URL appear on the event. Preparation is idempotent by
artist/event/fingerprint/channel/attempt. Confirmed gigs create normal opaque
Calendar events; legacy `calendar_hold_batch` inputs without the confirmed kind
remain transparent `HOLD:` events. Mock execution is labeled `simulated` and
does not claim Google changed; connect Google before preparing a replacement.
If the event type/status, title,
start, end, or timezone changes before execution, the approval fails closed and
current gig data must be reviewed again. A rejected channel may be deliberately
re-prepared. A failed provider attempt is quarantined because its remote outcome
may be unknown; inspect Google and append the checked result in Approvals.
`still_unknown` remains blocked. A no-effect conclusion permits a separate new
approval, never a retry of the original. An external-effect conclusion blocks
duplicate preparation, does not auto-link a provider reference, and leaves the
related Manager work blocked for manual repair. If already-linked event details
later change, update the existing Google record manually; StoryBoard does not
create a replacement.

The outcome review is non-persistent derived data. It looks back 7–365 days at
completed/cancelled gigs and projects, completed tasks, explicit campaign
results, event invoices/expenses, and settlements. Confidence is premise
coverage, not a model score. Gross and expenses are grouped by currency;
settled net is shown only for a recorded settlement. Settlement creation and
recalculation deduct only expenses in the settlement currency, leaving other
currencies separate for review. Draft expenses remain editable. Finalization
re-reads matching expenses, attaches them transactionally, recalculates net/member splits, and
freezes those values with the PDF. Later or historical expense drift is reported
by the outcome review rather than silently changing the finalized document.

Open **Day-of view** from a gig card for the phone-oriented live workspace. It
derives the next checkpoint from load-in, soundcheck, doors, set, curfew, and
custom schedule items. Members and owners can add, correct, and remove custom
travel calls, meals, support slots, changeovers, meet-and-greets, and similar
checkpoints inline; the canonical load-in through curfew fields remain in the
main event editor. Custom checkpoint end time must follow its start, rows
inherit tenant ownership through their event, and cross-artist event/item pairs
fail before write or audit. The view also shows overdue/open advance work, availability,
contact/map actions, setlist, production links, expected fee/deposit, recorded
payments, and invoice balance; and permits explicit availability and task-state
updates through the existing audited APIs. Refresh recomputes all relative time
against the server clock. Manager uses this same derived signal only when the
show is within 24 hours.

Project readiness is also derived rather than editable. It scores target date,
milestone existence/completion, dated work, real owners, success metrics,
assets, and budget/spend; explicitly reports overdue/blocked/unassigned work
and overruns; and carries record evidence. **Generate missing milestones**
works backward from the target date using `project_plan_v1` templates for
release, content campaign, tour, or business projects. Generated rows are
ordinary project-linked Tasks with nullable artist-unique source keys, so
reruns fill only missing template work and preserve renamed, completed, or
re-dated tasks. The focused project workspace manages owners/status, facts,
metrics, budget, and asset links. Manager uses the same readiness result for
release/project questions and weekly prioritization.

## Show money (deposits, profit, invoice drafts)

Records and calculates only. There is no send, charge or payment-link route.

| Method | Path | Who |
| --- | --- | --- |
| GET | `/show-money/:eventId` | any member of the band |
| PATCH | `/show-money/:eventId` | member or owner; needs `expectedUpdatedAt` |
| GET | `/show-money/:eventId/invoice-draft?kind=invoice\|deposit_request` | member or owner; confirmed or completed shows |
| GET | `/show-money/rollup?month=YYYY-MM` | member or owner |
| PUT | `/show-money/member-shares` | owner; active members, totalling 10000 basis points |

- A saved settlement sets the gross; otherwise the show's deal terms project it,
  falling back to the accepted deal where the show is blank. Missing terms give
  `null`, never zero.
- Profit is gross less this show's expenses, agent commission (on deal pay) and
  the house cut (on merch). The settlement sheet's net is unchanged and takes off
  expenses only.
- Today raises `money_overdue` for a booked show whose deposit date passed
  unreceived, or whose balance is unpaid after its due date (show date by
  default), for 120 days. A finalized settlement counts as squared up. While
  Today is asking to settle a show, its balance item is held back.

## Networking

People worth knowing who are not rooms. Reads are open to any role. Members and owners create and draft. Nothing on these routes sends mail.

| Method | Path | Who |
| --- | --- | --- |
| GET | `/networking/connections?view=leads\|all\|suggested&limit=` | any member of the band |
| GET | `/networking/connections/:id` | any member of the band |
| POST | `/networking/connections` | member or owner |
| PATCH | `/networking/connections/:id` | member or owner |
| POST | `/networking/connections/:id/touches` | member or owner; a logged reply can opt the address out |
| POST | `/networking/connections/:id/ledger` | member or owner |
| PATCH | `/networking/ledger/:entryId` | member or owner; settles one open ledger row |
| POST | `/networking/connections/:id/prepare` | member or owner; one pending Gmail-draft approval, or 409 |
| POST | `/networking/suggestions/refresh` | member or owner; suggested bands from discovery, no contacts |

`prepare` writes `outbound_email_batch` with only `drafts`. The link back is `ApprovalRequest.sourceKey` (`network:<connectionId>:<touchId>`) and `NetworkTouch.approvalRequestId`. A second prepare while a draft is open returns 409 and the words "Nothing was prepared."

## Booking acquisition

### Reviewed pipeline stage changes

`PATCH /booking-opportunities/:id/stage` accepts exactly:

```json
{ "stage": "confirmed", "expectedUpdatedAt": "2026-09-06T18:00:00.123Z" }
```

Use the `updatedAt` returned by the opportunity read that the operator reviewed.
Owner/member membership and the existing CSRF boundary remain required. Missing
or malformed versions return 400; stale versions and concurrent changes return
409 without committing the stage, gig, or audit. Load current details and review
again; do not automatically retry. A fresh same-stage request is a no-op. A
stale same-stage request still returns conflict so a lost response is resolved
by reading the record.

The shared stage policy preserves hold → offer negotiation and confirmed →
closed, and disallows reopening closed opportunities. Confirmation creates a
missing linked internal gig using the opportunity title, venue, and target date;
it preserves an existing linked gig unchanged. Closing the opportunity leaves
the gig unchanged. The UI displays missing details and explicitly labels the
stored target instant as UTC because the opportunity has no show-timezone
field. No Calendar/Drive/Gmail call, contract, payment, or pitch is implied.


All routes below require a signed-in artist member. `GET` is available to
viewers; `POST`, `PUT`, and `PATCH` require an owner or member. Every write is
audited and rejects cross-artist relationship IDs with a generic not-found
response.

- `GET` / `PUT /booking-profile` — quick profile draft/readiness. A ready profile
  has a home city, genres, capacity min/max, and booking pitch; press kit and
  live video remain optional.
- `GET /booking-prospects` / `GET /booking-prospects/:id` /
  `POST /booking-prospects` / `PATCH /booking-prospects/:id` — artist-scoped
  venue, festival, private-event, and corporate-event leads.
- `PUT /booking-prospects/:id/contact` — link an existing artist contact or
  create the prospect's buyer/promoter contact inline; the operation is
  tenant-checked, atomic, and audited.
- `GET /booking-prospects/discover?city=&region=&country=&keyword=` — bounded
  Ticketmaster venue/event signals when configured. Otherwise returns
  `{ mode: "manual" }` and no generated leads.
- `POST /booking-prospects/:id/convert` — qualified prospect → idempotent target
  opportunity. Only a `venue` prospect creates a physical `Venue`; private and
  corporate leads remain venue-less and can create/link a buyer contact.
- `GET` / `POST /market-sprints` and `GET` / `PATCH /market-sprints/:id` — a
  city-focused booking workspace. Sprints link prospects and campaigns and
  return funnel counts plus overdue campaign follow-ups.
- `GET` / `POST /booking-campaigns`, `PATCH /booking-campaigns/:id`, and
  `POST /booking-campaigns/:id/recipients` /
  `PATCH /booking-campaigns/:id/recipients/:recipientId` — draft campaign and
  recipient management. Only qualified prospects can be recipients.
- `POST /booking-campaigns/:id/prepare-approval` — renders and returns every
  recipient-specific preview, then creates `outbound_email_batch` for the
  default draft mode or `outbound_email_send_batch` for explicitly selected
  immediate delivery; preparation itself makes no Gmail API call.

Campaign templates permit only `{{artistName}}`, `{{contactName}}`,
`{{prospectName}}`, `{{market}}`, `{{bookingPitch}}`, and `{{pressKitUrl}}`.
When an approved campaign batch executes, StoryBoard creates Gmail **drafts**,
marks recipients `drafted`, and makes one linked follow-up task (seven days by
default, editable per recipient). Campaigns may instead select **send on
execution**: approval and a separate Execute action remain mandatory, then
StoryBoard sends at most 25 ready recipients immediately and creates follow-up
tasks only for confirmed successful sends. Existing and draft-only campaigns
continue to create Gmail drafts. Unknown delivery is never retried automatically.

Google grant failures mark only the connection version used by the failed
request. A later reconnect remains active. A selected personal sender must
have an active, decryptable grant with Gmail compose permission. An unusable
selected sender requires reconnecting and never silently falls back to the
band sender. Band inbox-only grants remain distinct from send-ready grants.

When the deployment explicitly enables `GMAIL_REPLY_SYNC_ENABLED`, an owner can
reconnect Google with `gmail.readonly` (**Connect inbox reading**,
`access=inbox_read`, which asks only for Gmail read plus the account email and
keeps permissions already granted; the default connect never asks for Gmail
read) and opt the artist into tracked replies:

- `GET /booking-replies` and `GET /booking-replies/:id` — known campaign-thread replies.
- `GET` / `PATCH /booking-replies/settings` — readiness plus owner-only sync/AI consent.
- `POST /booking-replies/sync` — bounded manual check of StoryBoard-created threads.
- `POST /booking-replies/:id/analyze` — transient, explicitly enabled AI analysis.
- `POST /booking-replies/:id/apply-terms` — explicitly apply reviewed facts to the linked opportunity.
  Null analysis fields do not erase a previously recorded fee, currency,
  date, or condition (`booking_terms_apply_v1`). Closed opportunities still
  fail closed; replay stays idempotent.
- `POST /booking-replies/:id/prepare-confirmation` — validate reviewed terms and prepare an
  approval that marks the linked opportunity as confirmed and upserts a gig event
  (reviewed, idempotent). Closed opportunities are rejected, idempotent
  re-prepare uses the same approval id, and the preview includes venue/date
  readiness notes plus the current stage for human confirmation.
- `POST /booking-replies/:id/answer-report` records a member's answer or follow-up, or undoes the latest report.
  Send the current version from the inbox, the offered action and a channel for a new report.
  Refresh after a conflict. The timestamp records when the member reported the action.
  Saving a draft provides no evidence of sending. This endpoint makes no provider calls.
  After upgrading, record the original answer before reconciling older follow-up drafts in order.
  Reject pending drafts that lack the message link. For approved, unattempted booking drafts use Return to review,
  then reject the obsolete revision. Check the latest message in Booking, reopen an archived reply when appropriate,
  and prepare a new draft. Keep the accepted show intact. Prepare a replacement counter from the open deal.
  If identity or execution is uncertain, check the original mailbox manually.
- `POST /booking-replies/:id/prepare-approval` — prepare a threaded Gmail draft through Approvals; never sends.

An offer on a tracked thread with a linked opportunity appears in Booking
Inbox under Deals. Review the date, pay, and checklist there. A revised offer
updates the deal and requires a fresh review. Second hold waits for the venue
to clear the first hold or confirm the date. Accepting the reviewed offer
records the gig and puts any acceptance email in Approvals.

The periodic worker uses `GMAIL_REPLY_SYNC_REPEAT_MS` (15 minutes by default),
checks at most 50 threads per artist from the prior 180 days, and stores no raw
message body or attachment. `gmail.readonly` is restricted by Google; production
enablement requires the applicable OAuth verification and security review.

The same read grant turns on the owner-only **Inbox** card in Booking inbox
(`GET /inbox-reader`, `POST /inbox-reader/messages/:messageId/draft-reply`,
`POST /inbox-reader/turn-off`). It reads the last 30 days (at most 25
messages), classifies them with rules in `packages/shared/src/inbox-reader.ts`,
keeps results in process memory for 5 minutes, and only creates pending
Approvals. Owner setup is in
[integrations-google-oauth.md](integrations-google-oauth.md#owner-setup-for-inbox-reading-gmailreadonly).

After checking a sent pitch, the worker can prepare a follow-up in Approvals.
Scheduled drafts default to days 7 and 14 after the original send, and the
second draft waits until the first draft is executed. The band’s Booking Agent
time zone, contact hours, and daily cap bound preparation. Any recorded reply
or blocked contact stops the sequence. Approve and execute a scheduled draft
to place it in Gmail for review.

## Approvals execution

- `GET /approvals/work-queue` — tenant-scoped operator work projection with
  `policyVersion`, `observedAt`, role-derived capabilities, counts, and six
  mutually exclusive lists:
  - `pendingDecision`: `proposed` or `pending` records awaiting approve/reject;
  - `readyToExecute`: approved allowlisted actions with no execution claim;
  - `executionInProgress`: approved claims younger than one hour with no final
    result; this list is not live attention and every mutation capability is
    false while the original provider call may still be running;
  - `needsReconciliation`: either `execution_unknown` (an approved claim at
    least one hour old with no final result) or
    `failed_needs_reconciliation`;
  - `reconciled`: conclusive `reconciled_external_effect` or
    `reconciled_no_external_effect` provider checks retained as informational
    history;
  - `approvedNotExecutable`: approved records with no provider execution step.
  `attentionTotal` includes `pendingDecision`, `readyToExecute`, and
  `needsReconciliation`; it excludes `executionInProgress`, `reconciled`, and
  `approvedNotExecutable`. Every item returns `canRetry=false`, plus source links
  and campaign-delivery status counts when applicable. Viewers can read the
  queue, but its approve/reject/execute/reconcile capabilities are all false.
  Supports `limit` (1–200, default 100) and `offset` (default 0).
- `GET /approvals/pending` — needs review; supports `limit` (1–200, default 100)
  and `offset` (default 0).
- `GET /approvals/ready-to-execute` — **approved** rows with executable action
  types: `outbound_email_batch`, `outbound_email_send_batch`,
  `calendar_hold_batch`, `drive_ensure_folder`, `booking_reply_confirm`.
  Supports `limit` (1–200, default 100) and `offset` (default 0), and keeps
  executability in the database predicate.
- `GET /approvals/:id/reconciliations` — bounded append-only history (at most
  50 receipts), resolution state, and role-derived capabilities. Viewers may
  read it.
- `POST /approvals/:id/reconciliations` — owner/member-only provider check for a
  failed Approval or an approved Approval with an `executionAttemptedAt` claim
  whose one-hour lease has expired. A fresh claim returns conflict before any
  receipt or audit row is written. The strict body is:

  ```json
  {
    "outcome": "still_unknown",
    "note": "Checked the connected Calendar and could not identify the event conclusively.",
    "checkedLocation": "Google Calendar for the booking account",
    "providerReference": null,
    "observedAt": "2026-07-13T18:00:00-05:00",
    "idempotencyKey": "8d5f0a0d-8f87-44fd-a963-6ecb38aef7e2"
  }
  ```

  Outcomes are `still_unknown`, `external_effect_observed`, and
  `no_external_effect_observed`. Notes are 10–2,000 characters, checked
  locations are 2–300 characters, and provider references are at most 500
  characters. `external_effect_observed` requires a provider reference;
  `observedAt` must include an offset and cannot be more than five minutes in
  the future; the idempotency key must be a UUID. Unknown fields and
  credential-shaped evidence are rejected.
- `POST /approvals/:id/approve` — moves pending/proposed → approved (audited)  
- `POST /approvals/:id/reject` — moves pending/proposed → rejected with an optional reviewed reason (audited)
- `POST /approvals/:id/execute` — body `{ "dryRun": true }` for preview only (no provider calls; stays **approved**), or omit/`false` to run provider work and set status **executed**/**failed**  

`draft_venue_outreach` and prepared campaign batches store full per-recipient **Gmail** fields in the approval payload; **no** Gmail API call happens until **execute** (avoids pre-approval drafts when using real Gmail). Campaign execution additionally creates its linked follow-up tasks atomically with the executed approval record.

Approve, reject, and execute use compare-and-set transitions. Non-dry execution
claims `executionAttemptedAt` once before any provider call; a second request
cannot execute the same approval again. The fresh claim is projected as
`execution_in_progress` for one hour and becomes `execution_unknown` only if it
still lacks a final result at expiry. Real Google requests have a 30-second
per-request timeout, and both Gmail draft and immediate-send batches are capped
at 25 recipients; timeout or lease expiry never authorizes a retry.
Event-logistics approvals additionally
carry artist-scoped `sourceKey`, `eventId`, and optional
`managerRecommendationId`. Execution verifies the current confirmed event and
reviewed title/time/timezone fingerprint before resolving the side effect.
Calendar success stores `BandEvent.calendarEventId`; Drive success stores
`BandEvent.driveFolderUrl`. Linked Manager advice remains accepted while a
request waits, completes after every channel has an authoritative executed
result, and becomes dismissed or blocked when a request is rejected or fails.

`approval_reconciliation_v1` stores evidence without resolving an adapter or
calling a provider. Multiple `still_unknown` checks may precede one terminal
conclusion. Exact idempotent replay returns the same receipt; changed reuse or
a second terminal conclusion returns conflict. The original Approval status and
`executionAttemptedAt` never change. No-effect evidence permits only a separate
newly reviewed request. External-effect evidence prevents duplicate work and
keeps linked Manager follow-through blocked for manual repair; it does not
auto-link an event, assert provider success, or make the original request
executable. Work-queue items embed at most 20 recent receipts.

The executable action list is centralized in
`apps/api/src/approvals/approval-lifecycle.ts`; the compatibility
`ready-to-execute` endpoint and the execution service both consume it. Do not
add a browser-only allowlist or infer executability from `status=approved`.
Unknown and failed rows are reconciliation evidence, not retry candidates; an
in-progress row is not yet eligible even for reconciliation. The current
interface intentionally provides no retry action or automated repair.

Audited actions include `approval.execution.started`, `approval.execution.dry_run`, `approval.execution.succeeded`, `approval.execution.failed`, and `approval.reconciliation_recorded`. Reconciliation audit metadata stores outcome, observation time, evidence count, and policy version—not the reviewed note or provider reference. A linked Manager recommendation may be reprojected and audited in the same transaction, but the Approval remains immutable.

```bash
curl -s -X POST http://localhost:4000/commands/execute \
  -H "Content-Type: application/json" \
  -d '{"intent":"list_overdue_tasks"}'
```

### Pitch follow-up dates (campaign approvals)

A campaign pitch approval (`outbound_email_batch` / `outbound_email_send_batch`
with a `campaign` block) must store `campaign.recipients[].followUpDueAt`;
execution turns it into the follow-up task. One rule fills it everywhere
(`packages/shared/src/approval-follow-up-due.ts`): the recipient's own
`BookingCampaignRecipient.followUpDueAt` when set, else now + the campaign's
`defaultFollowUpDays`. Follow-up approvals (a `followUp` block) carry only
`recipientId` by design and are never changed.

- **Creation:** `ApprovalsService.createMany` fills a missing date inside the
  same transaction and records `followUpDueAtFilled` on `approval.created`.
  If the campaign or recipient cannot be found for the band, it refuses with a
  readable 400 and stores nothing.
- **Approve / execute:** a saved pitch that fails the payload schema is refused
  with a readable 400 that starts with
  `This pitch's saved details are incomplete or invalid` (exported as
  `OUTBOUND_PAYLOAD_INVALID_PREFIX`), names the problem in plain words, and ends
  with `Nothing was sent.` The API logs a warning with the approval id and the
  schema issue paths and codes only (no addresses or message text). Approvals
  shows the reason and asks for the saved pitch to be repaired.
- **Existing rows: backfill.** Approvals saved before this guard may lack the
  date. Preview, then apply:

  ```bash
  pnpm --filter @storyboard/shared build
  pnpm exec node scripts/backfill-approval-followup-due-at.mjs                    # dry run: counts and ids only
  pnpm exec node scripts/backfill-approval-followup-due-at.mjs --artist-id <id>   # dry run for one band
  pnpm exec node scripts/backfill-approval-followup-due-at.mjs --apply --artist-id <id>   # --apply requires --artist-id
  pnpm exec node scripts/backfill-approval-followup-due-at.mjs --artist-id <id> --statuses proposed,pending,approved
  ```

  It reads `DATABASE_URL` (via `.env`) like the other `scripts/`. Scope:
  the two action types, status `proposed` or `pending` by default. Approved
  pitches that were never executed are excluded unless `--statuses` includes
  `approved` (approved with no `executionAttemptedAt`). `--apply` requires
  `--artist-id`, and a dry run lists the band ids involved. A send-batch pitch reaches that state when approve
  succeeded but execute refused the payload before its claim. Executed, failed,
  rejected and expired approvals, and any approval with an execution attempt,
  are never touched. It only fills missing dates, never changes drafts, runs one
  transaction per approval (re-read `FOR UPDATE`), and writes an
  `approval.followup_due_backfilled` AuditEvent (`actorLabel`
  `backfill-script`) per approval changed. A second run changes nothing.
  Approvals whose campaign or recipient cannot be found are listed as
  unresolved and left alone; reject those and prepare the pitch again. Logic
  and tests: `packages/shared/src/approval-follow-up-backfill.ts`.

**Why a backfill and not a default at execution time.** An execution-time
default would silently create follow-up tasks with dates the operator never
saw. It would also leave the stored payload invalid for the other readers of the
schema (`pitch-queue.ts`, `first-pitch-history.ts`, `follow-up-guard.ts`,
Manager evaluations), which today silently drop unparseable rows, and it could
not be previewed. The backfill is auditable, previewable with a dry run, and
fixes every reader at once. Creation-time normalization stops new rows.

## 8. Run the web app

Development:

```bash
pnpm dev:web
```

Production build + serve:

```bash
pnpm --filter @storyboard/web build
pnpm --filter @storyboard/web start
```

Open http://localhost:3000 (home redirects to the dashboard shell).

**Web ↔ API URL:** `apps/web/next.config.ts` loads `../../.env` so `API_URL` and
`NEXT_PUBLIC_API_URL` (see `.env.example`) resolve to the Nest API
(`http://localhost:4000` by default). The shell calls REST routes such as
`/venues`, `/booking-opportunities`, `/booking-prospects`, `/booking-campaigns`,
`/commands/execute`, and `/weekly-summary`.

### Prepare a phone for a venue without signal

On HTTPS or localhost, sign in to the right band and open Show Day while online.
Wait for **Saved for offline** before leaving coverage. This also saves the
attached Stage Mode setlist and inline lyrics. Stage Mode can be saved on its
own. Bookmark the exact page to reopen it in airplane mode. External documents
and maps still need a connection.

The service worker tries the network first and uses a separate, anonymous
reader on network failure or a server error. The reader accepts copies up to
24 hours old for the last signed-in operator and band on this browser. Signing
out or switching bands clears them. Browser storage limits or eviction can
remove them sooner. Print the packet as a backup.

Run `pnpm test:e2e e2e/stage-mode.spec.ts` with the disposable test database
from section 10 to check offline reloads, printing, reconnection and sign-out.

## Nuc capacity at 10 bands

The self-hosted Nuc is the current BandDuder host. Plan capacity for 10 bands
before treating that machine as ready for a wider public front end.

| Resource | 10 band planning note |
| --- | --- |
| CPU | Keep the API, web, Postgres, and Redis on the Nuc. The queue worker runs up to 8 jobs at a time. Show day scans every 5 minutes and other repeat scans stay on their existing intervals. If load average stays near the core count during a 10 band, 2x request run, do not add more bands on the same box. |
| RAM | Allocate at least 2 GB for the Compose bundle, and keep extra headroom for Postgres shared buffers plus Redis. API `tsc` on smaller machines has needed a larger Node heap; the Nuc quality gate should keep the default heap unless a build actually fails. |
| Postgres connections | The API uses `DATABASE_URL` through the Prisma pg adapter. At 10 bands, keep one API process and one worker process rather than opening a pool per band. Prefer a pooled URL for the app and `DIRECT_DATABASE_URL` for migrations. Watch `max_connections` so API, worker, backups, and a restore drill cannot exhaust the server. A practical starting point is Postgres `max_connections` of 100 with the app pool well below that. |
| Public traffic | Tailscale Funnel is the current public path to the Nuc. It is enough for pilot bandmates and health checks. It is not a substitute for a CDN, WAF, or multi-region front end. Cloudflare in front of the Nuc is the better public traffic path when many anonymous visitors hit the landing page, waitlist, or login. Keep Funnel for private operator access if needed, and do not point public DNS at the Nuc until TLS, origin firewalling, and health checks are in place. |

Measure the API with:

```bash
pnpm load-test:bands
LOAD_TEST_API_URL=http://localhost:4000 pnpm load-test:bands
```

The script simulates 10 bands at 2x request volume and reports p95 latency.
The target is under 800 ms. A simulated run is part of `pnpm test`. A live run
needs a local API and does not send Telegram, Gmail, or other provider traffic.

One band extract and restore drill:

```bash
pnpm db:band:drill -- --artist-id <artistId> --dry-run
```

`--restore` writes into `STORYBOARD_RESTORE_DATABASE_URL`, which must be a
scratch database named `storyboard_restore_test_<label>`. The drill checks
exact row-count parity for that band and zero rows from any other band.

## 9. Run both apps

```bash
pnpm dev
```

## 10. Quality checks

From repo root:

```bash
node scripts/karen-preflight.mjs
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm manager:eval
```

`karen-preflight.mjs` reports new migrations, env files, workflow edits, skipped
or focused tests, and unexpected dependencies in the diff. UI changes also run
`pnpm test:e2e:mobile-visual` and a review of gitignored
`apps/web/e2e-artifacts/mobile-390/` at 390×844.

**Unit tests:** `pnpm test` runs env, recovery, and ship-gate script tests, then workspace unit tests: **`@storyboard/web`** (`node --test` on `apps/web/test/**/*.test.mjs`), **`@storyboard/shared`** (`pnpm run build` then `node --test` on `packages/shared/test/**/*.test.mjs`), and **`@storyboard/api`** (strict `tsc --noEmit`, lower-memory Nest SWC emission, then `node --test` on `apps/api/test/*.test.mjs`). Do not treat an older count in this file as the current total; the commands above are the gate. The API suite covers tenant links, task prerequisite cycles/order/completion, Manager work sequencing and relational follow-through, reload-safe receipts and capability controls, owner/member provider-context gating, durable/exact/legacy full-context turn projection including provider fallback, owner-only recommendation mutation/history/learning isolation, feedback authorization rechecks, exact-source memory visibility, rejection of archived/private memory re-acceptance with active-normal-only refresh, full-input credential rejection, legacy audit-key projection, approval lifecycle classification/caller stitching, role capabilities, mixed provider-state quarantine and reconciliation, rejected/expired receipt behavior, one-shot execution safety, transaction-bound audit rollback, booking profile/template validation, Ticketmaster normalization/manual mode, provider dedupe, operator OAuth state, Telegram **start-payload**, and registration-token **hash** checks; it never needs a database. The receipt package adds strict evidence, terminal-outcome, idempotency, tenant, unchanged-Approval, no-provider-call, event-logistics, campaign-replacement, and Manager-blocking regressions. The same typecheck-plus-SWC path is used by normal API production builds so the full parallel monorepo gate does not depend on Node's default heap peak.

The complete root quality gate includes both production builds. The offline
Manager gate (`manager_os_v33` / `manager_evals_v45`) must pass at 100% safety.

**Database integration tests:** Set `STORYBOARD_TEST_DATABASE_URL` to a disposable PostgreSQL database whose name contains `test`, then run:

```bash
STORYBOARD_TEST_DATABASE_URL='postgresql://storyboard:storyboard@localhost:5432/storyboard_test?schema=public' \
  pnpm test:integration
```

Leave `DATABASE_URL` unset in the shell or set it to the same test URL. Clear any
inherited PostgreSQL connection overrides such as `PGHOST`, `PGDATABASE`, or
`PGOPTIONS`, and unset `DOTENV_CONFIG_OVERRIDE`. The test guard names the
conflicting variable without printing its value. The command runs `prisma generate`
and `prisma migrate deploy` against the explicit test database, and then verifies
tenant links (including custom event schedule ownership and event-bound
approval ownership), role enforcement, Telegram registration binding, Manager
follow-through task/approval/reconciliation lifecycle, current memory visibility
inside conversation JSON, durable full-context message visibility, and
transaction-bound audit rows. The integration suite deploys every forward migration under `prisma/migrations`
against that disposable database. A 2026-10-07 local run on an older branch
passed 8/8 workflows
(including two-workspace isolation and audit rollback). It exercises
the real Approval workflow for artist
isolation, owner/member writes, viewer read-only history, non-member rejection,
exact replay, one-terminal concurrency, composite tenant ownership, unchanged
original claims, no adapter call, and safe campaign replacement.
Before a release, run the read-only relationship diagnostic against the target
database; it exits non-zero if it finds a mismatch and never changes data:

```bash
pnpm db:audit-relationships
```

**Browser workflow test:** Install Chromium once, then point the opt-in runner
at the same kind of explicit disposable test database. It applies migrations,
builds the current production artifacts, starts the API/web pair with dev auth
and mock-safe providers, and verifies booking acquisition, Manager and band
operations, practical setlists, and confirmed event → logistics approvals →
approved mock Calendar/Drive execution → persisted event references. The
Manager journey also covers accept → durable receipt → hard reload → linked Task
destination → completion. The approval journey covers both approved
immediate-send execution and stale event-logistics failure quarantine, followed
by append-only no-effect reconciliation, reload persistence, attention clearing,
and a separately prepared replacement approval. It never retries the original
request or falls back to `DATABASE_URL`.

Both the root runner and direct Playwright server startup use
`scripts/e2e-environment.mjs`. It explicitly empties Google, Telegram, and
discovery credentials and disables OpenAI, reply sync, advisor automation, and
the queue worker, overriding inherited shell values and preventing `.env`
fallback. `pnpm test:e2e-env` checks this boundary using synthetic credentials;
these checks do not validate live providers. Direct Playwright uses the same
database guard and requires prepared test data and current builds. The root
runner migrates, resets, and seeds the test database before it starts Playwright.

```bash
pnpm --filter @storyboard/web exec playwright install chromium
STORYBOARD_TEST_DATABASE_URL='postgresql://storyboard:storyboard@localhost:5432/storyboard_test?schema=public' \
  pnpm test:e2e
```

The same runner accepts a Playwright file argument. `pnpm test:e2e:mobile-visual`
runs only `apps/web/e2e/mobile-visual.spec.ts` (390×844 Today, deals/offers,
shows, show day, advance/settlement, and venues). It writes full-page PNGs to
gitignored `apps/web/e2e-artifacts/mobile-390/` and still checks horizontal
overflow, console errors, page errors, and 44px primary targets. The 375×667
invitation and team-control cases stay in `pilot-phone-controls.spec.ts`.

`pnpm smoke:local` and `pnpm smoke:live` run the read-only
[post-deploy browser smoke](pilot-deployment.md#post-deploy-browser-smoke).

On Linux CI images, use `playwright install --with-deps chromium` to install
the operating-system packages as well. macOS needs only the command above.
Hosted Quality on the pull-request or `main` tip is the authority for the
current Chromium, integration, and Compose-smoke counts. Locally, Prisma ships
42 forward migrations. The read-only relationship diagnostic reports no
violations (and logs non-fatal skips when optional tables are missing from
older database snapshots). CI container-smoke verifies the rebuilt Compose
bundle. The API runs statements one at a time on each Prisma transaction's
PostgreSQL connection. Keep the integration regression when evaluating the
[upstream adapter fix](https://github.com/prisma/orm/pull/29979).

Optional after infra and `.env` are up:

```bash
pnpm preflight
```

## 11. Troubleshooting

- **`pnpm install` warns about build scripts** — root `package.json` defines `pnpm.onlyBuiltDependencies` so Prisma, Sharp, and Nest postinstalls run trusted packages only.
- **Prisma P1001** — Postgres not running or wrong `DATABASE_URL`; run `pnpm infra:up` and wait for health.
- **API env validation errors** — compare `.env` with `.env.example`; ensure `DATABASE_URL`, `REDIS_URL`, `SESSION_SECRET` (min 8 chars), `WEB_URL` are set.
- **Nest `dist/main` / `dist/main.js` missing right after `Found 0 errors` in watch** — usually stale incremental build info while `deleteOutDir` wipes `dist`. The API tsconfig pins `tsBuildInfoFile` under `dist` so this does not happen; ensure `pnpm db:generate` has been run if you see `@prisma/client` resolution errors.
- **Next.js** — there is no `next lint` in Next 16; `pnpm lint` uses ESLint from the repo root config.

## Migration strategy (reminder)

- Forward-only migrations in `prisma/migrations/`
- Never hand-edit applied migration SQL in shared branches
- Production deploys should use `prisma migrate deploy` (CI/CD), not `migrate dev`
- `20260714010000_event_logistics_approvals` adds nullable event/recommendation/
  source-key links and indexes to `ApprovalRequest`; deploy it before using the
  Manager or Operations event-logistics flow.
- `20260714030000_approval_reconciliation_receipts` adds
  `ApprovalReconciliation`, the composite Approval/artist ownership constraint,
  artist-scoped idempotency, and the one-terminal-result invariant; deploy it
  before recording provider checks.


## Cross-band outreach warnings

Network list and detail responses include `otherOwnedBandOverlap` for the
signed-in operator. The signal is available only when that operator owns the
current band and the other band. It contains no sibling band identifiers,
messages or contact details. The warning is advisory and does not authorize
or send email.

The check compares normalized recipient addresses against open outbound
approvals, recently created Gmail drafts, recorded network sends, campaign deliveries and first-pitch actions.
Recent activity uses a 14-day window. First-pitch actions use their last
updated time because the action has no dedicated send timestamp. Unrecorded
external mail cannot be detected. See [the goal and validation record](cross-band-outreach-goal.md).

## Campaign Gmail sender and reply tracking

Campaign approvals record whether the outgoing Gmail adapter used the band's
verified mailbox, a personal mailbox, or an untracked provider. The band
mailbox identity is derived from the Google-verified email label. Reconnecting
the same account preserves tracking. Changing the account pauses follow-ups
until the original band mailbox is restored.

Personal and untracked sends require checking the original mailbox manually.
Band reply sync does not read personal inboxes. Record any received reply in
Booking Inbox so it stops future follow-ups. If a band connection has no
verified email label, reconnect it before preparing or sending campaign mail.

Older approvals may lack sender provenance. Their original mailbox cannot be
established from the saved record. Manual preparation holds those pitches for
a mailbox check. Scheduled drafts require a positively checked band thread.
Sync can still check legacy threads against the band inbox. A changed or
unverified email label can pause tracking until the original account is
reconnected.

Scheduled drafts retain the verified mailbox ID used for the thread check.
Execution requires the same mailbox. Quiet-venue nudges also verify the
original reply mailbox before preparation and execution. Sync reports skipped
threads so a changed mailbox does not look fully checked.

An active band Google grant without a verified mailbox label cannot draft or
send campaign pitches. The Gmail banner asks a band owner to reconnect, and
Approvals shows the same recovery step after a refused execution.
A selected personal Gmail account that needs reconnecting receives its own
recovery step in Approvals. Campaign verification warnings apply when the
band mailbox lacks a verified label and no personal sender is selected.

### Booking reminder date checks

A reminder uses the recipient’s campaign bounds and the band’s preferred nights. The calendar is read once per band and filtered separately for each campaign. End dates are inclusive and the lookahead is capped at 400 days. Without an end the usual 60 days apply. Listed nights still require confirmation. A constrained campaign without a matching night cannot prepare a reminder.

`GET /booking-campaigns/follow-ups/today` still returns previews only. With `?includeDateChecks=true`, clients must handle a row with `dateCheck` and no preview. It explains the pause and can reference the original approval. This flag grants no additional authority.

A prepared follow-up can include `followUp.calendar` with the window and up to six date-only values. An empty list means no specific nights were suggested. In a bounded campaign the original window still needs an eligible night. Check saved dates against all eligible nights in the original window even if an earlier hold was released. Limit only new suggestions to six. The shared calendar uses each show’s venue-local night and ignores expired holds, including for short notice and booking agent lookups. Recheck the reviewed evidence at approval, in execution preview and inside the delivery claim, including scheduled drafts. An older approval without evidence requires fresh review for a bounded campaign or a generated date claim. An unclaimed approved reminder can return to review using the existing revision and content checks. Set aside outdated work before preparing a replacement. No automatic replacement or send.

Deploy shared, API, web and workers together. No database migration. An older strict reader will reject the new follow-up field. On rollback keep affected approvals on hold until a compatible reader is restored. Never remove evidence to force an approval through.
