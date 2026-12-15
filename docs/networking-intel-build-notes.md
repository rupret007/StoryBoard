# Networking intel v1 — build notes

Built on `grok/networking-intel-1214`. The first schema migration is `20261214180000_networking_v1`. A later review added `20261214190000_networking_same_band` (do not edit the first migration). `pnpm db:generate` was run so the API typechecks against the models. The generated client stays out of git. `docs/networking-intel-design.md` still describes the first draft of the clocks, the 90-day rest, and an unconditional compliance footer. The behavior below is what the code does now.

## What was built

Shared scoring and drafts live in `packages/shared/src/networking.ts` and are exported from the package index.

- Warmth is 0–100 with a 45-day half-life. Outbound touches count only after a person marks them sent (`NetworkTouch.sentAt`). An executed approval that has not been marked sent weighs 0.
- Priority weighs reach, shared target rooms, open reciprocity, genre overlap, and warmth. A missing genre list scores as unknown (50) and never produces a "Shares" reason. Promoters are weighted 1.10 and the score clamps at 100. Going cold adds a bonus only inside 30–120 days and below 0.6× the peak.
- When a connection has no counted touches, warmth starts at 40, or 65 if someone introduced them. If the introducer's own warmth is known, that 65 rises with it (`65 + 0.35 × (introducer warmth − 40)`, never below 65, never above 100). Passing no introducer warmth keeps the flat 65 from the written formula.
- Next step enforces one open draft, a weekly cap of 5 networking drafts, a 14-day booking-inbox overlap, and 10 days before a nudge. One confirmed-sent starter may get one nudge. After two unanswered confirmed sends the sequence ends (`ended_silent`) until a reply, a meeting, a shared show, or a note logged as a new reason. There is no 90-day rest. Every starter and nudge is voice-checked before it is queued.
- Zod DTOs cover create, patch, touch, ledger, prepare, and list.

The API module is `apps/api/src/networking` (controller, service, module), registered in `app.module.ts`. Reads are open to any role. Mutations call `assertCanMutateWorkflow`. Another band's `x-artist-id` is refused before query or body validation. Prepare writes one `outbound_email_batch` approval whose payload is only `drafts`, through `ApprovalsService.createMany`. Nothing sends. Personal hellos and intros (band, venue staff, scene, with ask hello, intro, co-bill, show trade, or opener) skip the unsubscribe footer and one-click headers. Promoter notes, feature asks, and every booking pitch or campaign still get `withComplianceHooks`. The booking agent path is unchanged. The link back is `ApprovalRequest.sourceKey` (`network:<connectionId>:<touchId>`) and `NetworkTouch.approvalRequestId`. A reply outcome of declined ends the sequence. Asked-to-stop also sets do-not-contact and a manual email `BookingOptOut`, the same as the older opt-out flag.

Discovery stores Ticketmaster and mock event titles as `recentActs` next to the existing recent-show dates. Refreshing suggestions splits those names into up to 50 suggested band rows. It does not create contacts and does not rewrite active or archived rows.

`/network` is a server page plus client (under More, not the phone root). The Command center card **Start a conversation** sits after Coming up and before What's working. On the unavailable layout it sits after Coming up and before Today. The card renders nothing when there are no leads and no suggestions.

## Product choice on do-not-contact rooms

List and prepare agree: a draft stops when the connection is do-not-contact, or when a linked room is do-not-contact and the person is venue staff or the link is `books` or `works`. A band who only `played` that room is not blocked, so a co-bill note is not refused because of a room on a past bill. The design text said to assert every linked venue; this is the narrower rule both the list and the prepare transaction use.

## Review hardening

Same-band integrity is a set of BEFORE INSERT/UPDATE plpgsql triggers in `20261214190000_networking_same_band`, not composite foreign keys. Prisma has no column-list SET NULL, so a composite FK with `ON DELETE SET NULL` would also null the required `artistId`. `NetworkConnectionVenue` has no `artistId`; its trigger compares the connection's band to the venue's. The migration also adds `NetworkTouch.sentAt`, `sentTo` (varchar 254), `outcome`, and `reopensSequence`.

