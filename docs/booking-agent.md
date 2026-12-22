# Autonomous booking agent

New bands start disabled, with the kill switch engaged and autonomy set to `draft_only`. Real sending ships off. Automatic scheduling requires deployment opt-in.

## Booking loop

1. Discover public venue leads, then choose targets that match the band's profile and booking rules.
2. Compose a pitch from band-approved templates and the electronic press kit (EPK). Use verified venue and contact records.
3. Apply the outbound policy, then draft, request approval, or deliver through the email adapter according to the decision.
4. Follow up when due while respecting the venue's history, reply state, and suppression records.
5. Ingest replies on tracked threads. Suppress opt-outs and route financial, contractual, or ambiguous replies to a human. Answer simple questions using verified EPK facts.
6. Propose dates within the band's rules after checking availability. A tentative acceptance delivered to the simulated mailbox creates a mock calendar hold.
7. Mark the show confirmed only after an explicit venue yes to the specific date and material terms. Preserve the source reply. Silence, tentative language, and a calendar hold do not confirm a show.

## Autonomy and safety

| Level | Outbound behavior |
| --- | --- |
| `draft_only` (default) | Prepare drafts. A human sends from Approvals or Gmail. Escalation stops automated preparation and routes the issue to a human. |
| `approve_each` | Create one `ApprovalRequest` per outbound message for individual human approval. |
| `auto_within_limits` | Send only when every automatic limit passes. A failed limit falls back to an individual human approval. |

- The kill switch takes precedence over all levels and stops all agent work. Owners and members can engage it, and only owners can disengage it. Disabled bands also do no agent work. Future workers must reread current settings and suppression before every side effect, including at dispatch for queued work. An already accepted provider request cannot be recalled.
- For automatic sends, the daily cap starts at 10 and cannot exceed 50. Count sends against the band's local calendar day. The default sending window is 09:00 inclusive to 17:00 exclusive in `America/Chicago`. A 00:00–24:00 window permits all hours. Blackouts are dates or inclusive `YYYY-MM-DD..YYYY-MM-DD` ranges. If the proposal supplies a date, fee in minor units, or distance in km, compare it to the applicable limit. By default, permit two follow-ups per venue, with at least 7 and 14 elapsed days respectively since the last outbound message.
- Suppression and first-pitch dedupe are hard blocks at every level. Match normalized email and domain, including subdomains. A first pitch duplicates a prior pitch to either the same venue or the same email. Future delivery must reserve dedupe and cap atomically per band, use stable idempotency keys, and quarantine uncertain delivery outcomes.
- Evaluate the subject and body of outbound messages and inbound replies for money and contract language. Fees, deposits, contracts, riders, insurance, exclusivity and legal terms always require human escalation. The A1 detector deliberately favors recall. Future reply handling must escalate uncertainty before composing an answer.
- Manager provider writes go through `ApprovalRequest`. The planned exception applies only to booking-agent email in `auto_within_limits` after a send decision and with `BOOKING_AGENT_REAL_SEND_ENABLED=true`. When the flag is false or unset, the agent send gate always selects the mock Gmail adapter, even for a connected band. Adapter selection by itself grants no permission to send. A1 invokes neither adapter. See the [integration boundary](../apps/api/src/integrations/README.md).

## Data model and access

- `BookingAgentSettings` has one row per artist and records the enabled state, kill switch, autonomy, limits, local time zone, last updating operator, and timestamps. Reads return defaults until the first settings or switch write. Owners edit settings. All band roles can read.
- `BookingOptOut` stores artist, email or domain, normalized value, optional reason, manual or reply source, and creation time. Artist + kind + value is unique. Owners and members can add a suppression. Owner deletion corrects manual entries. Opt-outs recorded from replies are permanent.
- Each settings or kill-switch change and suppression addition or removal writes an actor-attributed `AuditEvent` with aggregate type `booking_agent` in the same transaction. Settings changes include before and after values, including the autonomy level.
- Later phases need band-scoped pitch and follow-up history, delivery claims and receipts, tracked reply evidence, and run records. All endpoints and records resolve to the active artist and follow membership checks.

## Mock reply ingestion

Owners can run `POST /booking-agent/replies/ingest` on tracked mock threads. Any
band member can page through the results at `GET /booking-agent/replies`.
Reply opt-outs take effect even while ingestion is otherwise read-only. A clear
decline closes the agent prospect or campaign recipient. Human review tasks
reference the recorded reply.

