# Incident runbook

Operator steps for a BandDuder pilot incident. This is a working checklist, not
proof that a live outage has been drilled. Keep band content, secrets, and
connection URLs out of tickets, chat, and this repository.

Related procedures: [backup and restore](backup-restore.md),
[developer runbook](developer-runbook.md), [pilot evidence](pilot-evidence.md).

## 1. Stabilize

1. Pause the affected surface before changing data. Prefer the smallest pause
   that stops the damage.
2. Record the UTC time, the operator, the deployment revision, and which bands
   are in scope. Use band ids, not member emails.
3. Do not replay sends, posts, or queue jobs with an unknown provider outcome.

## 2. Rollback

1. Identify the last known-good application revision from the hosted Quality
   receipt or the running container tag.
2. Redeploy that revision. Do not run destructive Prisma commands against the
   live database.
3. If a migration already applied, leave additive columns in place. Round 10
   kill-switch columns are additive and default to off.
4. After rollback, confirm `/health` and `/ready`, then open one band and check
   that drafts still require a person before anything leaves the building.

## 3. Cohort or allowlist pause

1. Keep `SIGNUP_MODE=invite_only` unless a reviewed change says otherwise.
2. Stop new workspace creation by leaving invite-only in place and not issuing
   new invites.
3. For a whole cohort already inside the product, turn on each band's
   `jobsPaused` and `integrationsPaused` switches from `/admin/bands`, or set
   the band automation **Pause All** control.
4. Do not delete bands as a pause. Deletion has a 14-day grace period and is a
   separate owner action.

## 4. Per-band kill switches

Platform admins open `/admin/bands`. The console lists operational metadata
only: band id, slug, name, plan, usage summary, failed job count, connection
health, and the three switches. It does not show emails, pitches, messages,
songs, notes, or venue contacts.

| Switch | Effect |
| --- | --- |
| `aiDisabled` | AI quota reservation refuses the band with 403. No model call is made. |
| `jobsPaused` | Fan-out skips the band. Already queued jobs complete as skipped. They do not retry. |
| `integrationsPaused` | Outbound provider actions are refused. Reads and connection-health display still work. |

Every console view and every switch toggle writes an audit event
(`admin.bands.viewed`, `admin.bands.kill_switch.updated`). Record the reason
when you pause a band. Turn a switch off only after the incident owner agrees
the band is safe to resume.

Band deletion still runs if it is already due. Token-health reads still run
when only integrations are paused, so the console can show connection health.

## 5. Triage signals

Use hashed or aggregate signals. Do not paste band names or emails into vendor
tools.

| Source | What to look at |
| --- | --- |
| Sentry | Error rate and the HMAC `band` tag. Raw artist ids, band names, and emails must stay absent. |
| PostHog | Whether product analytics is on, and whether a sudden drop matches the pause window. |
| Cloudflare | Edge 5xx, WAF blocks, and origin health for the web and API hostnames. |
| Neon | Compute status, connection saturation, storage, and whether the incident started at a migration or restore. |
| Metricool | Social analytics handoff failures. Metricool is an operator integration, not a public product claim. |
| `/health` and `/api/health` | Queue depth, failed jobs, and stuck-queue state. |
| `/admin/jobs` | Recent failures with band labels only. No payloads. |
| `/admin/bands` | Which bands are paused, which have failed jobs, and which connections are degraded. |

## 6. One-band restore drill

A full backup includes every band. To prove one artist can be copied without
another band's rows:

```bash
pnpm db:band:drill -- --artist-id <artistId> --dry-run
STORYBOARD_RESTORE_DATABASE_URL='postgresql://…/storyboard_restore_test_band' \
  pnpm db:band:drill -- --artist-id <artistId> --restore
```

The drill uses `scripts/band-extract-restore.mjs`. It never writes to the
source database. Restore only into a disposable target whose name starts with
`storyboard_restore_test_`. After an actual outage, reconcile pending or
uncertain approvals from the database and audit history before any provider
execution. Do not blindly replay sends.

## 7. Twelve-item pilot readiness gate

Do not call the pilot ready until each item has a recorded result. A green
engineering gate is not field validation.

1. `pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm manager:eval` is green on the candidate revision.
2. PostgreSQL backup completed, archive checksum recorded, and a restore into a disposable database matched migration history.
3. One-band extract-and-restore drill showed exact row-count parity and zero rows from any other band.
4. Two-band isolation still holds: switching bands does not leak the other band's records.
5. Drafts-only outreach is intact: zero auto-send and zero auto-post.
6. `/admin/bands` rejects non-platform-admins with 403 and returns no band content keys.
7. `aiDisabled`, `jobsPaused`, and `integrationsPaused` block AI, jobs, and outbound integrations on a synthetic band.
8. Sentry events, when enabled, carry the hashed band tag and no band names or emails.
9. `/health` reports queue depth and stuck-queue state.
10. Signup remains invite-only unless a reviewed change opens it; new bands are not created by accident.
11. Public pages still omit unlaunched platform names.
12. Real Google login, delivered messages, catalog import, and show-night use are recorded separately from engineering checks. Missing field evidence stays missing.

## 8. After the incident

1. Turn kill switches off only for bands that should resume.
2. Confirm `/admin/bands` and the audit log show the resume.
3. Write the timeline, revision, pause window, and remaining risk. Do not
   attach band content.
4. If a guardrail failed, add a permanent test before closing the incident.
