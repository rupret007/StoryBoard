# Networking intel v1 — build notes

Built on `grok/networking-intel-1214`. Schema and migration were already committed (`feat(db): networking v1 schema and migration`) and match the design: no further schema change, no new migration. `pnpm db:generate` was run so the API typechecks against the new models. The generated client stays out of git.

## What was built

Shared scoring and drafts live in `packages/shared/src/networking.ts` and are exported from the package index.

- Warmth is 0–100 with a 45-day half-life. Outbound touches count only after the approval is executed, and they use the execution time.
- Priority weighs reach, shared target rooms, open reciprocity, genre overlap, and warmth. A missing genre list scores as unknown (50) and never produces a "Shares" reason. Promoters are weighted 1.10 and the score clamps at 100. Going cold adds a bonus only inside 30–120 days and below 0.6× the peak.
- When a connection has no counted touches, warmth starts at 40, or 65 if someone introduced them. If the introducer's own warmth is known, that 65 rises with it (`65 + 0.35 × (introducer warmth − 40)`, never below 65, never above 100). Passing no introducer warmth keeps the flat 65 from the written formula.
- Next step enforces one open draft, a weekly cap of 5 networking drafts, a 14-day gap after a booking-campaign recipient, 10 days before a nudge, 3 unanswered starters, and 90 days of rest. Every starter and nudge is a linted draft.
- Zod DTOs cover create, patch, touch, ledger, prepare, and list.

The API module is `apps/api/src/networking` (controller, service, module), registered in `app.module.ts`. Reads are open to any role. Mutations call `assertCanMutateWorkflow`. Another band's `x-artist-id` is refused before query or body validation. Prepare writes one `outbound_email_batch` approval whose payload is only `drafts`, through `ApprovalsService.createMany`, with compliance hooks. Nothing sends. The link back is `ApprovalRequest.sourceKey` (`network:<connectionId>:<touchId>`) and `NetworkTouch.approvalRequestId`. A logged reply can set do-not-contact and a manual email `BookingOptOut`.

Discovery stores Ticketmaster and mock event titles as `recentActs` next to the existing recent-show dates. Refreshing suggestions splits those names into up to 50 suggested band rows. It does not create contacts and does not rewrite active or archived rows.

`/network` is a server page plus client (under More, not the phone root). The Command center card **Start a conversation** sits after Coming up and before What's working. On the unavailable layout it sits after Coming up and before Today. The card renders nothing when there are no leads and no suggestions.

## Product choice on do-not-contact rooms

List and prepare agree: a draft stops when the connection is do-not-contact, or when a linked room is do-not-contact and the person is venue staff or the link is `books` or `works`. A band who only `played` that room is not blocked, so a co-bill note is not refused because of a room on a past bill. The design text said to assert every linked venue; this is the narrower rule both the list and the prepare transaction use.

## Gate results

Node engine warning only: the repo wants `22.22.x`, this machine is `v22.23.3`. Not a failure. Every command was prefixed with `nice -n 15`.

| Gate | Result |
| --- | --- |
| `pnpm typecheck` | Pass, exit 0. `packages/shared`, `packages/ui`, `apps/api`, `apps/web`. |
| `pnpm lint` | Pass, exit 0. API and web ESLint, no errors. |
| `pnpm test` | Pass, exit 0. |
| `pnpm build` | Pass, exit 0. Next build includes `/network`. |
| `pnpm manager:eval` | Pass, exit 0. **211/211** checks, safety 100%. |

`pnpm test` counts:

| Suite | Pass | Fail |
| --- | --- | --- |
| `test:e2e-env` | 14 | 0 |
| `test:recovery` | 11 | 0 |
| `test:karen-preflight` | 5 | 0 |
| `test:smoke-lib` | 31 | 0 |
| `packages/shared` | 842 | 0 |
| `apps/web` | 624 | 0 |
| `apps/api` | 1886 | 0 |

The API summary is from `node --test test/*.test.mjs` in `apps/api` immediately after the gate (same tree, exit 0). The gate's own log was truncated past 1 MB before the API footer, and that gate process exited 0. Combined: **3413 pass, 0 fail**.

Two failures showed up on the first full test run and were fixed before this green run: dashboard tests did not yet expect the networking card, and `GET /networking/connections` validated the query before refusing another band (400 instead of 403).

## Deferred

- `pnpm test:e2e:mobile-visual` was not run. `/network` is in the mobile-visual route list (`08-network`). Servers and ports 3030, 4040, 3310, and 4310 were left alone, so the 390px screenshots were not reviewed.
- The `/network` page and the Command center card were not clicked through in a browser, for the same reason.
- No live database was touched. Suggestion refresh and prepare were tested with a stubbed Prisma client.
- Connection lists cap at 200. Touch history for those rows is loaded with the connection.
