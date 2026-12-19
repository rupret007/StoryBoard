# Domain and identifier migration plan

This is a planning document. It does not buy domains, change DNS, issue
certificates, send mail, or rename live services.

Customer-facing product name: **BandDuder**.
Future domain reference: **bandduder.com** (documentation reference only).
Repository, package, cookie, queue, and database identifiers remain
**StoryBoard** until a later, explicit cutover.

## Current decision (19 December 2026)

Jeff decided on 19 December 2026 that **no domain purchase and no live DNS
cutover are needed right now**.

- `bandduder.com` is kept only as a future reference in documentation. It is
  not purchased, not configured, and not required for the rebrand.
- Bandmates keep using the free public Tailscale Funnel link on NucBox_K6 for
  access for now. That link stays the current way to reach the app.
- Nothing in this document schedules a purchase, a DNS change, or a hostname
  switch. The later steps below apply only if an owner later decides to move
  to a domain.

Research date: 19 December 2026. Lookups were read-only RDAP queries. Nothing
was purchased or configured.

## Research-only domain notes

These names are recorded for later review. They are **not purchased**. Do not
treat them as allowed origins, cookie domains, OAuth callbacks, or email
domains.

| Domain | Research note on 19 December 2026 | Status |
| --- | --- | --- |
| bandduder.com | Verisign RDAP returned HTTP 404 for this name. A 404 usually means no registration record was returned. Availability is not guaranteed. | Not purchased. Future documentation reference only. |
| bandduder.app | Google Registry RDAP returned 404, `bandduder.app not found`. | Not purchased. Research only. |
| bandduder.ai | Identity Digital RDAP returned 404. | Not purchased. Research only. |
| bandduder.band | Identity Digital RDAP returned 404. | Not purchased. Research only. |
| banduder.com | Verisign RDAP returned HTTP 404. This is a misspelling risk, not a brand domain. | Not purchased. Research only. |
| askduder.com | An earlier lookup returned HTTP 404. A later lookup was rate-limited (HTTP 429), so the later result is inconclusive. | Not purchased. Research only. |

Do not register, park, or point any of these names from this change.

## What stays live until cutover

Keep the current hostnames, callback URLs, and secrets working. Bandmates
reach the app through the free public Tailscale Funnel link on NucBox_K6. A
public BandDuder hostname is a possible later option, not planned work and not
an operational fact. See
[`ROADMAP.md`](ROADMAP.md).

When a hostname is later approved:

1. Register **bandduder.com** only if an owner later decides a domain is
   wanted and approves the spend. As of 19 December 2026, no purchase is
   needed. This plan does not authorize that purchase.
2. Create DNS for the web host and API host. Keep the current hosts serving
   until the new hosts pass health checks.
3. Issue TLS certificates for the new hosts. Do not remove the old certificates
   until traffic has moved.
4. Add 301 redirects from the old public URLs to the matching BandDuder URLs.
   Keep API callback paths unchanged.
5. Add the new origins to Google, Meta, YouTube, TikTok, Stripe, Telegram, and
   Grok Bot callback or webhook allowlists **before** switching `WEB_URL` or
   `API_URL`.
6. Update SPF, DKIM, and DMARC only after a sending domain is chosen. BandDuder
   currently drafts mail in Gmail. It does not send product mail from its own
   domain.
7. Keep cookies on the current names until a dual-read window exists.

## DNS, SSL, and redirects

| Item | Current state | Cutover action |
| --- | --- | --- |
| Public web host | Whatever `WEB_URL` and `STORYBOARD_WEB_HOST` already name | Keep the current host and the Tailscale Funnel link. Add bandduder.com only if it is later purchased and DNS is approved. |
| Public API host | Whatever `API_URL` and `STORYBOARD_API_HOST` already name | Keep callback paths. Change host only after OAuth apps list the new URI. |
| TLS | Current deployment certificates | Issue new certificates for the new hosts. Do not drop the old ones on day one. |
| Redirects | None for bandduder.com | 301 old public pages to the matching new paths. Do not redirect OAuth callbacks to a different path. |
| Local demo | `http://localhost:3000` and `http://localhost:4000` | Unchanged. |

`docker-compose.pilot.yml` still requires `STORYBOARD_WEB_HOST` and
`STORYBOARD_API_HOST`. Those env names stay.

## OAuth and auth callbacks

Keep these exact paths. Only the public host changes later.

