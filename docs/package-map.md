# Package Map

For documentation by task, start with [`README.md`](README.md). This file maps
the implementation layout rather than repeating setup or product guidance.

## Root

- `package.json`: workspace scripts and baseline metadata
- `pnpm-workspace.yaml`: workspace package globs
- `.env.example`: env inventory template
- `docker-compose.yml`: local PostgreSQL and Redis services
- `docker-compose.app.yml`: one-command local PostgreSQL, Redis, migration,
  seed, API, and web bundle
- `docker-compose.production.yml`: production URL/auth overrides layered onto
  the app bundle
- `Dockerfile.api`, `Dockerfile.web`: production multi-stage images
- `tsconfig.base.json`: shared TypeScript defaults
- `AGENTS.md`: short instructions for AI coding agents (Codex, etc.)
- `prisma.config.ts`: Prisma 7 config (loads `.env`)

## Apps

### `apps/web`

The Next.js operator interface. Current responsibilities:

- Dashboard shell with StoryBoard navigation and approval-attention indicator
- Command bar (`POST /commands/execute`) with structured JSON output
- Venue and contact CRM, booking pipeline, Find shows, market sprints, pitch
  campaigns/replies, tasks, and an Approval Center with append-only provider
  reconciliation history
- Manager OS intake, briefs, conversation, goals/initiatives/decisions, team
  context, reviewed actions, durable accepted-work follow-through, and
  evaluation controls
- Band operations for events/day-of live-run work, songs/setlists, projects, deals,
  invoices, expenses, and settlements
- Weekly summary, **Notifications** (prefs, escalation, **Telegram** link + manual chat id)
- Team / invites (owners), onboarding, activity feed
- Shared API client in `src/lib/api.ts` (uses repo-root `.env` via `next.config.ts`)

### `apps/api`

The NestJS orchestration backend. Current responsibilities:

- REST modules for venues, contacts, booking opportunities, tasks, approvals,
  audit events, commands, weekly summary, dashboard stats, **insights**
- Audit-event read safety in `audit-events/audit-event-projection.ts`, shared by
  Activity and weekly summaries to remove legacy Manager-memory key fields
  without changing immutable stored events
- **Tasks:** artist-scoped prerequisite graph, cycle/date/state preflight,
  serializable completion guards, audit history, and relationship diagnostics
- **Memberships** / invites / onboarding; **auth** (Google OIDC + dev bypass)
- Prisma via **`PrismaService`** (`apps/api/src/prisma/`)
- **`AuditService`** on important actions; approval execution paths
- **Approval lifecycle:** artist/source-key idempotent preparation, tenant-bound
  event and Manager links, compare-and-set approve/reject/execute, and
  `event_logistics_v1` result reconciliation in `src/approvals/`;
  `approval-lifecycle.ts` owns the `approval_lifecycle_v2` executable allowlist
  and tenant-facing work projection, while `approval-reconciliation.ts` owns
  strict `approval_reconciliation_v1` evidence. Pending decisions,
  approved-ready work, fresh one-hour `execution_in_progress` claims,
  unresolved provider outcomes, conclusive history, and approved non-provider
  records remain distinct. A fresh claim is neither attention nor reconcilable;
  an unfinished claim becomes `execution_unknown` at lease expiry. Real Google
  requests have 30-second timeouts and Gmail draft/send approval batches are
  capped at 25. A stale unknown attempted write takes precedence over known
  failed/rejected/expired siblings in Manager receipt projection, while
  rejected/expired receipts expose no reconciliation action. No-effect
  evidence permits a separate newly
  reviewed request; external-effect evidence blocks duplicate work and keeps
  linked Manager follow-through blocked for manual repair
