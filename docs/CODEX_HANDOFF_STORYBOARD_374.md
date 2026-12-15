# Codex handoff: StoryBoard PR #374 (networking intel)

Branch: `grok/networking-intel-1214`. PR: https://github.com/rupret007/StoryBoard/pull/374. Do not merge without Karen's re-review. Nothing here auto-sends; every message is a draft in Approvals.

## Continuation after 9949f6ca

Use the latest PR head and [Quality runs](https://github.com/rupret007/StoryBoard/pull/374/checks).
The original checklist and counts below are historical. S3-4 now checks the
specific linked room in each recognized offer and the dated room in played
claims. For Gmail, an owner can check one executed networking touch in
**Network → Everyone**. See the [runbook](developer-runbook.md#networking).
No background sync, extra scopes or automatic mail. The provider tests use
fixtures. A live Google acceptance check is still separate.

Keep the Nuc integration log and disposable cluster status separate from
hosted integration results. The Mini test cluster was stopped when checked.
Keep the existing greetings and footer policy pending Jeff's decisions.
Review requests and gate results belong on the PR with the exact commit.

## Karen's findings (FAILED at a50c3e0b)

| ID | Finding | Status | Commit |
| --- | --- | --- | --- |
| S2-1 | Stale-draft re-check misses a reply logged the same day as the draft (reply occurredAt is noon UTC on the entered date). | Fixed: guard compares the reply's createdAt (max of createdAt and occurredAt) with the draft time. Test: draft 2026-12-14T15:00Z, interested reply dated 2026-12-14, guard refuses. The fallback cannot reset to "starter" and let execute pass. | `9fe10211` |
| S2-2 | Executed outbound touch with no sentAt did not block a new draft or count as a send. | Fixed: fail closed. Both `networkingNextStep` and `networkingExecuteGuard` return a wait state ("Mark sent first"). Prepare returns 409. Old test replaced. | `9fe10211` |
| S3-1 | Execute guard ran outside the claim $transaction. | Fixed: guard runs inside the transaction and reads through tx. The refusal audit row is written through the base client because the throw rolls the transaction back. | `e10a58dd` |
| S3-2 | No tests for UPDATE of FKs across bands; no parent-side checks. | Fixed: integration tests for UPDATE of contactId, introducedById, approvalRequestId, venue and ledger links. New migration `20261214200000_networking_parent_same_band` makes a connection's artistId immutable and refuses an artistId change on Contact, Venue or ApprovalRequest while network rows link to them. | `ad4eafcb` |
| S3-3 | Mark sent time and recipient. | Fixed: sentAt must be >= touch creation and >= approval execute time, and <= now (2 minute tolerance, stored as now). sentTo comes from the approved draft's recipient. Audit event kept. | `43706d38` |
| S3-4 | Edited subject or body skipped the evidence check. | Fixed: `networkDraftClaimProblems` flags unsupported introducer, slot/show and "saw you at" claims; prepare returns 400. | `aaf286a5` (shared), `43706d38` (API wiring) |
| S3-5 | Venue-staff and band hellos have no footer even when edited. | Not changed on purpose. Jeff to decide. | none |
| S3-6 | Ticketmaster titles in greetings. | Not changed on purpose. | none |

The main merge (`d2ba0e46`, followUpDueAt backfill) is in via `bed1caa6`, clean. The followUpDueAt, `first-pitch-approval.ts` and `outboundEmailBatchPayloadSchema` code was not touched.

## Head and CI

- Head: `ad4eafcb14b930914ce312660985252efe0413ac`.
- GitHub CI at that head: all 7 checks passed (static, unit, integration, e2e, evals, container-smoke, verify). PR was MERGEABLE.
- Nuc (Node 22.23.3): `pnpm typecheck`, `pnpm lint` pass; `pnpm test` passes (shared 873, web 628, api 1905, 0 failing).
- Nuc integration run (`pnpm test:integration`, throwaway Postgres 16 on 127.0.0.1:55433) was still running when work stopped. Its result is unconfirmed locally; CI integration passed.

## What is left

1. Confirm the Nuc integration result: `grep -E '^# (tests|pass|fail)' /tmp/integ.log` on the Nuc WSL.
2. Karen re-review of ad4eafcb (S2-1, S2-2, S3-1..S3-4).
3. Known limit of S3-4: the claim check only confirms that some slot or show exists on the record. An edited offer naming a different venue than the linked show passes.
4. Not run after this round: `pnpm manager:eval`, mobile-visual and `e2e/networking.spec.ts` (CI e2e passed on the earlier head and the new head).
5. Gmail send detection for networking threads is still deferred; "Mark sent" is the way for now.
6. Clean up throwaway DBs (see below).

## Commands

```bash
# Node 22.22.x and pnpm 10.32.0 (the Mini needs NODE_OPTIONS=--max-old-space-size=6144 for apps/api tsc)
pnpm install --frozen-lockfile
DATABASE_URL=postgresql://x@127.0.0.1:1/none_test pnpm db:generate
pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm manager:eval
# integration, throwaway Postgres only (database name must contain "test")
unset DATABASE_URL DIRECT_DATABASE_URL
export STORYBOARD_TEST_DATABASE_URL=postgresql://sbtest@127.0.0.1:55433/sb_net_test NODE_ENV=test TZ=UTC SESSION_SECRET=local-integration-session-secret-xyz
pnpm test:integration
# browser, isolated ports (never 3030/4040/3310/4310)
E2E_WEB_URL=http://127.0.0.1:3911 E2E_API_URL=http://127.0.0.1:4911 node scripts/run-e2e.mjs e2e/networking.spec.ts e2e/mobile-visual.spec.ts
gh pr checks 374 -R rupret007/StoryBoard
```

## Throwaway resources (remove when done)

- Nuc WSL: Postgres 16 data `~/GrokBot-scratch/pgdata` (port 55433), binaries `~/GrokBot-scratch/pgbin`. Stop with `pg_ctl -D ~/GrokBot-scratch/pgdata stop -m fast`.
- Mini: Postgres 16 data `~/GrokBot-scratch/pg-net-test` (port 55432), started again for this round. Stop with `pg_ctl -D ~/GrokBot-scratch/pg-net-test stop -m fast`.
- Worktrees: `~/GrokBot-scratch/sb-networking` on the Mini and on the Nuc WSL. Logs: `~/GrokBot-scratch/netlogs`.

## Open questions for Jeff

1. **Voice of the 3 hellos.** Are these right? 
   - Co-bill: "I saw you at Tower Theatre on Jan 12. I'm Jeff, I play in Rad Dad and Stalemate around DFW. We've got a show at Tower Theatre on June 16, want to hop on it?"
   - Introducer: "Sam said I should say hi. I'm Jeff, I play in Rad Dad and Stalemate around DFW. Always good to meet another band out here. Would be cool to cross paths at a show sometime."
   - Scene, no evidence: "I'm Jeff, I play in Rad Dad and Stalemate around DFW. Figured I'd say hi since we're both around the local scene."
   All are signed just "Jeff" with no footer.
2. **Footer on edited venue-staff and band notes (S3-5).** The footer is dropped for band, venue-staff and scene hellos even if the operator edits the text into something commercial. Should an edit that adds an ask or a pitch bring the footer back?
