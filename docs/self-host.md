# Self-host StoryBoard for your band

Use the local demo to try StoryBoard privately. For an internet-facing band
instance, use Google operator sign-in over HTTPS and start with a clean database
and mock integrations.

## Prerequisites

- Git, a checkout of the StoryBoard revision you intend to run, and Docker
  with Compose v2 that supports the `!reset` tag. The container build includes
  Node and pnpm. For source-based setup or host-side backup scripts, use Node
  `22.22.x` and pnpm `10.32.0`. See the [developer runbook](developer-runbook.md).
- For a public instance, a host with persistent storage, HTTPS, and two trusted
  hostnames under a parent domain you control. This guide uses
  `band.example.com` and `band-api.example.com`. For the bundled Caddy proxy,
  point both names at the host and make ports 80 and 443 reachable.
- A Google OAuth client for operator sign-in. Register the exact API callback,
  such as `https://band-api.example.com/auth/operator/google/callback`, and
  configure Google access for your bandmates. See [operator authentication](auth-operators.md).

## Choose the Compose files

| Files in order | When to use them |
| --- | --- |
| [`docker-compose.app.yml`](../docker-compose.app.yml) | Private local demo. Builds the web and API, publishes web, API, Postgres and Redis ports, deploys migrations, and seeds the Dev login owner. Keep the host ports off untrusted networks. |
| App + [`docker-compose.production.yml`](../docker-compose.production.yml) | Production override for a host where you manage the HTTPS edge. Turns Dev login off, requires Google sign-in configuration and production secrets, and removes published Postgres and Redis ports. Web and API ports stay published. Restrict those ports to your trusted edge and override the demo `seed` service before using an empty live database. |
| App + production + [`docker-compose.pilot.yml`](../docker-compose.pilot.yml) | Clean deployment with bundled Caddy. Replaces the demo seed with a successful no-op, hides the web and API host ports, and publishes only the proxy's HTTP/HTTPS ports. |