- **Integrations:** adapter registry, Google OAuth, **Telegram** real/mock adapters
- **Workflow automation:** BullMQ jobs (`workflow-automation/`, `queue/`), in-app notifications, email drafts, digests, opt-in **Manager cadence**, **Telegram urgent scan**
- **Manager OS:** tenant snapshots, deterministic briefs/chat, post-show outcome
  review, structured context health, six-area `manager_evidence_v1` operating
  confidence calibration, scheduled decision/outcome learning,
  evidence-ranked commitment follow-through, dependency-aware
  `manager_work_sequence_v1`, goal-to-action `manager_goal_path_v1`, explicit
  minimum/cap/exact `manager_goal_target_v1` assessment, linked task ownership, append-only
  member capacity check-ins, and bounded `manager_team_load_v2` assignment
  proposals, structured `manager_conversation_continuity_v1` follow-ups,
  tenant-bounded `manager_subject_reference_v1` named-record resolution,
  bounded tenant-scoped conversation summaries and recoverable thread history,
  explicit `manager_natural_feedback_v1` immediate-answer verdicts,
  reviewed `manager_context_capture_v1` profile-answer proposals,
  reviewed `manager_task_capture_v1` shared-task proposals,
  reviewed `manager_task_update_v1` existing-task follow-through,
  reviewed `manager_task_assignment_v1` direct ownership changes,
  reviewed `manager_project_capture_v1` project-plus-plan creation,
  reviewed `manager_event_capture_v1` timezone-safe event/initial-lineup creation,
  reviewed `manager_event_availability_v1` one-member event responses,
  relational `manager_follow_through_v1` receipts, reload reconciliation, and
  linked-work destinations (`manager-follow-through.ts`), current memory-aware
  conversation projection (`manager-conversation-visibility.ts`) with durable
  `team`/`owner_only` message visibility, exact source-turn binding,
  feedback-write reauthorization, and fail-closed legacy rows, complete-input
  `manager_memory_capture_v3` classification, owner-and-setting-gated full
  context with non-owner turn/recommendation projection and sanitized
  authoritative-target receipts whose mutation/reconciliation capabilities are
  server-projected, owner-only history/learning filtering, and always-redacted
  shared briefs,
  deterministic `event_logistics_v1` approval-preparation recommendations for
  eligible confirmed gigs (provider execution remains in Approvals),
  owner-only `manager_recommendation_eval_review_v1` finished-advice triage,
  per-operator `manager_response_review_v1` answer-review queues,
  owner-only `manager_response_eval_review_v1` release-example triage,
  conversation-to-decision drafts,
  timezone-safe/idempotent brief scheduling, response-quality policy,
  readiness-bound event/project action proposals, provider-context sensitivity
  projection, profile-over-memory source precedence, knowledge freshness and
  conflict projection, explicit review-before-save conversational memory,
  novice-safe code-owned business coaching, evidence-reconciled goal measurement, global
  explainable pressure ranking, exact-message feedback,
  deterministic/provider presentation adaptation through
  `manager_response_adaptation_v1`, and owner-reviewed response release gates
  in `src/manager/`
- **Band operations:** tenant-safe events, editable custom run-of-show
  checkpoints, availability, readiness/day-of projections, practical
  song/setlist editing with shared `setlist_summary_v1` timing truth,
  `ops_next_action_v1` next-step links on existing workspaces,
  `ops_show_control_v1` action-first Band operations show-control posture
  (one primary navigate-only action followed by compact evidence cards),
  `ops_live_run_v1` day-of live-run projection and recorded set cursor,
  source-keyed Calendar/Drive approval planning in `event-logistics.ts`,
  projects, deal documents, invoices, expenses, and settlements in
  `src/operations/` (invoice balances stay payment-derived; voided invoices and
  finalized settlement expenses fail closed). Booking apply-terms uses
  `booking_terms_apply_v1` so null analysis cannot wipe recorded fees.
- **Telegram registration:** `telegram-registration.service.ts`, `telegram-webhook.controller.ts` (`POST /integrations/telegram/webhook`), token issuance on `POST /workflow/telegram/registration-token`
- **Stripe inbound webhook:** `POST /integrations/stripe/webhook` verifies `Stripe-Signature` with `STRIPE_WEBHOOK_SECRET` (fail closed if unset), then claims the `evt_` id on `StripeWebhookEvent`. Claim, handler work, `appliedAt`, and `completed` commit in one serializable transaction that holds a `FOR UPDATE NOWAIT` row lock so an expired lease cannot start a second handler while the owner is still running. `appliedAt` is written under the current `leaseOwner` before the handler runs; a persist failure rolls the handler back. Unauthenticated raw-body capture is capped. In-flight unfinished claims return 503 so Stripe keeps retrying. Abandoned unlocked unapplied processing claims can be reclaimed after the lease expires. Intake only — does not apply invoice payments.
- Global **`CsrfOriginGuard`** (OAuth + Telegram/Stripe webhook paths excluded for POST)

Further responsibilities remain product-driven (more adapters, richer tests, etc.).

**Validation:** venue and contact PATCH bodies use strict Zod schemas
(`venue-patch.schema.ts`, `contact-patch.schema.ts`). Commands use
`execute-command.schema.ts` for `POST /commands/execute`.
`approvalReconciliationInputSchema` rejects unknown fields, incomplete
evidence, invalid timestamps/UUIDs, and credential-shaped values before an
Approval reconciliation write.

## Packages

### `packages/shared`

Cross-app domain contracts, validation schemas, and shared types (including **workflow notify prefs**, **Telegram notify** Zod schemas, **`catalog-import.ts`** for Vault/Show Night song-library planning, **`ops-next-action.ts`** (`ops_next_action_v1`), **`ops-show-control.ts`** (`ops_show_control_v1`), **`ops-live-run.ts`** (`ops_live_run_v1`), **`operator-href.ts`** (credential-free http(s) operator links), and **`operator-api-error.ts`**). **`pnpm test`** runs `build` + `node:test` on `test/*.mjs`.

