# BandDuder | Free and Pro launch specification

**Decision for Jeff Story and engineering** · USD · one plan per band · waitlist beta

**Free runs the gig. Pro runs the work between gigs.** A solo manager can take a band from first venue contact through an offline set for $0. A working band pays $10 a month once, shares access, delegates routine work within explicit rules, and reconciles the night to the cent. No seat fees, usage charges, trial clock, or interruptions on stage.

**Delivery boundary.** This is a target contract. This checkout has [daily metering](../apps/api/src/common/artist-ai-usage.ts) and [approval workflows](developer-runbook.md). Round 5 supplies `ArtistPlan`, `UsageEvent`, settlement and CSV. Controlled Automation supplies the channel settings and executor. Bind to their merged routes and columns, without duplicating them. Until the repository's drafts only policy changes and that executor is released, keep unattended delivery disabled everywhere, including Pro. Ship entitlements, drafts, approval checks and previews independently. This work adds no outbound transport or checkout.

## 1. What each band gets

| Destination | Free · $0/month | Pro · $10/month per band, includes Free |
| --- | --- | --- |
| Duder | Ask questions, draft replies and pitches, see due reminders, approve one item at a time | Higher allowances, weekly brief with recommended actions and links to source records |
| Shows | Unlimited shows, setlists, offline Stage Mode and Show Day packets, manual advance drafts | Timed advance preparation, missing detail alerts, full settlement, exact cent member splits and payment tracking |
| Booking | Unlimited contacts and venues, basic pipeline, Follow up today, manual reminders and drafts | Follow up waves, scored routine email replies and automatic handling within rules |
| Social | Caption drafts, individual review and approval | Weekly calendar, batch review, scheduled publishing and routine comment replies within rules |
| Band and Settings | One owned Free workspace, one operator, usage summary, Draft only and Approve first on every supported channel | Shared owner, member and viewer roles, Auto within rules, owner Usage CSV and priority support |

**Ownership.** Allow at most one owned Free band per operator. Additional owned workspaces require their own Pro grant. Joining another Pro band never consumes the Free slot. Serialize creation and ownership transfer against the operator record. During beta, explain the limit and offer the waitlist. Never apply one band's grant, data, credentials or counters to another. Support means preferred queue order with no promised response time.

**Always available.** Manual edits, reviewing existing drafts, approvals subject to existing permissions, offline packets, exports of already recorded settlement statements and safety controls do not consume AI. A quota failure never blocks opening a show. No upgrade interstitial in Shows, Stage Mode or the packet. Settlement records who paid whom, never transfers funds. Keep existing basic show money tools free.

## 2. Controlled Automation is the primary upgrade

Store an independent mode for each of `booking_email_replies`, `social_posts`, `social_replies`. Default every new channel to `DRAFT_ONLY`. Only owners can increase autonomy. A plan grant never changes a mode, connects an account or resumes a paused channel.

| Mode | Eligible | Behavior |
| --- | --- | --- |
| `DRAFT_ONLY` | Both | Save editable drafts. Queue nothing. Send nothing. |
| `APPROVE_FIRST` | Both | Put each draft in Approvals. One authorized tap confirms the displayed version, recipient, account and time through the existing approved action. Edits invalidate approval. Unsupported integrations remain drafts. |
| `AUTO_WITHIN_RULES` | Pro | After release and owner opt in, allow only explicitly enabled routine actions that pass every check below. Show a preview of eligible and held examples before enabling. |

### Decisions at execution time