[`docker-compose.yml`](../docker-compose.yml) runs only Postgres and Redis for
source development. See the [local container demo](../README.md#run-the-local-container-bundle)
and [pilot deployment reference](pilot-deployment.md) for additional context.

## Configure and start a clean instance

From the repository root, copy [`.env.pilot.example`](../.env.pilot.example) to
the gitignored `.env.production` and restrict access to the file (`chmod 600`).
Set `STORYBOARD_WEB_HOST` and `STORYBOARD_API_HOST` to the two hostnames,
`WEB_URL` to the web HTTPS origin without a trailing slash, and `API_URL` and
`NEXT_PUBLIC_API_URL` to the API HTTPS origin. Set `COOKIE_DOMAIN` to the
trusted shared parent so the web server receives the API's session cookie.
Set the operator OAuth client credentials and callback, a random session
secret of at least 32 characters, and a strong, URL-safe database password
because Compose interpolates it into `DATABASE_URL`. Keep credentials private.

```bash
docker compose --env-file .env.production -p storyboard-band \
  -f docker-compose.app.yml -f docker-compose.production.yml \
  -f docker-compose.pilot.yml config --quiet

docker compose --env-file .env.production -p storyboard-band \
  -f docker-compose.app.yml -f docker-compose.production.yml \
  -f docker-compose.pilot.yml up --build -d --wait
```

`config --quiet` validates the Compose configuration without printing rendered
environment values. Reuse the project name and file order for status, backup
and upgrade commands. Changing `NEXT_PUBLIC_API_URL` requires rebuilding the
web image. Compose's `--env-file` provides interpolation values. The service
definitions determine which values reach each container. An API option absent
from those definitions needs an explicit service environment override before
setting it has any effect on that deployment.

### Migrations, seed and first login

The API image generates Prisma Client during its build. At startup, the
`migrate` service runs `pnpm exec prisma migrate deploy` after Postgres is
healthy. The `seed` step must complete before the API starts. In the local
bundle it runs `prisma/seed.mjs`, which creates or reuses a demo workspace and
operator and assigns the operator the owner role. The pilot overlay skips
that seed. For a source-based production deployment, run `pnpm db:generate`
and `pnpm exec prisma migrate deploy` from the repository root with the target
database configured. Reserve `pnpm db:migrate` (`migrate dev`) and
`pnpm db:seed` for local development. See [Prisma setup](developer-runbook.md#5-prisma-orm-7).

In the local bundle, open the web app and choose **Dev login (local only)**.
In production, check the API's `/ready`, open the web URL, choose **Continue
with Google**, and create your first band in onboarding (for example, **Test
Band**). This makes the signed-in operator the owner of that band. In **Team**,
invite a bandmate such as `member@example.com` and share the link privately.
They sign in with the matching Google email and accept the invite. Today a
Google account admitted by your OAuth setup can also create its own workspace,
so restrict sign-in at deployment time if the whole instance is for your band.
See [invitations](invitations.md) and [operator authentication](auth-operators.md).

## Safe defaults

- **Real sending off.** Keep `BOOKING_AGENT_REAL_SEND_ENABLED=false`. Leave
  per-band Google integrations disconnected and leave `GOOGLE_OAUTH_REFRESH_TOKEN`,
  `GOOGLE_REDIRECT_URI` and `INTEGRATION_SECRETS_ENCRYPTION_KEY` unset for
  sign-in only. Google operator sign-in itself does not connect Gmail. The
  booking-agent flag controls agent sends. Other Gmail workflows select their
  adapter based on the band connection or environment fallback.
- **Booking stays draft-only.** New bands start with the booking agent disabled,
  its kill switch engaged, and autonomy at `draft_only`. New pitch campaigns
  also default to `draft_only`. Verify saved settings after restoring existing
  data. See [booking-agent safety](booking-agent.md#autonomy-and-safety).
- **Booking scheduler off.** Keep `BOOKING_AGENT_SCHEDULER_ENABLED=false`,
  `BOOKING_ADVISOR_AUTOMATION_ENABLED=false`, and `GMAIL_REPLY_SYNC_ENABLED=false`.
  The general queue worker is enabled in the bundle and runs internal workflow
  schedules, so leave optional band schedules and external channels disabled.
- **Social adapters mock.** Keep `SOCIAL_ADAPTER=mock` and publishing accounts
  disconnected. Leave optional provider credentials unset and `OPENAI_ENABLED=false`
  for the initial deployment.

### Booking agent sending health

Owners can open **Booking agent → Sending health → Check now** to inspect
DNS records and message compliance configuration. The check uses public DNS
and caches its result for the active band in the API process handling the
request. A restart clears the cache. For future real sending, the gate requires
a ready result from the past 24 hours, a complete compliance footer and opt-out
link, and the existing send decision and deployment flag.

All six settings are optional. These values are examples only.

| Environment variable | Example | Purpose |
| --- | --- | --- |
| `BOOKING_SENDING_DOMAIN` | `example.com` | Domain used for booking email. |
| `BOOKING_SENDING_DKIM_SELECTOR` | `example` | Selector supplied by the mail provider. |
| `BOOKING_SENDING_IP` | `192.0.2.10` | Mail server's egress IP. Without it, the SPF check reports a warning. |
| `BOOKING_UNSUBSCRIBE_MAILTO` | `unsubscribe@example.com` | Mailbox for opt-out requests. |
| `BOOKING_POSTAL_ADDRESS` | `1 Example Lane, Example City` | Sender's physical mailing address for the footer. |
| `BOOKING_UNSUBSCRIBE_URL` | `https://example.com/unsubscribe` | Optional HTTPS endpoint that accepts one-click unsubscribe POSTs. |

The health check verifies DNS record presence and policy, and evaluates SPF
for the configured IP. Actual sender alignment, DKIM signing and one-click
processing need verification with the intended mail provider before activation.

### Before enabling a real integration

- [ ] Confirm the owner, target band, provider account, scopes and intended
  effects. Review the provider's setup and requirements in the [documentation index](README.md).
- [ ] Verify HTTPS, exact callbacks, sign-in, owner and viewer access, and a
  recent private backup and isolated restore. Store provider secrets separately
  from backups. For OAuth connections, keep the integration encryption key recoverable.
- [ ] Check the selected band's connection and pending jobs or approvals. Use
  mock previews and fictional destinations to confirm routing, approval, and
  audit behavior before enabling the live adapter. Keep all other providers off.
- [ ] Keep campaigns draft-only and the booking scheduler and real-send gate
  off during setup. Assign someone to review every approval and explicit
  execution, verify resulting receipts, and disconnect the provider or engage
  the applicable kill switch if needed.

## Back up and upgrade

Follow [backup and restore](backup-restore.md) to create private PostgreSQL
archives, keep a separate protected copy and run an isolated restore drill. Use
the exact Compose project when choosing the database container. PostgreSQL
archives exclude Redis queue state, recovery secrets and files on disk. If you
use social uploads, arrange persistent storage and backup for the API's media
directory. The supplied Compose files have no volume for it.

1. Review the target revision and migrations. Schedule downtime, stop web/API
   traffic and the API worker, and take a verified backup. Keep the current
   revision, images and configuration available for recovery.
2. Check out the reviewed revision. Keep the same project, volumes and secrets.
   Validate and build the Compose stack. With the same project and file flags,
   run `run --rm migrate` to apply pending migrations while the API is stopped.
   After it succeeds, run `up -d --wait`. Keep the no-op seed for band data.
3. Check the migration exit status, API `/ready`, Google sign-in, correct band
   access, and representative saved records. Confirm worker behavior separately
   if you rely on jobs. Keep live integrations off until the checks pass.
4. If the upgrade fails, inspect migration and service status before restarting
   traffic. Migrations are forward-only. Reuse the prior image only if it is
   compatible with the migrated schema. Plan a separate recovery cutover if a
   backup is required. Preserve volumes and review uncertain provider effects
   before resuming any queued work. See [persistence and restart acceptance](pilot-deployment.md#persistence-backup-and-restart-acceptance).

## Environment variables

The table covers [API validation](../apps/api/src/config/env.validation.ts),
[`.env.example`](../.env.example), and deployment-only settings from the supplied
overlays. Defaults are the effective values when omitted. Template placeholders
are examples, and Compose differences are called out where they affect setup.
“Safe to omit” assumes a fresh sign-in-only deployment with optional features
off. Omit optional numbers entirely to use their defaults.

| Variable | Default if unset | Safe to omit? |
| --- | --- | --- |
| `NODE_ENV` | API `development`. The production override sets `production`. | Set `production` for a public API. |
| `WEB_PORT` | App host port `3000`. | Yes. The proxy overlay removes this port mapping. |
| `API_PORT` | `4000`. In the app bundle the variable changes the host port only. | Yes. The proxy overlay removes the host mapping. |
| `WEB_URL` | `http://localhost:3000` | Local only. Production override requires the public web origin for auth redirects, CORS and CSRF. |
| `API_URL` | App bundle `http://localhost:4000`. Outside Compose the web uses the URL precedence below. | Local only. Production override requires the public API URL. |
| `INTERNAL_API_URL` | App bundle `http://api:4000`. Otherwise server requests fall back to `API_URL`, then `NEXT_PUBLIC_API_URL`, then `http://localhost:4000`. | Yes, if the server can reach the fallback. |
| `NEXT_PUBLIC_API_URL` | App bundle `http://localhost:4000`. Web public URL selection falls back to `API_URL`, if available, then `http://localhost:4000`. | Set explicitly for deployment. Required by the production override and compiled into the web image. |
| `STORYBOARD_WEB_HOST`, `STORYBOARD_API_HOST` | None | Required by the Caddy overlay. |
| `POSTGRES_DB`, `POSTGRES_USER` | `storyboard` for each in Compose | Yes on a fresh stack. Retain the values for an existing volume. |
| `POSTGRES_PASSWORD` | Local defaults are defined in [app Compose](../docker-compose.app.yml) and [infra Compose](../docker-compose.yml). | Local demo only. Required by the production override. |
| `POSTGRES_PORT`, `REDIS_PORT` | Host ports `5432`, `6379` | Yes. The production override removes both mappings. |
| `DATABASE_URL` | No API default. The app bundle builds it from the Postgres settings. | Required by API, migrations and seed. Leave interpolation to Compose in the bundle. |
| `DIRECT_DATABASE_URL` | Unset. Prisma CLI falls back to `DATABASE_URL`. | Yes for local Postgres. On Neon, set the direct URL here and the pooled URL in `DATABASE_URL`. The API does not open the direct URL. |
| `REDIS_URL` | No API default. App bundle `redis://redis:6379`. | Required by the API. Supplied by the bundle. |
| `SESSION_SECRET` | No API default. The [app bundle](../docker-compose.app.yml) supplies a local demo default. | No in production. API requires at least 8 characters locally and at least 32 in production, where it rejects documented placeholders. |
| `COOKIE_DOMAIN` | Host-only cookie | Yes if the web and API share a cookie host. Required by the production override for the two-host deployment. |
| `GOOGLE_OPERATOR_REDIRECT_URI` | `http://localhost:4000/auth/operator/google/callback` | Local only. Required by the production override. The localhost default does not work on a deployed host: set it to your public API callback (for example `https://api.example.com/auth/operator/google/callback`), register the same exact URI with Google, and keep it separate from `GOOGLE_REDIRECT_URI`. A wrong value shows up as `redirect_uri_mismatch` at operator sign-in. |
| `AUTH_DEV_BYPASS` | `false` in API validation. App demo explicitly sets `true`. | Yes. Keep off on public instances. |
| `SEED_OPERATOR_EMAIL`, `SEED_OPERATOR_NAME` | Built-in local demo identity (`dev@localhost`, `Local Dev`) | Yes. The seed uses both. Dev login looks up the email and uses `Local Dev` if it creates an operator. |
| `SEED_DEMO_OPS`, `SEED_DFW_VENUE_PACKS` | Both off | Yes. Optional fixtures for the local seed. |
| `VAULT_CATALOG_PATH` | None, seed skips import | Yes. Optional local catalog path. See [catalog import](catalog-import.md). |
| `VAULT_CATALOG_APPLY` | `false`, preview only if a local file was selected | Yes. |
| `INVITE_EXPIRY_DAYS` | `14` | Yes. Valid range is 1–90 days. |
| `OPENAI_ENABLED` | `false` | Yes. |
| `OPENAI_API_KEY` | None | Yes with OpenAI disabled. Required when enabled. |
| `OPENAI_MODEL` | `gpt-5.4` for the booking advisor, `gpt-5-mini` for reply analysis | Yes. Copying `.env.example` sets both to `gpt-5.4`. |
| `OPENAI_MANAGER_MODEL` | `gpt-5.6-terra` | Yes. Used by Manager and social caption generation when they call OpenAI. |
| `OPENAI_ADVISOR_CONTEXT` | `aggregate` | Yes. `full` permits artist CRM context in configured advisor requests. |
| `BOOKING_AGENT_REAL_SEND_ENABLED`, `BOOKING_AGENT_SCHEDULER_ENABLED` | Both `false` | Yes. Keep both off for initial deployment. |
| `BOOKING_ADVISOR_AUTOMATION_ENABLED` | `false` | Yes. Gates opt-in to advisor scheduling. |
| `GMAIL_REPLY_SYNC_ENABLED` | `false` | Yes. See the [Google OAuth integration guide](integrations-google-oauth.md) before enabling restricted inbox scopes. |
| `GMAIL_REPLY_SYNC_REPEAT_MS`, `MANAGER_SCHEDULE_SCAN_MS` | Both `900000` (15 minutes) | Yes. Manager scan minimum is `60000` (one minute). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | None | Local Dev login only. Required by the production override for Google sign-in. Also used by Google integrations. |
| `GOOGLE_OAUTH_REFRESH_TOKEN` | None | Yes. Leave unset to avoid enabling an environment-wide Google integration fallback. Ignored while `AUTH_DEV_BYPASS` is on. |
| `GOOGLE_REDIRECT_URI` | None. `.env.example` provides a local integration callback. | Yes for operator sign-in only. Required for the separate integration connect flow. |
| `GOOGLE_CALENDAR_DEFAULT_ID` | `primary` for a real Calendar adapter | Yes. |
| `GOOGLE_DRIVE_ROOT_FOLDER_ID` | None | Yes. Optional parent folder for the real Drive adapter. |
| `INTEGRATION_SECRETS_ENCRYPTION_KEY` | None | Yes for sign-in only. Required before connecting an artist's Google or social OAuth account. |
| `ENABLE_QUEUE_WORKER` | Enabled | Yes. A runtime value of `false` skips the worker and repeat registration at startup. The API can still enqueue jobs. |
| `WORKFLOW_STALE_FOLLOWUP_DAYS` | `7` | Yes. Valid range is 1–90 days. |
| `WORKFLOW_AUTOMATION_REPEAT_MS` | `21600000` (6 hours) | Yes. |
| `WORKFLOW_DIGEST_DAILY_MS`, `WORKFLOW_DIGEST_WEEKLY_MS` | `86400000` (1 day), `604800000` (7 days) | Yes. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` | None | Yes. Unset token keeps Telegram mock. Username is for registration links. |
| `TELEGRAM_REGISTRATION_TTL_MINUTES` | `20` | Yes. Valid range is 5–120 minutes. |
| `TELEGRAM_WEBHOOK_SECRET` | None | Yes with Telegram off. Required in production when a bot token is set. See [Telegram setup](telegram-alerts.md). |
| `BANDSINTOWN_APP_ID`, `TICKETMASTER_API_KEY` | Both unset, mock adapters | Yes. Leave unset to avoid real discovery queries. |
| `SOCIAL_ADAPTER` | `mock` | Yes. Real publishing also needs an approved destination and a connected account. |
| `SOCIAL_MEDIA_DIR` | `data/social-media` relative to the repo root in the supplied container | Yes. Provide persistent storage if you need to keep uploads across container replacement. |
| `SOCIAL_CAPTION_DAILY_CALL_LIMIT` | `100` OpenAI call attempts per UTC day across the instance | Yes. `0` disables caption calls. |
| `META_APP_ID`, `META_APP_SECRET` | None | Yes unless connecting Meta publishing. |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | Fall back to `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Yes. OAuth credentials for YouTube publishing. |
| `YOUTUBE_PUBLISH_REDIRECT_URI` | API URL plus `/auth/youtube-publish/callback`, using the local API URL if unset | Yes when YouTube publishing is off. Use the registered callback if enabling it. |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | None | Yes unless connecting TikTok publishing. |
| `STRIPE_SECRET_KEY` | None | Yes. Checkout and Portal stay disabled until all three Stripe values are set. |
| `STRIPE_PRO_PRICE_ID` | None | Yes with billing off. Use an active recurring USD price of $10 per month. |
| `STRIPE_WEBHOOK_SECRET` | None, webhook rejects deliveries | Yes with billing off. Use the signing secret for the endpoint you register. |
| `YOUTUBE_API_KEY`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | None. Read-only adapters are mock. | Yes. The adapter registry does not use these values. |
| `TIKTOK_CLIENT_ID`, `MAILCHIMP_API_KEY`, `TWILIO_ACCOUNT_SID`, `PRINTFUL_API_KEY`, `SHOPIFY_API_KEY`, `DOCUMENSO_BASE_URL` | None, sample placeholders | Yes. Runtime use is unverified. TikTok publishing uses `TIKTOK_CLIENT_KEY`. |

Live DNS, HTTPS certificate issuance, Google sign-in and a real backup and
restore for your host are unverified until you exercise them there.