| Flow | Path | Why it stays |
| --- | --- | --- |
| Operator Google sign-in | `/auth/operator/google/callback` | Registered redirect URI and `sb_operator_oauth_state` cookie path |
| Operator Google start | `/auth/operator/google/start` | Existing sign-in links |
| Band Google connect | `/auth/google/callback` | `GOOGLE_REDIRECT_URI` |
| Meta | `/auth/meta/callback` | Existing social OAuth app |
| YouTube publish | `/auth/youtube-publish/callback` | `YOUTUBE_PUBLISH_REDIRECT_URI` default |
| TikTok | `/auth/tiktok/callback` | Existing social OAuth app |
| Dev login | `/auth/dev/login` | Local-only sign-in |

Google Cloud consent screens and third-party access pages may still show the
pre-cutover app name until those apps are renamed. That rename is a later
operations step.

## Email, SPF, DKIM, and DMARC

BandDuder does not operate a product mailbox on bandduder.com today.

- Pitches, counters, and reports stay Gmail drafts until a person approves.
- Invitation links are shared by a person. The app does not email them.
- Do not add SPF, DKIM, or DMARC for bandduder.com until the domain is owned
  and a sending provider is chosen.
- If a later sending domain is approved, publish SPF, DKIM, and DMARC before
  any mail leaves that domain.

## Webhooks

Keep these paths. Update only the public host after the receiving service is
reconfigured.

| Receiver | Path |
| --- | --- |
| Telegram | `POST /integrations/telegram/webhook` |
| Stripe | `POST /integrations/stripe/webhook` |
| Grok Bot | `POST /integrations/grokbot/callback` |
| Calendar feed | `GET /calendar-feed/...` private `.ics` links |

Telegram remains outbound `sendMessage` plus inbound `/start` registration
only.

## Kept StoryBoard identifiers

Every identifier below was kept on purpose. Renaming it now would break
sessions, jobs, imports, deploys, or tests.