Answers use available booking-profile facts. Show format and lineup questions
go to human review until verified EPK fields are available. Reply approvals
contain the proposed answer for review and cannot invoke Gmail execution.

## Mock date negotiation

Ingestion processes date replies automatically. Owners can also run
`POST /booking-agent/negotiate` to process pending replies. Band members can
read agent-created holds through `GET /booking-agent/holds`.

The agent checks blackouts, existing holds and bookings, and 14 days' notice
in the band's time zone. It uses the linked campaign or market sprint window
when available and can suggest up to three alternatives. Accepting a date
requires a fee recorded on the linked opportunity and no unresolved terms.
Drafts and approval reviews leave the calendar free. A mock send reserves the
date on the opportunity and its band event. A later explicit venue affirmation
confirms the hold and records the reply evidence. A clear decline releases it.

## Market sprint planning

Open **Local booking pushes** to create a city sprint or edit its plan.
The optional show window and qualified-lead, outreach and booking targets
are saved on the sprint. Dates are calendar days stored at UTC midnight.
An empty field leaves that limit or target unset. Link prospects and campaigns
to the sprint to keep the market context together. Targets are planning goals
and do not imply venue availability or audience draw. Saving a plan does not
send pitches or approve drafts.

Use **View progress** on a sprint to load its current counts. Qualified includes
prospects currently marked qualified or converted in that sprint. Recorded outreach counts each distinct prospect once when a sent delivery has a
timestamp or a member explicitly reports sending a completed Gmail draft.
The prospect or its campaign must belong to the sprint. Drafts alone, failed
and unknown deliveries are excluded. A manual report is not provider verification.
In Pitch campaigns, use **Record manual send** only after sending the draft in
Gmail. The action sends nothing, preserves the provider delivery state and
records an audit event. Remove an incorrect report from the same row. Manual
reports do not enable automatic follow-ups. Bookings count linked gig events currently confirmed
or completed, including gigs whose opportunity has closed. Cancelled events
are excluded. These are current snapshots and can change when links or statuses
change. The show window is a planning field, not a filter on these counts.

## Scheduled runs and discovery

Set `BOOKING_AGENT_SCHEDULER_ENABLED=true` to register a BullMQ job every
15 minutes for each enabled band with its kill switch disengaged. The flag
defaults to false. Settings changes reconcile the band's job, and the worker
checks current settings at the start of each run. Owners can use
`POST /booking-agent/run` with the scheduler flag off. Both entry points ingest
replies, negotiate, prepare follow-ups, and tick first pitches in that order.
An incomplete inbox check skips negotiation, follow-ups, and first pitches
for that run. Each completed run
records a summary audit event with step counts and failures.

Follow-ups use the latest `pitch_followup` template or the built-in copy.
By default, the first is due 7 days after the pitch and the second 14 days
after the first follow-up. A pending approval pauses the sequence. Replies,
suppression, and the follow-up cap stop it. Drafts and automatic sends use
mock Gmail. Approval requests use the existing draft-only workflow.

Owners can use `POST /booking-agent/discover` to refresh venue prospects for
active market sprints or the booking profile's home market. The default
window is 90 days. Discovery uses the band's CRM, including CSV imports,
Ticketmaster when already configured, and fictional results in development
when Ticketmaster is unconfigured. Bandsintown's artist-specific event lookup
does not support market search. Each lead keeps source provenance.
Likely dates use weekdays seen in the last 90 days of event listings, with
listed dates and band blackouts excluded. Treat candidate dates as leads to
verify with the venue. A person reviews and qualifies each new prospect.

## Delivery plan

| PR | Scope |
| --- | --- |
| A1 | Policy, settings, suppression, audit, and adapter selection. |
| A2 | Simulated venue inbox and agent tick for targeting, composition, dedupe, and gated delivery. |
| A3 | Reply ingestion, classification, EPK answers, and escalation. |
| A4 | Date negotiation, calendar holds, and explicit confirmation. |
| A5 | Follow-up scheduler and public-source venue discovery. |
| A6 | Agent console, audit view, and run history. |

## Campaign follow-ups and automatic stages

Campaign pitches get at most two follow-ups: one 7 days after the pitch and
one last note 14 days after that. `GET /booking-campaigns/follow-ups` shows
every pitched venue with its follow-up state. `POST
/booking-campaigns/follow-ups/prepare` turns the due ones into approvals, one
per campaign and step, at most 25 venues each. Nothing is drafted or sent until
a person approves and executes the approval. Send-on-execution campaigns get
send approvals; draft-only campaigns get Gmail drafts in the pitch thread.

