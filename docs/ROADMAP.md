# BandDuder roadmap

This is an honest split between what the app does today and what is still
planned. Unfinished work is not described as operational.

## Operational today

These flows exist in the current product, with drafts-only outreach and
per-band isolation:

- One workspace per band. Switching bands switches shows, money, drafts, and
  the private `.ics` feed. A second band starts empty. Stalemate and Rad Dad
  stay isolated.
- Today, venue pipeline, offer check, holds, show day, Stage Mode, and the
  printable show packet.
- Booking campaigns, reply tracking, and approval-gated Gmail drafts or sends.
- Manager briefs, Ask Duder, tasks, goals, memory review, and follow-through
  against recorded work.
- Approvals for Gmail, Calendar, Drive, and social work. Unknown provider
  outcomes are not auto-retried.
- Manual money records: invoices, payments, settlements, and member payouts.
  BandDuder records money. It does not move it.
- Optional Vault catalog import from a local JSON file.
- Demo Band as an opt-in fictional workspace.
- Owner-only Telegram outbound alerts and `/start` registration.
- Cross-band outreach warning: a generic advisory when an exact recipient
  matches open or recent outreach in another band the signed-in operator owns.
  Sibling details stay private. The warning does not send.
- CSV import for venues, contacts, and songs, with preview and duplicate skips
  inside the open band.
- Setup from a pasted bio and show list. The person checks every fact, then saves
  once. The text is read in the browser and no web address in it is opened.
- Owner-only per-band ZIP of CSV files, and owner-requested band deletion with a
  14-day grace period.
- Monthly What Worked numbers for the open band, plus a draft anonymized proof
  that stays pending owner approval and is never auto-published.
- Platform-admin `/admin/bands` console with per-band `aiDisabled`,
  `jobsPaused`, and `integrationsPaused` kill switches. The console shows
  operational metadata only.

Adapters stay mock until configured. Observability stays off until a key is
set. Restricted Gmail inbox reading stays deployment-gated.

## Planned, not operational

Do not treat these as shipped:

- Cross-band scheduling and management as a combined operating calendar or
  shared crew board. Today you switch bands. Combined weekly digest numbers
  for an owner of more than one band are not a cross-band scheduler.
- Complete the `bandduder.com` hostname cutover, including DNS, TLS, and
  callback verification. See the [domain migration plan](DOMAIN_MIGRATION_PLAN.md).
- Renaming internal StoryBoard packages, env vars, cookies, queues, and
  database identifiers.
- General inbox access beyond BandDuder-created campaign threads.
- Auto-send or auto-post.
- Binary Drive or Gmail document delivery beyond the current approval-gated
  adapters.
- YouTube read-only analytics and Spotify beyond mock adapters.
- A general Telegram command bot.

## How to read older plans

[`codex-handoff.md`](codex-handoff.md) is the delivery log.
[`.cursor/plans/storyboard-master-plan.md`](../.cursor/plans/storyboard-master-plan.md)
is historical. If a roadmap item is not listed as operational above, it is
not operational.
