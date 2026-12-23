# BandDuder

[![Quality](https://github.com/rupret007/StoryBoard/actions/workflows/quality.yml/badge.svg)](https://github.com/rupret007/StoryBoard/actions/workflows/quality.yml)

**Every band needs a Duder.** BandDuder is your all-in-one AI band management
platform. One workspace per band: what needs you today, who you are booking,
what a venue offered, the night of the show, and the set on stage.

**Public repo and infrastructure identifiers remain StoryBoard** pending a
phased cutover. Clone and deploy still use
[github.com/rupret007/StoryBoard](https://github.com/rupret007/StoryBoard),
`@storyboard/*` packages, `STORYBOARD_*` env vars, and related service names.
See [`docs/DOMAIN_MIGRATION_PLAN.md`](docs/DOMAIN_MIGRATION_PLAN.md).

It is built so any band can run the day from a phone, starting with the pilot
bands and ready for the next one. Each band is its own workspace. Switching
bands switches shows, money, drafts, and the calendar feed with it.

**Drafts only.** Pitches, counters, advance mail, settlement notes, and social
posts stay drafts until a person approves them. BandDuder does not auto-send
or auto-post.

## Meet Duder

Duder is the AI band manager inside BandDuder. Ask Duder from Manager or from
the Ask Duder control. Duder recommends, drafts, and waits. A person still
approves anything that leaves the building. Duder stays inside the open band
and the signed-in role. See [`docs/DUDER_PERSONALITY.md`](docs/DUDER_PERSONALITY.md).

Try a production-built local demo with
[the container bundle](#docker-quickstart). For source development, use
[Run locally](#run-locally) and the
[`developer-runbook`](docs/developer-runbook.md). The
[`documentation index`](docs/README.md) maps everything else. Day-to-day use
is the [band-manager quickstart](docs/band-manager-quickstart.md).

> Run every command from the cloned `StoryBoard` directory (this README and
> `package.json`). `ERR_PNPM_NO_PKG_MANIFEST` means the terminal is in the
> wrong directory.

## What you use

- **Today.** The ranked list for the open band: replies, holds, overdue work,
  and the next show. Mark an item done, snooze it, or hide it. Undo lasts 5
  seconds, including after a reload in the same tab.
- **Venue pipeline.** Saved rooms and where each booking stands (pitched, hold,
  booked, re-pitch). Opening a card does not contact the venue.
- **Offer check and holds.** A venue offer is checked against the band's own
  numbers. Counter options (safe, target, stretch) never go below the band's
  approved floor and show take-home per member. A counter or a question is a
  draft. Holds are tentative until you book or release them. Nothing is sent.
- **Show day.** Run of show, advance, and settlement for the next gig on this
  band. A show id from another band does not open.
- **Stage Mode.** Full-screen running order with a screen wake lock, inline
  lyrics, and an editable show packet you can print on one page. Copy and print
  stay on the device.
- **Private calendar.** Each member gets their own `.ics` link for the open
  band. The token is the secret. Rehearsals do not publish a free-text home
  address.
- **Phone chrome.** Bottom sheets for reviews, 5-second undo toasts, and a
  `Cmd+K` / `Ctrl+K` jump palette (pages, venues, shows, bands). Primary
  controls are at least 44px. Stage Mode hides the rest of the shell.
- **Multi-band.** Create the first band at onboarding, invite bandmates from
  **Team** (share the link; no email is sent for you), and start another empty
  band from Team. The header names the open band.
- **Manager, booking, and approvals.** Evidence-grounded briefs, the booking
  pipeline, pitch campaigns, and an approval step before Gmail, Calendar,
  Drive, or social work. Adapters are mock until configured.
  The **Market pitch** card on Manager answers who can be pitched in this
  market today, who needs a follow-up, and what is blocking the rest, from
  recorded rooms and with no model call. Ask Duder answers the same
  question the same way. It also answers a social status question from this
  band's posts, approvals, receipts, and promotion-kit tasks, with no model
  call and no post. It only reads; open the linked record to act.
- **Network.** Bands, promoters, venue people, and scene folks worth knowing.
  BandDuder ranks who to talk to and drafts a hello or a nudge for Approvals. Owners of multiple bands see a generic overlap warning when a recipient matches open or recent outreach in another band they own.
  Nothing is sent until a person approves and sends it. The Gmail banner shows
  the selected sender or asks you to connect or reconnect before sending.
  Band Gmail needs compose permission to send. Inbox reading is a separate
  permission and can be connected independently.

Demo songs and the fictional demo workspace are opt-in
([`docs/demo-workspace.md`](docs/demo-workspace.md)). They are not a live
catalog and they are not a stand-in for your band. Catalog import from a local
JSON export is a separate, explicit step
([`docs/catalog-import.md`](docs/catalog-import.md)).

## Locked stack

- `pnpm` workspace monorepo (Node `22.22.x`, pnpm `10.32.0`)
- `apps/web`: Next.js `16.4.6`, React `19`, TypeScript, Tailwind CSS `4.2.2`
- `apps/api`: NestJS `11.2.7`, TypeScript, Fastify
- `packages/shared`: shared types, contracts, and Zod schemas (CommonJS `dist` for the API)
- `packages/ui`: reusable React UI primitives
- PostgreSQL `16`, Redis `7`, Prisma ORM `7.6.0`, BullMQ `5.73.0`, Zod `4.3.6`
- Docker Compose for local infrastructure
- OpenAI SDK for orchestration (optional locally via `OPENAI_ENABLED`)

## Run locally

Prerequisites: **Node 22.22.x**, **pnpm 10.x** (via Corepack), **Docker** with Compose v2, **PostgreSQL 16**, **Redis 7**. Compose starts the database and Redis; you do not install them on the host.

```bash
cd /path/to/StoryBoard
corepack enable && corepack prepare pnpm@10.32.0 --activate
cp .env.example .env
pnpm install   # runs prepare, then builds @storyboard/shared into dist/
pnpm infra:up  # Postgres 16 + Redis 7
pnpm db:generate
pnpm db:migrate
# local-only Dev login: set AUTH_DEV_BYPASS=true in .env, then seed its owner
pnpm db:seed
pnpm demo:seed    # optional fictional Demo Band workspace
pnpm dev
```

Optional fictional data, separate from a real band:

```bash
pnpm demo:seed    # create the demo workspace
pnpm demo:reset   # remove it
```

Choose one sign-in path before starting: configure the Google operator OAuth
variables for real sign-in, or set `AUTH_DEV_BYPASS=true` in `.env` and run
`pnpm db:seed` for the local-only **Dev login**. Do not enable dev bypass on an
internet-facing deployment.

- Web: http://localhost:3000. Use Google or Dev login. New operators without a
  band go through **onboarding** (name the band, or paste an invite). Owners
  invite bandmates and start another band from **Team**. Then: Today, Show day,
  Venues, Booking, Approvals, and the rest of the shell. The sign-in screen
  shows the BandDuder mark. After sign-in, Ask Duder is available to owners
  and members.
- API: http://localhost:4000/health

The web app loads the repo-root `.env` via `apps/web/next.config.ts` so
`API_URL` / `NEXT_PUBLIC_API_URL` stay in sync. API requests use
`credentials: "include"`; optional **`COOKIE_DOMAIN=localhost`** helps the
session cookie work across Next (3000) and the API (4000) locally.

Stop infra: `pnpm infra:down`

## Docker quickstart

For a production-built, self-contained local demo (web, API, Postgres 16,
Redis 7, migrations, and a seeded owner), install Git and Docker Compose v2.
No host Node or `pnpm install` is required:

```bash
git clone https://github.com/rupret007/StoryBoard.git
cd StoryBoard
docker compose -f docker-compose.app.yml up --build
```

Open `http://localhost:3000`, then use **Dev login**. The bundle persists data
in Docker volumes. Keep that terminal open for logs, or use
`docker compose -f docker-compose.app.yml up --build -d --wait`.
Stop with `docker compose -f docker-compose.app.yml down`. Wrappers:
`pnpm container:up` / `pnpm container:down`. To override local passwords, the
session secret, ports, or URLs, copy `.env.compose.example` to gitignored
`.env.compose` and pass `--env-file .env.compose`.

`NEXT_PUBLIC_API_URL` is embedded at web-image build time, so rebuild after
changing it. A public deployment must disable dev bypass and configure Google
OAuth, real secrets, a non-default database password, and public
`WEB_URL`/API URLs. The production Compose override removes host-published
Postgres and Redis ports.

## Privacy-first observability

Error reporting and product analytics are **off until you set a key**. With
no key, the browser does not load Sentry or PostHog, and the API does not
build a Sentry client. Local dev and CI send nothing. Do not commit real keys.
The commented names live only in `.env.example`.

| Variable | Effect |
| --- | --- |
| `SENTRY_DSN` | API: 5xx responses and failed background jobs |
| `SENTRY_RELEASE` | API: optional non-secret release (git SHA or `package@version`). Blank is ignored. URLs, `user:pass@` credentials, `/` paths, `..`, and hidden characters are rejected at startup |
| `NEXT_PUBLIC_SENTRY_DSN` | Web: browser errors and server-render errors |
| `NEXT_PUBLIC_SENTRY_RELEASE` | Web: optional release baked at build time. The same unsafe shapes as `SENTRY_RELEASE` are omitted instead of tagging the event |
| `NEXT_PUBLIC_POSTHOG_KEY` | Web: typed product events from a fixed catalog, tied to the internal user id. Properties are ids, closed enums and booleans only. No page views; venue names, dates, money, notes, and contacts are dropped |
| `POSTHOG_KEY` | API: the same catalog for server-side actions (sign-in, band, pitch approval, holds, bookings, settlements, invoice drafts). See the [developer runbook](docs/developer-runbook.md#analytics-posthog) |

`NEXT_PUBLIC_*` values are baked in at `next build` and at the `Dockerfile.web`
image build. That image accepts optional build args of the same names; leave
them empty to keep reporting off. Reports drop user, IP, cookies, headers, and
request bodies. Tokens, emails, and phone numbers are
scrubbed. PostHog is memory-only (no cookies), honours Do Not Track, and has
page views, autocapture, session replay, and heatmaps off. Also turn on
"Discard client IP data" in the PostHog project.

## Workspace commands

| Command | Purpose |
| ------- | ------- |
| `pnpm dev` | Run web + API in parallel |
| `pnpm dev:web` / `dev:api` | Run Next or Nest only |
| `pnpm build` | Production build of packages and apps |
| `pnpm typecheck` | TypeScript check |
| `pnpm lint` | ESLint (API + web) |
| `pnpm test` | Env, recovery, and ship-gate script tests, plus web, shared, and compiled API unit tests (no database) |
| `pnpm test:integration` | Migrates and tests a dedicated DB named by `STORYBOARD_TEST_DATABASE_URL` (must contain `test`) |
| `pnpm test:e2e` | Resets that test DB, builds production artifacts, and runs Playwright Chromium journeys in `apps/web/e2e` |
| `pnpm test:e2e:mobile-visual` | Same harness, limited to the 390×844 band-manager visual check. Full-page PNGs go to gitignored `apps/web/e2e-artifacts/mobile-390/` |
| `pnpm manager:eval` | Build the API and run the offline Manager safety/usefulness gate |
| `pnpm smoke:live` | Read-only [post-deploy browser smoke](docs/pilot-deployment.md#post-deploy-browser-smoke) against `SMOKE_BASE_URL` |
| `pnpm infra:up` / `infra:down` | Docker Postgres 16 + Redis 7 |
| `pnpm container:up` / `container:down` | Local container bundle |
| `pnpm db:generate` / `db:migrate` / `db:seed` / `db:studio` | Prisma client, migrations, seed, Studio |
| `pnpm demo:seed` / `demo:reset` | Create or remove the opt-in [fictional demo workspace](docs/demo-workspace.md) |
| `pnpm catalog:import -- --source ./app_api.json` | Preview a local catalog JSON export. Apply with `pnpm catalog:import -- --source ./app_api.json --apply --artist example-band` using your workspace’s artist slug. |
| `pnpm db:audit-relationships` | Read-only check for historical cross-artist record links |
| `pnpm db:backup` / `db:restore:drill` | Private backup and empty-target restore drill |
| `pnpm db:band:drill` | One band extract and restore drill |
| `pnpm load-test:bands` | 10 band load test with API p95 latency |
| `pnpm preflight` | Docker + Postgres + Redis smoke (needs infra + `.env`) |
| `node scripts/karen-preflight.mjs` | Ship check: no new migrations, env files, workflow edits, skipped tests, or unexpected dependencies in the diff |

## Verification

Ship gate, from the repo root, with no live providers:

```bash
node scripts/karen-preflight.mjs
pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm manager:eval
```

UI changes also run `pnpm test:e2e:mobile-visual` and a look at gitignored
`apps/web/e2e-artifacts/mobile-390/` (390px, no horizontal overflow).

The [Quality workflow](https://github.com/rupret007/StoryBoard/actions/workflows/quality.yml)
runs `verify` (typecheck, lint, unit tests, build, Manager eval, Playwright)
and `container-smoke` on pull requests and `main`. Counts move; the workflow
is the record, not a number frozen in this file.

## Status and limits

- **One band at a time.** Reads and writes are pinned to the open workspace.
  A second band starts empty. Pilot notes for two named bands live in
  [`docs/band-pilot.md`](docs/band-pilot.md); they are not the product default.
- **Catalog import.** Preview a local catalog JSON export before applying it.
  The default seed leaves the song library empty.
- **Risky work is approval-gated.** Gmail drafts/sends, Calendar holds, Drive
  folders, and social post batches need a separate Execute step. Unknown
  provider outcomes are never auto-retried.
- **Gmail reply sync** stays off until restricted-scope Google requirements
  are met. YouTube read-only analytics and Spotify remain mock-only; YouTube
  video uploads run through the approval-gated Social adapter when
  `SOCIAL_ADAPTER=real` and a publishing channel is connected. They stay private
  unless an owner chooses unlisted, public now, or a scheduled release for that
  approval. A release can reuse an earlier private upload without uploading again.
- **Telegram** is outbound `sendMessage` plus inbound `/start` registration
  only (no command bot). Owner-only settings and tokens.
- **Observability** ships dark. See [Privacy-first observability](#privacy-first-observability).
- **Migrations** are the directories under `prisma/migrations`. Apply them with
  `pnpm db:migrate` locally and `prisma migrate deploy` in CI and production.

## Core product principles

- One coherent app, not a collection of disconnected assistants
- One source of truth in PostgreSQL
- All external systems behind adapters
- Risky actions require approval before execution
- Important actions must be auditable
- Write actions should support dry run mode where practical
- Natural language commands resolve to structured actions

## Repository map

- `apps/web`: operator-facing web application
- `apps/api`: orchestration API, domain logic, adapters, queue producers
- `packages/shared`: shared schemas, types, and contracts
- `packages/ui`: reusable UI components
- `prisma/`: schema and migrations; `prisma.config.ts` at repo root (Prisma 7)
- `docs`: architecture, domain, integration, env, and runbook docs
- `.cursor/rules`, `.cursor/commands`, `.cursor/plans`: Cursor artifacts
- `scripts/`: preflight, catalog import, evals, backup/restore, e2e runner

## Commands API

`POST /commands/execute` accepts **`text`** (natural language) and/or
**`intent`** (structured). See `docs/developer-runbook.md` for intent names
and examples.

## Read next

- [`docs/README.md`](docs/README.md): documentation index by task
- [`docs/band-manager-quickstart.md`](docs/band-manager-quickstart.md): one page for the day
- [`docs/BRANDING.md`](docs/BRANDING.md): BandDuder identity and visual system
- [`docs/DUDER_PERSONALITY.md`](docs/DUDER_PERSONALITY.md): Duder voice and action states
- [`docs/DOMAIN_MIGRATION_PLAN.md`](docs/DOMAIN_MIGRATION_PLAN.md): kept StoryBoard identifiers and cutover plan
- [`docs/ROADMAP.md`](docs/ROADMAP.md): operational today versus planned work
- [`AGENTS.md`](AGENTS.md): concise rules for coding agents
- [`DESIGN.md`](DESIGN.md): visual system to read before UI changes
- [`docs/codex-handoff.md`](docs/codex-handoff.md): delivery log for coding agents
- [`docs/developer-runbook.md`](docs/developer-runbook.md): setup, validation, release
- [`docs/architecture.md`](docs/architecture.md) and
  [`docs/domain-model.md`](docs/domain-model.md): system and data boundaries
- [`docs/band-pilot.md`](docs/band-pilot.md): pilot preparation for two named bands
- [`.cursor/plans/storyboard-master-plan.md`](.cursor/plans/storyboard-master-plan.md):
  historical roadmap only; do not treat it as current scope