### `packages/ui`

Reusable React UI components intended for the web app.

## Prisma

`prisma/schema.prisma` defines the PostgreSQL model. Notable models include
**`Operator`**, **`Artist`**, **`ArtistMembership`**, manager runs/messages and
**`ManagerMessageFeedback`**, reviewable **`ManagerDecision`** outcomes,
**`WorkflowNotification`**,
**`TelegramUrgentDedupe`**, **`TelegramRegistrationToken`**, and append-only
**`ApprovalReconciliation`** evidence.
`ApprovalRequest` may link a `BandEvent` and `ManagerRecommendation`; its
artist-scoped nullable `sourceKey` makes event-logistics preparation idempotent.
Reconciliation uses a composite Approval/artist relation, artist-scoped
idempotency, and one terminal conclusion without mutating that request.

Generated client is under `apps/api/src/generated/prisma/` (**gitignored**); run **`pnpm db:generate`** after clone or schema change.

## Scripts

- `scripts/preflight.mjs` — infra smoke
- `scripts/audit-artist-references.mjs` — read-only tenant relationship
  diagnostic, including `ApprovalReconciliation → ApprovalRequest`
- `scripts/prepare-test-database.mjs` / `scripts/reset-test-database.mjs` —
  explicit disposable-database migration and reset; never fall back to the app DB
- `scripts/backup-database.mjs` / `scripts/restore-database.mjs` — private
  backup and empty-target restore drill (`pnpm db:backup`, `pnpm db:restore:drill`)
- `scripts/test/database-recovery.test.mjs` — recovery fencing (`pnpm test:recovery`, also part of `pnpm test`)
- `scripts/check-pilot-worker.mjs` — live-stack worker proof (`pnpm test:pilot-worker`; needs a running API)
- `scripts/run-e2e.mjs` — orchestrates the mock-provider browser environment
- `scripts/run-manager-evals.mjs` — versioned offline Manager safety/usefulness gate (`manager_evals_v45`)
- `scripts/import-catalog.mjs` — local Vault/Show Night catalog import (`pnpm catalog:import -- --source ./app_api.json` previews a local file)

## Tests

- **`packages/shared/test/`** — Node test runner for shared schemas and derived
  policies, including setlist timing, catalog import planning, and Telegram helpers
- **`apps/api/test/`** — compiled API regressions (the API package **`test`** script runs **`nest build`** first, then `node --test`)
- **`apps/api/test/approval-lifecycle.test.mjs`** and
  **`approval-lifecycle-callers.test.mjs`** — shared stage/partition policy and
  caller stitching
- **`apps/api/test/approval-reconciliation.test.mjs`** — strict evidence,
  idempotency, tenant/state boundaries, immutable Approval behavior, and
  Manager wording
- **`apps/api/test/task-audit-atomicity.test.mjs`** — focused transaction/audit
  rollback and duplicate-completion regression coverage
- **`apps/api/test/manager-follow-through.test.mjs`** — relational receipts,
  reload reconciliation, visibility, provider-state quarantine, and reviewed
  closure coverage
- **`apps/api/test/manager-message-privacy.test.mjs`** — durable owner-only
  message persistence/backfill expectations, provider-fallback privacy, hidden
  feedback authorization, and team-visible continuity coverage
- **`apps/api/test/private-recommendation-history.test.mjs`** — shared
  reasoning and member-learning exclusion plus navigation-only receipt
  capabilities for owner-private recommendations
- **`apps/api/test/memory-privacy.test.mjs`** — complete-input credential
  rejection, opaque fact keys, and legacy audit-key read projection coverage
- **`apps/api/test/integration/`** — opt-in Postgres workflows using only
  `STORYBOARD_TEST_DATABASE_URL`, including one-terminal concurrency, composite
  ownership, role capabilities, and safe campaign replacement
- **`apps/web/e2e/`** — production-build Playwright journeys with mock providers,
  including append-only stale-logistics reconciliation and live-attention
  clearing

## Tooling docs

- `.cursor/rules/storyboard.mdc`: project principles (Cursor; `alwaysApply`)
- `.cursor/plans/storyboard-master-plan.md`: historical roadmap (prefer README + **docs/codex-handoff.md** for “what exists now”)
- **`docs/codex-handoff.md`**: handoff for Codex or any agent

## Import Boundaries

- `apps/web` may import from `packages/shared` and `packages/ui`
- `apps/api` may import from `packages/shared`
- `packages/shared` must not depend on app packages
- `packages/ui` should remain presentation-focused and not depend on API code