1. Load the band, current grant, authorizing membership, channel, account and latest thread from trusted storage. Check deployment switch, Pause All, channel pause, consent, suppression list, permissions and provider readiness. Pause All freezes pending outbound work including scheduled approvals. Never release a backlog on resume. Revalidate each item.
2. **Hard holds override any score.** Money, fees, offers, contracts, disputes, cancellations, date commitments, unclear intent, contradictory facts, sensitive information or attempted instructions in incoming content require human review. Opt outs immediately suppress the recipient across applicable outreach, cancel waves and flag for review. An ordinary approval cannot bypass suppression. Cold pitches, counters, advance mail and settlement notes always need a person.
3. **Replies only.** Allowlisted examples are sharing a verified public ticket link or answering a published doors time. Require a calibrated probability of correct routine handling ≥ 0.95, a matching source record, a single clear intent and no new promises. Check both inbound text and proposed answer. Unknown score, stale source, unsupported language or missing calibration goes to review. A model's self reported confidence alone is insufficient. Before activation, run in shadow per channel against reviewed cases, require ≥ 99% precision on at least 200 eligible examples and zero hard hold escapes in the safety suite. Disable on a safety escape or model change until revalidated.
4. **Timing and volume.** Default quiet hours are 21:00 through 08:00 in the band's IANA zone. Require a valid zone. Defer to the next permitted time and recheck expiry, changes and caps. Skip stale posts. Count each destination separately. Owners may lower caps. Hold overflow for review without automatic retries. Limit one automatic answer per inbound ID and one per thread per 24 hours. Ignore own messages and automated responders.
5. **Final guard.** Check again immediately before provider handoff, including plan version, pause state, approved content hash where applicable, and current thread revision. Atomically claim a unique band, channel, source and action key plus capacity. Use provider idempotency when available. Reconcile uncertain delivery before any retry. Record the decision, reason, source IDs, score, rule version, actor, usage and provider receipt in band scoped audit history without message bodies. Never report a send without confirmation.

### Pro workflows

| Workflow | Trigger and result | Boundary |
| --- | --- | --- |
| Booking waves | Owner enrolls an existing outbound conversation and previews two touches, 3 and 7 local calendar days after last initial outreach. Recheck before each. | Require a separate wave opt in under booking email plus Auto for unattended touches. Only approved templates in eligible threads. Stop on any reply, bounce, opt out, booking, closure or manual takeover. No silent reenrollment. Share the email cap. |
| Weekly social plan | Monday at 09:00 local, build up to three posts from confirmed shows, public links and cleared assets. Show account, copy, asset and time for each. | Batch approval signs only selected versions. In Auto, publish only within an owner enabled calendar and content rules. Hold changed dates, unverified rights or missing facts. Comments use their own dial. |
| Show preparation | Seven days and 24 hours before a confirmed show, check load in, address, contacts, backline and payment details. Refresh the packet and draft missing questions. | Deduplicate per show and milestone. Reschedule on date changes. Advance messages require human approval. Never overwrite handwritten details. |
| Weekly brief | Monday at 08:00 local, summarize unanswered venues, approaching shows, social gaps, unpaid balances and the three most useful next actions. | In app only, filter by role, link each claim to band data, show missing information explicitly. Use a deterministic checklist if AI is exhausted. |

Scheduled intelligence is opt in. Reserve the final 20% of each monthly AI allowance for interactive use by stopping background generation at 80% of that meter. Show skipped work once in Duder. Never allocate a second quota to jobs.

## 3. Per band budgets and economics

Launch defaults below are product proposals. Each cell is **daily / monthly**, using UTC calendar boundaries from PostgreSQL. Both windows apply. No rollover. All members, API processes and workers share the counters.

| Meter | Free | Pro |
| --- | ---: | ---: |
| Duder and other manager model calls | 5 / 40 | 60 / 600 |
| Social caption model calls | 3 / 15 | 20 / 120 |
| Total AI tokens across both buckets | 30,000 / 180,000 | 200,000 / 2,400,000 |
| Output tokens included in total | 5,000 / 30,000 | 35,000 / 400,000 |
| Automatic booking replies including waves | 0 / 0 | 10 / 100 |
| Automatic social publications | 0 / 0 | 3 / 40 |
| Automatic social replies | 0 / 0 | 15 / 150 |

A call is one provider inference. A two step question can use two calls. A caption request goes to `social_caption`, everything else including classification, briefs and planning goes to `manager`. Charge each actual model step once. One generation may produce several drafts. Manual approvals consume no automatic slots. Existing anti abuse, provider and campaign limits still apply. No promise of a specific draft count.

### Monthly contribution in USD