| Identifier | Where | Why it was kept |
| --- | --- | --- |
| GitHub `rupret007/StoryBoard` | Clone URL, Actions badge, docs links | The public repository has not been renamed. |
| Root package name `storyboard` | `package.json` | Workspace identity and scripts. |
| `@storyboard/web` | `apps/web/package.json` | pnpm workspace filter and Docker build. |
| `@storyboard/api` | `apps/api/package.json` | pnpm workspace filter and Docker build. |
| `@storyboard/shared` | `packages/shared/package.json` | Shared contracts consumed by web and API. |
| `@storyboard/ui` | `packages/ui/package.json` | Shared UI primitives. |
| `STORYBOARD_TEST_DATABASE_URL` | Integration and e2e scripts, CI | Dedicated test database. Tests refuse `DATABASE_URL`. |
| `STORYBOARD_RESTORE_DATABASE_URL` | Backup restore drill | Empty-target restore. |
| `STORYBOARD_WEB_HOST` | Pilot Compose and Caddy overlay | Current public web hostname env. |
| `STORYBOARD_API_HOST` | Pilot Compose and Caddy overlay | Current public API hostname env. |
| `STORYBOARD_API_HOSTPORT` | Render pilot example | Internal API address for the web process. |
| `POSTGRES_DB=storyboard` | `.env.example`, Compose | Local database name. |
| `POSTGRES_USER=storyboard` | `.env.example`, Compose | Local database user. |
| Database `storyboard_test` | CI and runbook | Disposable test database. |
| Container `storyboard-postgres` | `docker-compose.yml` | Local Postgres service name. |
| Container `storyboard-redis` | `docker-compose.yml` | Local Redis service name. |
| Volumes `storyboard_postgres`, `storyboard_redis` | `docker-compose.app.yml` | Local container data. |
| Volumes `storyboard_tls`, `storyboard_proxy_config` | `docker-compose.pilot.yml` | Pilot TLS state. |
| Cookie `sb_session` | Session auth | Existing signed-in sessions. |
| Cookie `sb_operator_oauth_state` | Operator Google OAuth | CSRF state for sign-in. |
| CSS and DOM prefix `sb-` | `globals.css`, command field ids | Existing class names and focus targets. |
| Event `storyboard:open-command` | App chrome | Command dock open event. |
| Event `storyboard:open-command-palette` | App chrome | Jump palette. |
| Event `storyboard:open-approval-preview` | App chrome | Approval preview sheet. |
| Event `storyboard:open-ask-manager` | App chrome | Ask Duder drawer. Visible label changed. Event name did not. |
| Event `storyboard:open-more` | Phone nav | More sheet. |
| Event `storyboard-first-run` | First-run checklist | Local UI event. |
| Event `storyboard-bandmate-quick-start` | Dashboard | Local UI event. |
| Storage `storyboard:first-run:...` | `localStorage` | First-run dismissals. |
| Storage `storyboard:bandmate-quick-start:dismissed` | `localStorage` | Quick-start dismissal. |
| Storage `storyboard:today-marks:v1` | `sessionStorage` | Today undo marks. |
| Storage `storyboard:stage-setlist:v1:` | Stage cache | Offline stage setlists. |
| Storage `storyboard.stage.showPacket.` | Stage packet | Per-set packet layout. |
| Storage `storyboard.stage.textScale` | Stage Mode | Text size. |
| Redis key prefix `storyboard:oauth-pkce:` | Google PKCE store | In-flight OAuth verifiers. |
| Queue `storyboard-enrichment` | BullMQ | Research refresh jobs. |
| Service `StoryboardQueueService` | API queue module | Existing job producer. |
| Job id helpers in `storyboard-job-ids` | Queue | Stable BullMQ job ids. |
| JSON schema name `storyboard_question` | Manager Responses API | Existing structured output contract. |
| Types `AskStoryBoardAnswer`, `AskStoryBoardProposal`, `AskStoryBoardCitation` | Shared Ask contracts | API and web compile against these names. |
| Schema `askStoryBoardSchema` | `POST /manager/ask` | Request validation. |
| Service `AskStoryBoardService` | API | Ask Duder backend. Visible label changed. |
| Files `ask-storyboard.*` | API and web | Same Ask path. |
| Audit aggregate `StoryBoardQuestion` | Audit log | Historical question records. |
| Vault field `storyboard` and `VAULT_STORYBOARD_FIELD_MAP` | Catalog import | AI-Music-Vault feed contract. |
| Calendar UID host `@storyboard` | Private `.ics` feed | Existing subscribed calendars must keep UIDs. |
| Calendar UID `storyboard-event-...@storyboard.local` | Show packet ICS download | Existing downloaded files. |
| Filename `storyboard-show.ics` | Show packet fallback | Existing download name. |
| Parse base `https://storyboard.local` | Show-control URL helper | Internal URL parsing only. |
| DOM ids `ask-storyboard-heading`, `storyboard-question` | Ask Duder panel | Existing labels and tests. |
| Test ids `ask-manager-button`, `nav-ask-manager`, `ask-manager-starters` | Ask Duder chrome | Existing e2e selectors. |
| Sentry project comments `storyboard-api`, `storyboard-web` | `.env.example` | Observability project names, currently unused until a key is set. |
| Example bot username `my_storyboard_bot` | `.env.example` comment | Placeholder only. |
| Clone directory `StoryBoard` | README | Matches the GitHub repo name. |
| Quality workflow URL | GitHub Actions | Tied to the current repo. |
| Dockerfiles filtering `@storyboard/*` | `Dockerfile.api`, `Dockerfile.web` | Image builds. |
| Script output `StoryBoard preflight` and `StoryBoard ship gate` | Local scripts | Operator tooling, not product chrome. |
| Logger context used in `api-logger` tests | API unit test | Logger plumbing, not a customer screen. |
| Historical plan `.cursor/plans/storyboard-master-plan.md` | Docs | Historical record. |
| Prisma models and table names | `prisma/schema.prisma` | No StoryBoard product rename is required in the schema. Do not rename tables for branding. |

Customer-facing calendar `PRODID` is already `BandDuder`. Event UIDs stay on
`@storyboard` so subscribed calendars do not duplicate events.

## Phased cutover for bandduder.com

Do these in order. Stop if a gate fails.

1. **Copy only.** This change. Product screens, docs, and brand assets say
   BandDuder. Internal identifiers stay.
2. **Own the domain (deferred, not needed now).** Only if an owner later
   decides to, someone registers bandduder.com. This repository does not do
   that. Until then, the Tailscale Funnel link on NucBox_K6 stays in use.
3. **DNS and TLS.** Point the new hosts. Keep the old hosts.
4. **Allowlists.** Add new OAuth redirect URIs and webhook URLs beside the old
   ones.
5. **App config.** Set `WEB_URL`, API URL, cookie domain, and CORS to the new
   hosts. Keep cookie names.
6. **Redirects.** Send old public pages to the new host.
7. **Mail auth.** Only if BandDuder later sends from its own domain.
8. **Optional identifier rename.** Packages, env vars, cookies, queues, and
   storage keys move only in a later release with dual-read support.

Until step 8, operators keep cloning `StoryBoard` and using `STORYBOARD_*`
settings.

## Out of scope for this change

- Buying or transferring any domain
- Changing live DNS, SSL, or mail records
- Renaming the GitHub repository
- Rotating OAuth clients
- Sending customer email about the rename