A reply, a decline, a booking, an opt-out, a missing email, a pending follow-up
approval, or an opportunity that already reached conversation or later stops
the sequence. Execution re-checks the whole list (reply, decline, booked, opt-out
on the address on file and on the address the approval would use, the
opportunity's current stage, an earlier follow-up that came first) inside the
claim's own transaction, with the recipient rows locked, before any provider
call. A refusal rolls the claim back: nothing is sent or drafted and the approval
stays unclaimed. One stopped venue holds back the whole batch.

If a follow-up send ends with an unknown provider result, or is interrupted, or
its approval was claimed but never finished, that follow-up may have gone out.
The venue is held (`delivery_unconfirmed`): it is not counted as sent, it is not
due again and cannot be prepared or executed again, and a task asks a person to
check whether it went out.

Opportunities move forward automatically on recorded evidence only: an executed
send moves `target` to `outreach`, a detected or recorded reply moves it to
`conversation`, and a reply marked as an offer moves it to `offer`. Moves never
go backwards and never set hold, confirmed, or closed. A decline is left for a
person. Each move writes a `booking.stage_changed` audit event with
`automatic: true` and the signal.

New booking copy must pass `bookingCopyLintViolations`: no "covers" or
"originals" wording. `packages/shared/test/booking-copy-lint.test.mjs` checks
the built-in templates, Stalemate's voice, and the booking source.

## Today list

The dashboard shows **Today**: at most seven things to do, most important first,
built from records the band already has (`GET /manager/today`). Order: sends that
did not finish, unread venue replies (offers first), booking agent replies that
need a person, approvals waiting for a decision, offers waiting for an answer,
approved work not yet run, due follow-ups, holds in the next 30 days, campaigns
ready to pitch, overdue tasks, then bookings with no movement for 14+ days.
Anything past the seventh item is counted, not dropped.

Two items have a one-click **Prepare**: due follow-ups and a draft campaign with
up to 25 ready venues (`POST /manager/today/prepare`, members only). Both only
create pending approvals through the same services the campaign page uses;
nothing is drafted or sent until a person approves and runs it. Everything else
links to the page where the work happens.

## Needs you: one queue for every reply

Booking replies shows **Needs you** above the reply list (`GET /reply-triage`).
It merges replies to pitch campaigns (stored by Gmail reply checks) and replies
the booking agent read (the simulated mailbox in dev and tests), and sorts them
the same way: said yes, offer, suggested a date, interested, question, unclear,
bounced, passed. Within a kind the longest wait comes first. Out-of-office,
automatic messages and opt-outs never need a person. The card says which mailbox
is being read: the simulated mailbox (test data), Gmail with checks off, or Gmail.

A reply moves to **waiting** while an answer sits in Approvals and to
**handled** once that answer ran or someone marked the reply reviewed. At most
25 show; the rest are counted.

**Prepare an answer for approval** (members, campaign replies) creates one
pending `outbound_email_batch` approval: a Gmail draft in the venue's thread
using the stored suggested reply, or a short neutral starter a person edits. It
never sends, and only one answer per reply can be open. Booking agent replies
link to the booking agent page, which keeps its own approval flow.

Because the queue reads stored replies, nothing changes when Gmail reply checks
are turned on: replies from the real inbox land in the same queue.


### Manual-send follow-up review

A member-reported send remains separate from provider delivery evidence. When
its follow-up date is due, the campaign page lists the venue and links to its
recipient row for a manual mailbox check. StoryBoard will not prepare a
follow-up approval for that report. Closed campaigns, recorded replies,
opt-outs and other stop conditions remain excluded. The original mailbox
must be checked for replies before any further outreach.

## When a hold needs owner review

The Booking Agent uses its own enabled setting and kill switch. A member can stop it. Only an owner can resume or change settings. A messaging channel pause alone still permits settlement of an existing hold. A current owner must stand behind the agent settings for a new automatic decision.

If the owner's permission cannot be verified, the reply is in another conversation, or the same thread contains opposing pending decisions, the agent leaves the hold in place. Once a thread has conflicting decisions, review later confirmations and declines in that thread manually, even if a review task was closed. Open **Booking agent → Replies**. A current owner can expand the saved excerpt, review the linked task and inspect the booking opportunity. The excerpt may be incomplete. Verify the date and terms against the full exchange. For future replies a current owner can engage and then disengage the agent kill switch after checking the settings. This does not replay replies already routed to a person.