`POST /networking/touches/:touchId/mark-sent` records that a person sent the Gmail draft. It is artist-scoped, audited as `network.touch_marked_sent`, limited to `starter_drafted` and `nudge_drafted`, and idempotent. `sentAt` cannot be in the future and defaults to now. The linked approval must already be executed. Nudge due dates, warmth, and unanswered counts use `sentAt`. The weekly cap counts an unsent draft from `createdAt` and a confirmed send from `sentAt`. An unsent draft blocks a duplicate only while its approval is still open.

Approvals whose `sourceKey` parses as `network:<connectionId>:<touchId>` are re-checked in `assertNetworkDraftStillSendable` before the one-shot claim. A refusal writes `network.execution_refused` and throws, so `executionAttemptedAt` stays null. The pure check is `networkingExecuteGuard`. It refuses an archived or do-not-contact connection, an opted-out inbox, a recipient that no longer matches the contact, a reply or meeting logged after the draft, a cooldown, a full weekly cap (this approval excluded), booking overlap, a silent or declined sequence, or another open draft.

Overlap uses `normalizeMailbox` in `booking-agent-policy.ts` (lowercase, strip a `+` alias, map `googlemail.com` to `gmail.com`, strip dots only on gmail). Booking opt-out and duplicate first-pitch checks use the same helper. Prepare and execute return 409 with the reason code `network_booking_overlap` when that mailbox has another open outreach approval, or a campaign delivery or first pitch in the last `NETWORK_BOOKING_OVERLAP_DAYS` (14). Delivery time is `sentAt`, otherwise `attemptedAt`, and only while the approval is pending, approved, or executed. First-pitch time is `updatedAt` on drafted, sent, or approval-requested rows. A contact with the same mailbox counts. This connection's own open approval is excluded on prepare so a second click still says the draft is waiting. The approval being executed is excluded so it does not block itself. Exactly 14 days is outside the window; 13 days is inside.

Drafts name an introducer only when `introducedById` is a connection of the same band. `introducedByNote` is never rendered as an endorsement. A co-bill, opener, or show-trade slot is offered only for an open we-owe line or a confirmed upcoming show at a venue the connection is linked to. "I saw you at X" comes only from a `played` link with `lastSeenOn`. An ask that is not in `NETWORK_ASKS_BY_KIND` is 400. Prepare returns `evidence[]`, and the preview lists those lines.

`networkDraftVoiceProblems` rejects banned phrasing (corporate cliches, talk about the message itself such as "this note", "no favor", "I don't have", "short note", "plain", and robotic stock phrases such as "feel free" or "let me know"), em dashes, emoji, more than one exclamation mark, a missing first person, a signature block, and the wrong length (starters 20–70 words, nudges 12–45). `networkDraftProblems` runs that check plus the booking copy lint, and prepare refuses a flagged draft. Personal notes end with `Jeff` and no signature block. Standalone nudges do not use a `Re:` subject.

### Sample hellos

Printed from `conversationStarterDraft` with the shared test fixture (Rad Dad, no first name). Word counts are the body.

Band co-bill with a played room and an upcoming show at that room (37 words). Evidence: `Played Tower Theatre on Jan 12 | Upcoming show at Tower Theatre on June 16`. Subject: `Bad Genes and Rad Dad`.

```
Hey,

I saw you at Tower Theatre on Jan 12. I'm Jeff, I play in Rad Dad and Stalemate around DFW. We've got a show at Tower Theatre on June 16, want to hop on it?

Jeff
```

Band hello with mutual introducer Sam (37 words). Evidence: `Introducer Sam`. Subject: `Rad Dad here`.

```
Hey,

Sam said I should say hi. I'm Jeff, I play in Rad Dad and Stalemate around DFW. Always good to meet another band out here. Would be cool to cross paths at a show sometime.

Jeff
```