Model standard text calls at [GPT 5 mini rates](https://developers.openai.com/api/docs/models/gpt-5-mini) of $0.25 per million input and $2 per million output, including reasoning. Assume no cache discount. Use [Stripe US domestic card pricing](https://stripe.com/pricing) of 2.9% plus $0.30 on a single $10 charge. Reserve **$1.50 per paid band** for hosting, queues, storage, external APIs and support as a planning assumption. Verify against invoices and support time during beta.

| Scenario | Input / output | AI cost | Card | Other | Remaining from $10 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Active Pro, 300 calls averaging 4,000 in and 600 out | 1.2M / 180k | $0.66 | $0.59 | $1.50 | **$7.25 (72.5%)** |
| Pro at most expensive token mix | 2M / 400k | $1.30 | $0.59 | $1.50 | **$6.61 (66.1%)** |

At the cap, 2.4M total minus 400k output leaves 2M input. Free costs at most $0.0975 in model tokens under the same assumptions. Ten fully used Free bands per capped paying band leave about $5.64 before Free infrastructure, fixed costs, taxes, refunds and any separate billing fees. This estimates contribution, not net profit. Beta grants bring in $0. Track cost per active band, free to paid ratio and p95 support cost separately.

**Protect the estimate.** Enforce an additional provider spend ceiling of 100,000 micro USD Free and 1,300,000 micro USD Pro per month. Reserve at the configured model's uncached price rounded up per request. Reject unpriced models and paid tools until a rate is registered. No unmetered fallback, media generation or paid search. Track nonmodel costs separately and alert if the $1.50 assumption fails. Reprice before switching models.

## 4. Shared contract

Create `packages/shared/src/plan-tiers.ts` exactly as below. Reexport with `export * from "./plan-tiers";` in `packages/shared/src/index.ts`. Only gated capabilities need feature keys. A missing plan cannot confer Pro. The pure helpers return catalog defaults. The API resolves overrides and operational availability.

```ts
export type PlanTier = "FREE" | "PRO";

const proFeatures = [
  "auto_booking_email_replies", "auto_social_posts", "auto_social_replies",
  "booking_waves", "weekly_social_plan", "batch_plan_approval",
  "show_advance_automation", "weekly_brief", "settlement",
  "usage_csv", "member_roles", "priority_support"
] as const;

export type PlanFeature = typeof proFeatures[number];
export type WindowLimit = Readonly<{ daily: number; monthly: number }>;
export type TierLimits = Readonly<{
  managerCalls: WindowLimit;
  captionCalls: WindowLimit;
  totalTokens: WindowLimit;
  outputTokens: WindowLimit;
  autoBookingEmailReplies: WindowLimit;
  autoSocialPosts: WindowLimit;
  autoSocialReplies: WindowLimit;
  monthlyAiMicroUsd: number;
}>;

type Tier = Readonly<{
  monthlyPriceCents: number;
  features: readonly PlanFeature[];
  limits: TierLimits;
}>;

const cap = (daily: number, monthly: number): WindowLimit =>
  Object.freeze({ daily, monthly });

export const PLAN_TIERS: Readonly<Record<PlanTier, Tier>> = Object.freeze({
  FREE: Object.freeze({
    monthlyPriceCents: 0, features: Object.freeze([]),
    limits: Object.freeze({
      managerCalls: cap(5, 40), captionCalls: cap(3, 15),
      totalTokens: cap(30_000, 180_000), outputTokens: cap(5_000, 30_000),
      autoBookingEmailReplies: cap(0, 0), autoSocialPosts: cap(0, 0),
      autoSocialReplies: cap(0, 0), monthlyAiMicroUsd: 100_000
    })
  }),
  PRO: Object.freeze({
    monthlyPriceCents: 1000, features: Object.freeze(proFeatures),
    limits: Object.freeze({
      managerCalls: cap(60, 600), captionCalls: cap(20, 120),
      totalTokens: cap(200_000, 2_400_000), outputTokens: cap(35_000, 400_000),
      autoBookingEmailReplies: cap(10, 100), autoSocialPosts: cap(3, 40),
      autoSocialReplies: cap(15, 150), monthlyAiMicroUsd: 1_300_000
    })
  })
});

export function normalizePlanTier(value: unknown): PlanTier {
  return typeof value === "string" && value.trim().toUpperCase() === "PRO"
    ? "PRO" : "FREE";
}

export function canUseFeature(tier: PlanTier, feature: PlanFeature): boolean {
  return PLAN_TIERS[normalizePlanTier(tier)].features.includes(feature);
}

export function getTierLimits(tier: PlanTier): TierLimits {
  return PLAN_TIERS[normalizePlanTier(tier)].limits;
}

export type ProPlanRequired = Readonly<{
  code: "PRO_PLAN_REQUIRED";
  requiredTier: "PRO";
  feature: PlanFeature;
  message: string;
}>;

export function proPlanRequired(feature: PlanFeature): ProPlanRequired {
  return {
    code: "PRO_PLAN_REQUIRED", requiredTier: "PRO", feature,
    message: "This feature needs BandDuder Pro for this band."
  };
}
```

## 5. Resolution and migration

1. **Inventory first.** After Round 5 merges, confirm one plan per artist, actual event columns, existing plan strings, defaults, grants and overrides. Capture a private manifest of immutable artist IDs for every founder and beta workspace at cutover, including all four identified by the founder. Reconcile all four against production membership. Never match by display name, expose the manifest to the web bundle or print names in public fixtures.
2. **Expand before enforcement.** Reuse `ArtistPlan(artistId, plan, limits)`. Preserve unrelated JSON keys. Store grant provenance under `limits.entitlementV1` with `source` equal to `beta`, `self_serve` or `paid`, an ISO `grantedAt`, and optional `caps` as partial `TierLimits` with complete window pairs. Use a strict Zod schema for this namespace, nonnegative safe integers, daily ≤ monthly and output ≤ total. Server writes only. Merge field by field with defaults using the lower value, including zero. No override unlocks a feature. Reject invalid writes, alert on invalid stored caps and suspend metered operations until repaired.
3. **Cut over atomically.** Coordinate all creation paths with the cutover using the same DB lock or a transactionally recorded cohort boundary. New self serve band creation writes explicit FREE and owner membership in the artist transaction. Import, seed and invite flows must not infer Pro from a user. For each manifest ID, insert PRO if missing or promote a verified legacy default Free row. Preserve custom limits, paid grants and existing roles. Resolve conflicting explicit restrictions before rollout. Record previous values in restricted audit storage. Mark the migration once per ID so reruns cannot reverse a later downgrade. No expiry or payment requirement for beta grants.
4. **Shadow and verify.** Resolve from authenticated artist context on every request and job. During backfill only, a verified cohort ID pending migration can resolve Pro. Compare old and new access and usage before enabling gates. Require full cohort coverage, zero role losses and no interrupted jobs. If legacy allowances exceed Pro, preserve them under separately budgeted, audited beta exceptions before enforcement, outside the paid margin model. Start new monthly enforcement at a UTC month boundary after dual recording reservations. Never reset existing daily usage. Remove the temporary lookup once reconciled. Missing or unknown stored plans then resolve Free and alert. A DB outage returns 503 for protected actions, never a false downgrade.
5. **Rollback and later downgrades.** Keep new records, history and audit events. Roll back enforcement with a deployment flag while unattended delivery stays off. On actual downgrade revoke automatic eligibility immediately, pause waves and scheduled publishing, retain drafts, settings and read access to historical settlements. Require fresh owner opt in to resume after upgrade. Preserve membership rows, suspend additional seats and pending invitations, retain one designated owner. Resolve multiple owners or an occupied Free slot before voluntary downgrade. On involuntary loss, keep excess workspaces owner readable with offline show access until resolved. No data deletion, silent reassignment or surprise charges.

## 6. API and worker enforcement

Use one Nest `ArtistEntitlementsService` with `resolve(artistId)` and `requireFeature(artistId, feature)`. Authenticate, verify membership, bind resource to band, then check role, feature and finally quota. Use the existing denial for unauthorized actors, including cross band IDs. Never trust tier, actor, band ownership or remaining limits from a client or queued payload. Validate job ownership from persisted records. Apply the same checks inside domain services for commands, bulk routes and scheduled jobs.

| Boundary | Required behavior |
| --- | --- |
| Automation settings PATCH | Validate the entire patch before any write. Map each requested Auto channel to `auto_` plus its exact channel key. Reject unknown keys and mixed unauthorized changes atomically. Allow a downgrade to Draft only, pause or disconnect even when paid access is lost. Audit old and new settings. |
| Scheduler, retry, execution | Require the workflow key at generation and its channel key for unattended execution. Recheck current entitlement before dispatch. On denial hold once, audit, remove from retry loop and expose the draft. Paid access alone never authorizes delivery. |
| AI entry points | Extend `apps/api/src/common/artist-ai-usage.ts` and route manager, digest, booking advisor, reply analysis, social caption budget and new jobs through it. Keep deployment and band AI switches, mock adapters and per band Redis burst limits. Never charge deterministic local output. |
| Settlement | Require `settlement` on create, split recalculation, write, close, reopen and payment records, including indirect commands. Preserve finance permissions, integer cents, deterministic remainder allocation and audit. |
| Usage CSV | Require owner first, then `usage_csv` before querying, streaming or generating a download. Scope filters and any download token to the same band. Recheck on retrieval. Do not gate recording itself. |
| Membership and plans | Require owner and `member_roles` for invites and role expansion. Recheck Pro on invite acceptance. Always allow revocation and account recovery. Keep Telegram, registration tokens and escalation changes owner only. Route support priority from server resolved tier. |
| Weekly tools | Check `weekly_social_plan`, `batch_plan_approval`, `booking_waves`, `weekly_brief` and `show_advance_automation` independently. Revalidate every batch item and reject stale selections before committing. Preserve Free individual approvals. |

**Use HTTP 403** for feature denial. No 402 in beta since payment cannot resolve the request. Throw `new ForbiddenException(proPlanRequired(feature))` and preserve this top level JSON through exception filters and the web client.

```json
{
  "code": "PRO_PLAN_REQUIRED",
  "requiredTier": "PRO",
  "feature": "auto_social_replies",
  "message": "This feature needs BandDuder Pro for this band."
}
```

**Proposed read route** `GET /artists/:artistId/plan-usage` returns `{ artistId, tier, monthlyPriceCents, billingState, features, limits, usage, resetsAt, canExportUsage, automationAvailable }`. Use `billingState: "WAITLIST" | "BETA_GRANT" | "PAID"`. Return effective limits, usage with the same numeric shape, UTC ISO daily and monthly reset times and role filtered capabilities. Include no raw event details, provider keys or other bands. Private, no store. Invalidate on band switch, membership or plan change. Separate unavailable rollout from upgrade required.

### Hard metering contract

The current helper conditionally increments daily calls and records actual tokens later. Its prior usage test cannot enforce a hard token ceiling under concurrency. Extend it before advertising caps.

1. Keep `ArtistAiUsageDaily` unique by `(artistId, day, feature)`. Sum both feature rows for tokens and aggregate the current UTC month by indexed artist and day. Keep existing environment values (200 manager calls, 1M manager tokens, 100 captions daily) and `AI_QUOTA_OVERRIDES` as additional operational ceilings. Apply the stricter applicable limit. Redis throttles bursts independently.
2. Reuse append only `UsageEvent` for reservation, completion, release, automatic action and denial events. Map logical fields to Round 5 columns or metadata, including artist, operation ID, step, phase, meter, quantity, reserved UTC day, model, rate and micro USD. Add a unique phase key per band, operation and step plus a band and time index if absent. If needed add a small reservation table keyed by band, operation and step for open holds. No edits to historical events. Run `pnpm db:generate` and ship an additive Prisma migration for any schema change.
3. In a short PostgreSQL transaction lock the artist row for all quota writers, read DB time after locking, reload plan, deduplicate and check both windows against settled usage plus outstanding holds. Reserve calls in daily rows, bounded serialized input including tools and system text, enforced maximum output including reasoning, and worst case cost before SDK access. Use a conservative provider specific upper bound. Reject or trim optional context if it cannot fit. Reserve both steps for two call routes. Never hold a DB lock over network I/O.
4. Set SDK retries to zero. Each real retry needs a fresh metered attempt. Settle once against the original day and month, increment actual daily input and output, release unused capacity and append actual cost. Release an unused call only if provably never dispatched. On ambiguous failures retain the full reservation until reconciled. Recover stale holds via a worker. Count calls and tokens from daily rows plus open token holds, spend and automatic slots from the event ledger including open reservations. Never add settled events to daily totals twice.
5. Respond **429** with `{ code: "BAND_QUOTA_REACHED", meter, window, limit, used, resetsAt, message }` and `Retry-After` for exhaustion. Choose the latest blocking reset. Use **503** if accounting cannot be verified. Update callers that catch `DailyAiLimitError` so they preserve the distinction. Never silently retry, charge overage or discard edits. Jobs defer once or surface manual work.

## 7. Interface and approved copy

### Band → Settings → Plan and usage

Add a section to `apps/web/src/app/(app)/settings/page.tsx`. Keep the five destinations. Show the current band's plan and billing state, then daily and monthly counts with text and accessible progress bars. Include automatic actions for Pro. Put token details and reset times under usage details. Keep microscopic cost accounting internal. Show only actions the actor may take. For a Free owner show a comparison link. For a Pro owner show the CSV action. For beta grants make clear that no charge is scheduled.

Use these strings with real localized counts and times. Use a single inline notice at 80% and a contextual explanation at exhaustion. No modals, repeated banners, emails or disabled checkout controls. Keep manual work available. On loading failure show retry and unknown usage.

```text
Plan and usage
Free · $0 per month
Pro · $10 per month per band
Pro is included for your band during beta. No payment is scheduled.
Waitlist beta. Billing opens at launch.

Duder calls
{used} of {limit} today
{used} of {limit} this month
One request can use more than one call.
Caption calls
Automatic email replies and follow ups
Automatic social posts
Automatic social replies
Usage details
Total AI tokens
Output tokens
Resets {date} at {time} {zone}

You have {remaining} Duder calls left this month.
Your band reached its AI limit. You can still write and approve drafts.
We could not load usage. Try again.
Compare plans
Download usage CSV

Draft only
Duder saves a draft. Nothing is queued or sent.
Approve first
Review each item and tap once to send or publish.
Auto within rules
Pro can handle routine work within limits you set.
Automation is coming to Pro. Every send still needs your approval.
Pause all
```

### Public landing page

Insert a static pricing section after `SecondaryFeatures` in `apps/web/src/app/(public)/page.tsx`. Source prices from the shared catalog. Stack Free then Pro at 390px. Use existing surface, border, accent and text tokens from [DESIGN.md](../DESIGN.md), sentence case and 44px minimum controls. Link one CTA to the existing waitlist form using a unique anchor. No checkout, card capture, account lookup, customer logos or private names. Keep current beta behavior explicit. Review hero, FAQ, Coming Soon and metadata for contradictory claims and dash punctuation when integrating. Use the same copy checks on rendered text, including interpolated values.

```text
Simple pricing at launch

Free
$0 per month
Run rehearsal and play the show.

One band workspace
Unlimited shows and setlists
Offline Stage Mode and Show Day packets
Contacts, venues and booking reminders
40 Duder calls and 15 caption calls per month
Save drafts or approve each item with one tap

Pro
$10 per month per band
Give Duder the routine work. Keep the big calls.

Everything in Free
Auto within rules for booking replies, social posts and comments
Booking follow ups, weekly social plans and batch approvals
Show day prep and a weekly Duder brief
600 Duder calls and 120 caption calls per month
Show settlement and member splits
Team roles, owner usage exports and priority support

Daily and token limits also apply. No extra usage charges.
You choose what runs. Money, contracts and unclear replies always need you.

Waitlist beta. Billing opens at launch.
Every send and post still needs your approval during beta.

Join the waitlist
```

Before enabling unattended delivery, replace the beta approval sentence and equivalent blanket statements across the site with the following line. Remove the coming soon notice in Settings only for enabled channels.

```text
Duder waits for your approval unless you turn on Auto within rules for that channel.
```

## 8. Release checks

| Suite | Must pass |
| --- | --- |
| Shared | Test every feature on both tiers, frozen defaults, whitespace, mixed case, null, objects and unknown plans. Verify prices, all limits and exact JSON shape. |
| Migration | Dry run a scrubbed cohort with missing rows, legacy defaults, custom caps, existing paid grants and concurrent signup. Run twice, compare records and role counts, then rehearse rollback. Verify four founder grants privately. |
| Authorization | Free owner gets structured 403 on Auto PATCH and CSV. Pro member still fails owner checks. Test cross band IDs, stale invitations, batch bypass, simultaneous Free creations and switching bands during a usage fetch. |
| Quotas | Race API and BullMQ for the final call, output token, monthly spend and automatic slot. Test two step reservations, midnight and month rollover, duplicate callbacks, provider timeouts, lost DB access and retry reconciliation. Assert zero provider calls on denial. |
| Automation | With fake adapters exercise all nine mode and channel combinations. Verify no unattended execution while release switch is off. Test 0.949 versus 0.95, high confidence financial terms, opt outs, DST, quiet hours, changed posts, duplicate jobs, new replies, pause and downgrade between enqueue and execution. |
| Product | With exhausted Free quotas in airplane mode open a saved packet and Stage Mode. Split $100 three ways into $33.34, $33.33 and $33.33 deterministically. Verify no funds move. Check waitlist submission, copy, accessibility, 390px wrapping and absence of Stage Mode chrome. |

Run `pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm manager:eval` before the implementation PR. Run `pnpm test:e2e:mobile-visual` and inspect `apps/web/e2e-artifacts/mobile-390/` for UI changes. Before billing opens, review actual per band costs, quota denials, held replies and approval corrections. Keep any channel that misses the safety threshold in human review.