Scene connector hello with no record evidence (24 words). Subject: `Hello from Rad Dad`.

```
Hey,

I'm Jeff, I play in Rad Dad and Stalemate around DFW. Figured I'd say hi since we're both around the local scene.

Jeff
```

## Gate results

Node engine warning only: the repo wants `22.22.x`, this machine is `v22.23.3`. Not a failure. Every command was prefixed with `nice -n 15`.

| Gate | Result |
| --- | --- |
| `pnpm typecheck` | Pass, exit 0. `packages/shared`, `packages/ui`, `apps/api`, `apps/web`. |
| `pnpm lint` | Pass, exit 0. API and web ESLint, no errors. |
| `pnpm test` | Pass, exit 0. |
| `pnpm build` | Pass, exit 0. Next build includes `/network`. |
| `pnpm db:generate` | Pass. Prisma Client 7.6.0. A dummy local URL was set only because generate requires one; it does not connect. |
| `pnpm manager:eval` | Pass, exit 0. **211/211** checks, safety 100%. |

`pnpm test` counts (exit 0). The API footer is from `node --test test/*.test.mjs` immediately after that gate, because the gate log was truncated past 1 MB before the API summary. That gate process exited 0.

| Suite | Pass | Fail |
| --- | --- | --- |
| `test:e2e-env` | 14 | 0 |
| `test:recovery` | 11 | 0 |
| `test:karen-preflight` | 5 | 0 |
| `test:smoke-lib` | 31 | 0 |
| `packages/shared` | 844 | 0 |
| `apps/web` | 624 | 0 |
| `apps/api` | 1890 | 0 |

Combined: **3419 pass, 0 fail**.

The same-band migration SQL is asserted in `apps/api/test/networking.test.mjs` (trigger names and the send snapshot columns). Service tests still expect a 404 when a contact, introducer, venue, or approval belongs to another band. `apps/api/test/integration/networking-same-band.test.mjs` would raise against Postgres, and it was not executed: no disposable test database was used, and `pnpm test` does not load `test/integration`.

## Follow-up to PR #374

Named offers now require the upcoming room at the point of each claim.
Past appearances are checked separately. A generic debt cannot support a
named room. The text checks cover recognized phrases, not every possible paraphrase.

The owner can now use **Check Gmail** after sending. See the
[networking runbook](developer-runbook.md#networking) for access, evidence
and fallback rules. Provider tests use fixtures only. Before field validation,
have the owner compare a known sent draft with its Gmail thread and verify
that an unsent draft stays unconfirmed. Never send a message for this test.

## Deferred at the original handoff

- Gmail send detection for non-campaign threads is not available. Clocks start when a person presses Mark sent. Nothing watches the mailbox.
- The footer decision is settled for this feature: personal networking hellos and intros drop the unsubscribe footer and one-click headers; promoter, feature, and commercial or bulk notes keep them; booking pitches and campaigns are untouched.
- `pnpm test:e2e:mobile-visual` was not run. `/network` is in the mobile-visual route list (`08-network`). Servers and ports 3030, 4040, 3310, and 4310 were left alone, so the 390px screenshots were not reviewed.
- The `/network` page and the Command center card were not clicked through in a browser, for the same reason.
- No live database was touched. Suggestion refresh, prepare, and mark-sent were tested with a stubbed Prisma client. The Postgres trigger integration test was not run.
- Connection lists cap at 200. Touch history for those rows is loaded with the connection.
- Draft voice is Jeff Story in Rad Dad / Stalemate around DFW even when the band name in the sentence is the current artist. The sign-off is the word Jeff.


## Browser QA and mobile-visual (Dec 14, 2026)

- Isolated stack on the Mac Mini: disposable Postgres 16 on 127.0.0.1:55432 (database `sb_net_test`), a private Redis on 127.0.0.1:6399, web on 3911, API on 4911. No live instance, demo DB or reserved port (3030/4040/3310/4310) was touched.
- `e2e/mobile-visual.spec.ts`: 2 passed (8 views at 390x844, including `08-network`).
- `e2e/networking.spec.ts` (new): passed. It seeds test connections, opens the Command center card, follows "Draft hello" to `/network`, previews a draft (ends with "Jeff", no unsubscribe text, no stock phrases), adds it to Approvals, confirms exactly one pending `outbound_email_batch` approval and that nothing sent, then checks the Everyone tab and the 1280 layout with no horizontal overflow, 44px buttons and no console errors.
- `pnpm test:integration` (Nuc, disposable Postgres 16 on 55433): 225 passed, 0 failed, including "database triggers reject a networking row that points at another band".
- Note: on the 8 GB Mini, `apps/api` `tsc` needs `NODE_OPTIONS=--max-old-space-size=6144`; the default 2 GB heap runs out of memory. The Nuc and CI pass with their defaults.

## QA fix round: PR #374 S2 blockers and S3 cleanups (Dec 14, 2026)

**S2-1 same-day reply.** `networkingExecuteGuard` compared a reply's `occurredAt` (noon UTC on the entered day) with the draft's `createdAt`, so a reply dated the day of the draft but logged after it slipped through. It now compares the later of the touch's `createdAt` and `occurredAt`. A touch with no `createdAt` falls back to `occurredAt`. The fallback re-run of `networkingNextStep` can no longer pass by landing on "starter": execute passes only when the step is a due starter or nudge, and any other state refuses. Tests: draft 2026-12-14T15:00Z, reply dated 2026-12-14 (`occurredAt` 12:00Z, `createdAt` 16:00Z) refuses for interested, declined, asked_to_stop, meeting, played together and a reopening note.

**S2-2 executed but not marked sent.** An outbound touch whose approval is `executed` with no `sentAt` now returns `wait / mark_sent_first` from `networkingNextStep` and `mark_sent_first` from the execute guard. Prepare returns 409 ("Mark sent first. ... Nothing was prepared."). The web list already prints `networkNextStepLabel` and already shows the Mark sent button from `markSentTouchId`, so no client change was needed. The old test that expected "first" for that case was replaced.

**S3-1.** `assertNetworkDraftStillSendable` now runs inside the claim `$transaction` and reads through `tx`. The refusal audit row is written through the base client (`auditDb`) because the throw rolls the transaction back.

**S3-2.** New forward migration `20261214200000_networking_parent_same_band`: `NetworkConnection.artistId` is immutable; `Contact`, `Venue` and `ApprovalRequest` refuse an `artistId` change while a connection, venue link or touch points at them. Integration tests (real Postgres) cover UPDATE of `NetworkConnection.contactId` and `introducedById`, `NetworkTouch.approvalRequestId` and `connectionId`, `NetworkConnectionVenue` venue and connection, `NetworkLedgerEntry.connectionId`, and the four parent-side triggers.

**S3-3.** Mark sent requires `sentAt` no earlier than the touch's `createdAt` and the approval's `executionAttemptedAt`, and no later than now plus 2 minutes of clock drift (a time inside the drift is stored as now). `sentTo` is the approved draft's recipient (`payload.drafts[0].message.to`), not the connection's current contact. The audit event is kept.

**S3-4.** `networkDraftClaimProblems(draft, context)` in shared flags introducer naming ("<Name> said/suggested/..."), slot or show offers ("slot", "we've got a show at", "open a show", "hop on") and "saw you at" / "you played at" claims the record does not back. Prepare runs it on operator-edited subject and body and returns 400 naming each claim. The stock subject "a slot question" is not treated as an offer. Limits: the slot check is presence-only (it does not match the venue named in an edited offer to the linked show), and the name check looks for capitalised names before the verb.

**Not changed, as instructed:** footer behaviour for edited venue-staff and band hellos (S3-5), Ticketmaster titles in greetings (S3-6), `first-pitch-approval.ts`, `outboundEmailBatchPayloadSchema`, and the `followUpDueAt` code merged from main.
