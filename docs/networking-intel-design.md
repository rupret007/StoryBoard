# Networking intel v1 — design

Status: design only (2026-12-14). There is no code yet. Owner goal: make networking part of booking. That means starting conversations with other bands, promoters, venue people, and scene connectors. The model is the Rad Dad → Bad Genes co-bill note: warm and low-ask. Every message is a draft behind `ApprovalRequest`. Nothing auto-sends.

## 1. Chosen scope and rationale

| Candidate | v1? | Why |
|---|---|---|
| Relationship types beyond venues (band, promoter, venue staff, scene) | **Yes**: one `NetworkConnection` model with a `kind` | This is the core gap. `Contact`/`ContactKind` is venue-centric, and `BookingProspect` is a room to book. A connection is a person or act worth knowing. |
| Conversation-starter pitch type | **Yes** | It is what Jeff liked. It is deterministic templates per kind × ask, with no LLM in v1. It reuses the quiet-venue "prepare → one pending Gmail-draft approval" path. |
| Relationship tracking: warmth, last touch, introduced-by, reciprocity | **Yes** | Warmth is computed from touches (nothing stored, so it never goes stale). Introduced-by is a self-relation. Reciprocity is a small ledger table. |
| Prioritization by networking value | **Yes**: one pure score | Needed so the dashboard shows 3 people, not 40. |
| Non-spammy nudges | **Yes**: one pure `networkingNextStep` | Stricter than booking: one nudge, a 90-day rest, and a weekly cap. |
| Discovery (acts playing target venues → suggestions) | **Yes, thin** | Ticketmaster events already carry `name`. Today discovery keeps only dates. We add `recentActs` to the evidence and turn the names into `suggested` connections. Many OKC DIY bands are not on Ticketmaster, so manual add is the main path and discovery is a bonus. |
| Dashboard surfacing | **Yes** | One "Start a conversation" card plus a `/network` page. |
| Reply detection from Gmail | **No** | Gmail reads stay limited to StoryBoard campaign threads (handoff non-goal). Replies are logged by hand with **Log reply**. |
| Social DMs, Instagram scraping, LLM-written starters, auto-follow-up jobs | **No** | These are outside the guardrails or too large for one session. Templates leave room for an LLM pass later. |

**Do not touch:** `apps/api/src/booking-agent/first-pitch-approval.ts`, `outboundEmailBatchPayloadSchema` (`packages/shared/src/schemas/approvals.ts`), and any `followUpDueAt` / `followUp` / `campaign` approval payload fields. Another worker owns them. Networking approvals use `outbound_email_batch` with **only** `drafts[]`, the same shape quiet-venue nudges use. The link back to networking is `ApprovalRequest.sourceKey` plus `NetworkTouch.approvalRequestId`, never a new payload key.

## 2. Schema (one migration: `prisma/migrations/20261214180000_networking_v1/`)

The latest migration is `20261214120000_show_money_v1`. All changes are additive: new enums, new tables, and back-relations only.

```prisma
enum NetworkConnectionKind {
  band
  promoter
  venue_staff
  scene
}

enum NetworkConnectionStatus {
  suggested
  active
  archived
}

enum NetworkAsk {
  hello
  co_bill
  show_trade
  opener
  feature
}

enum NetworkTouchKind {
  starter_drafted
  nudge_drafted
  reply_logged
  met_in_person
  played_together
  note
}

enum NetworkLedgerDirection {
  we_owe
  they_owe
}

/// Someone worth knowing who is not a room: a band, promoter, venue staff, or scene connector. Per band.
model NetworkConnection {
  id                 String                   @id @default(cuid())
  artistId           String
  kind               NetworkConnectionKind
  status             NetworkConnectionStatus  @default(active)
  name               String                   @db.VarChar(120)
  /// normalize(name) from venue-discovery-sources (NFKC, trim, lowercase, single spaces). Dedupe key.
  nameKey            String                   @db.VarChar(120)
  /// scene only: podcast | radio | photographer | fb_group | blog | other
  sceneRole          String?                  @db.VarChar(40)
  /// Email lives on Contact so opt-out and the Contacts page keep one source of truth.
  contactId          String?
  homeCity           String?                  @db.VarChar(120)
  genres             String[]                 @default([])
  /// Followers or monthly listeners as entered by a person. Null = unknown; never estimated.
  reach              Int?
  link               String?                  @db.VarChar(500)
  introducedById     String?
  introducedByNote   String?                  @db.VarChar(200)
  notes              String?                  @db.VarChar(1000)
  /// Discovery evidence for suggested rows: { source, venues: [{ prospectId, venueId?, name, dates[] }] }
  sourceMetadata     Json?
  doNotContact       Boolean                  @default(false)
  doNotContactReason String?                  @db.VarChar(300)
  doNotContactAt     DateTime?
  createdAt          DateTime                 @default(now())
  updatedAt          DateTime                 @updatedAt
  artist             Artist                   @relation(fields: [artistId], references: [id], onDelete: Cascade)
  contact            Contact?                 @relation(fields: [contactId], references: [id], onDelete: SetNull)
  introducedBy       NetworkConnection?       @relation("NetworkIntroducedBy", fields: [introducedById], references: [id], onDelete: SetNull)
  introduced         NetworkConnection[]      @relation("NetworkIntroducedBy")
  venues             NetworkConnectionVenue[]
  touches            NetworkTouch[]
  ledger             NetworkLedgerEntry[]

  @@unique([artistId, kind, nameKey])
  @@index([artistId, status, updatedAt])
}

/// Where a connection overlaps with our rooms: played there, works there, or books there.
model NetworkConnectionVenue {
  connectionId String
  venueId      String
  /// played | works | books
  relation     String            @db.VarChar(20)
  lastSeenOn   DateTime?         @db.Date
  createdAt    DateTime          @default(now())
  connection   NetworkConnection @relation(fields: [connectionId], references: [id], onDelete: Cascade)
  venue        Venue             @relation(fields: [venueId], references: [id], onDelete: Cascade)

  @@id([connectionId, venueId])
  @@index([venueId])
}

model NetworkTouch {
  id                  String            @id @default(cuid())
  artistId            String
  connectionId        String
  kind                NetworkTouchKind
  ask                 NetworkAsk?
  occurredAt          DateTime
  summary             String            @db.VarChar(500)
  /// Set for starter_drafted / nudge_drafted. Outbound "happened" only when this approval is executed.
  approvalRequestId   String?           @unique
  createdByOperatorId String?
  createdAt           DateTime          @default(now())
  artist              Artist            @relation(fields: [artistId], references: [id], onDelete: Cascade)
  connection          NetworkConnection @relation(fields: [connectionId], references: [id], onDelete: Cascade)
  approvalRequest     ApprovalRequest?  @relation(fields: [approvalRequestId], references: [id], onDelete: SetNull)

  @@index([artistId, connectionId, occurredAt])
}

/// Reciprocity: "we owe them an opening slot", "they owe us a share". Open until settledOn is set.
model NetworkLedgerEntry {
  id                  String                 @id @default(cuid())
  artistId            String
  connectionId        String
  direction           NetworkLedgerDirection
  what                String                 @db.VarChar(200)
  openedOn            DateTime               @db.Date
  settledOn           DateTime?              @db.Date
  createdByOperatorId String?
  createdAt           DateTime               @default(now())
  updatedAt           DateTime               @updatedAt
  artist              Artist                 @relation(fields: [artistId], references: [id], onDelete: Cascade)
  connection          NetworkConnection      @relation(fields: [connectionId], references: [id], onDelete: Cascade)

  @@index([artistId, connectionId, settledOn])
}
```

Back-relations to add (no other column changes):
- `Artist`: `networkConnections NetworkConnection[]`, `networkTouches NetworkTouch[]`, `networkLedgerEntries NetworkLedgerEntry[]`
- `Contact`: `networkConnections NetworkConnection[]`
- `Venue`: `networkLinks NetworkConnectionVenue[]`
- `ApprovalRequest`: `networkTouch NetworkTouch?`

Generate SQL with `pnpm exec prisma migrate dev --create-only --name networking_v1`, then rename the folder to `20261214180000_networking_v1`. Without a DB, use `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --script`. Then run `pnpm db:generate`. Tenancy is enforced in the service: `contactId`, `introducedById`, and `venueId` must belong to the same `artistId`. Prisma does not enforce that.

## 3. Pure functions: `packages/shared/src/networking.ts`

All time math uses `DAY_MS = 86_400_000`, and `now` is passed in. There is no I/O.

### 3.1 Warmth (0–100, computed on read)

```
warmth(touches, now) = min(100, round( Σ w(kind) · 2^(−ageDays / 45) ))
  w: played_together 45, met_in_person 35, reply_logged 30, note 8,
     starter_drafted/nudge_drafted 6 (only if approval executed; else 0)
  ageDays = max(0, (now − occurredAt) / DAY_MS); outbound uses approval.executionAttemptedAt as occurredAt
peakWarmth = warmth(touches, lastTouchAt)  // warmth at the moment of the latest counted touch
```
Bands: `hot ≥ 60`, `warm 30–59`, `cool 1–29`, `new = 0 with no touches`. One logged reply 45 days ago is worth 15.

### 3.2 Networking value (priority 0–100)

```
R reach      = reach == null ? 30 : min(100, round(100 · log10(1 + reach) / log10(20001)))
S shared     = min(100, 34 · targetShared + 12 · otherShared)
               targetShared = linked venues that have an open BookingOpportunity (stage target..hold),
               or relationshipTier warm|regular, or city = an active BookingMarketSprint city
               otherShared = remaining linked venues
Q reciprocity= min(100, 40 · openTheyOwe + 30 · openWeOwe)
G genre      = (bandGenres empty or theirGenres empty) ? 50
               : round(100 · |band ∩ theirs| / min(|band|, |theirs|))   // lowercase compare
W warmth     = no counted touches ? (introducedById ? 65 : 40) : warmth
base         = 0.20R + 0.20S + 0.20Q + 0.15G + 0.25W
bonus        = (goingCold ? 15 : 0) + (introducedById ? 5 : 0)
goingCold    = peakWarmth ≥ 40 && warmth < 0.6 · peakWarmth && 30 ≤ daysSinceLastTouch ≤ 120
priority     = clamp(0, 100, round(kindMult · base + bonus))
kindMult     = promoter 1.10, band 1.00, venue_staff 0.95, scene 0.85
```
`networkingPriority(input)` returns `{ priority, warmth, parts: {R,S,Q,G,W}, reasons: string[] }`. `reasons` holds up to 3 human lines taken from the largest contributing parts, for example "Played Tower Theatre (a room you're working)", "They owe you a slot", "Going cold: last talked 52 days ago", "Shares punk", or "Introduced by Bad Genes". G never claims fit when genres are unknown.

### 3.3 Next step and nudge policy

```ts
type NextStep =
  | { state: "starter"; reason: "first" | "they_replied" | "rested" }
  | { state: "nudge"; dueSince: Date }
  | { state: "wait"; reason: "no_email" | "draft_waiting" | "weekly_cap" | "booking_pitch_recent" | "too_soon" | "resting"; until?: Date }
  | { state: "stop"; reason: "suggested" | "archived" | "do_not_contact" | "opt_out" | "no_response_3x" };
networkingNextStep(c: NextStepInput, now: Date): NextStep
```
Rules are evaluated in this order:
1. `suggested` → stop (a person must accept it first). `archived` → stop.
2. `doNotContact` or a linked venue with `doNotContact` (venue_staff/books) → stop `do_not_contact`. The email matches `isBookingOptedOut` → stop `opt_out`.
3. No contact email → wait `no_email`.
4. Any touch whose approval is `proposed|pending|approved`, or is executing → wait `draft_waiting` (max **1 open draft per connection**).
5. Networking drafts prepared by the band in the last 7 days ≥ **5** → wait `weekly_cap` (`until` = oldest + 7d).
6. The same Contact got a booking campaign recipient row created in the last **14 days** → wait `booking_pitch_recent`. This keeps us from double-hitting one inbox.
7. `lastOut` = latest executed outbound. If there is none → `starter/first`.
8. The latest inbound touch (reply_logged, met_in_person, played_together) is newer than `lastOut` → `starter/they_replied`. No nudges once they have answered; a person can prepare a new ask.
9. Starters since the last inbound, counting executed starters that drew no reply, ≥ **3** → stop `no_response_3x` (UI suggests Archive).
10. There is no nudge since the last starter: days since `lastOut` ≥ **10** → `nudge`, otherwise wait `too_soon` until +10d.
11. A nudge was already sent → wait `resting` until `lastOut + 90d`. After that → `starter/rested`.

Constants are exported (`NETWORK_NUDGE_AFTER_DAYS = 10`, `NETWORK_REST_DAYS = 90`, `NETWORK_WEEKLY_DRAFT_CAP = 5`, `NETWORK_MAX_UNANSWERED_STARTERS = 3`, `NETWORK_BOOKING_OVERLAP_DAYS = 14`). Nothing is scheduled. The policy only decides what the list offers, and the server re-checks it inside the prepare transaction.

### 3.4 Helpers
- `networkSourceKey(connectionId, touchId)` → `network:<connectionId>:<touchId>`; `parseNetworkSourceKey`.
- `splitActNames(eventName, ownArtistName)` splits a Ticketmaster event name on `/\s+(?:w\/|with|feat\.?|ft\.?)\s+|\s*[,+|]\s*/i`, trims, and keeps 2–80 chars. It drops our own name (normalized), drops strings containing `tribute|karaoke|open mic|trivia|dj night` (i), and dedupes by normalized key. `&` and `and` are not split because they are common in band names.
- `NETWORK_ASKS_BY_KIND`: band → `co_bill, show_trade, opener, hello`; promoter → `hello`; venue_staff → `hello`; scene → `feature, hello`. The default is the first entry.

### 3.5 Zod DTOs (same file)
```ts
const kind = z.enum(["band","promoter","venue_staff","scene"]);
const ask = z.enum(["hello","co_bill","show_trade","opener","feature"]);
export const networkConnectionCreateSchema = z.object({
  kind, name: z.string().trim().min(1).max(120),
  sceneRole: z.enum(["podcast","radio","photographer","fb_group","blog","other"]).optional(),
  contactId: z.string().trim().min(1).optional(),
  contact: z.object({ fullName: z.string().trim().min(1).max(120), email: z.email().max(254) }).strict().optional(),
  homeCity: z.string().trim().max(120).optional(), genres: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(8).optional(),
  reach: z.number().int().min(0).max(100_000_000).optional(), link: z.url({ protocol: /^https$/ }).max(500).optional(),
  introducedById: z.string().trim().min(1).optional(), introducedByNote: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(1000).optional(),
  venues: z.array(z.object({ venueId: z.string().min(1), relation: z.enum(["played","works","books"]) }).strict()).max(20).optional()
}).strict().refine((v) => !(v.contactId && v.contact), { message: "Pick a contact or add one, not both." })
  .refine((v) => v.kind === "scene" || v.sceneRole === undefined, { message: "Only scene connections have a role." });
export const networkConnectionPatchSchema = /* same fields, all optional and nullable where clearable, plus */
  status: z.enum(["active","archived"]).optional(),   // suggested → active = accept
  doNotContact: z.boolean().optional(), doNotContactReason: z.string().trim().max(300).optional();
  // .strict().refine(at least one key)
export const networkTouchCreateSchema = z.object({
  kind: z.enum(["reply_logged","met_in_person","played_together","note"]), occurredOn: z.iso.date(),
  summary: z.string().trim().min(1).max(500), optOut: z.boolean().optional() // only with reply_logged
}).strict();
export const networkLedgerCreateSchema = z.object({ direction: z.enum(["we_owe","they_owe"]), what: z.string().trim().min(1).max(200), openedOn: z.iso.date() }).strict();
export const networkLedgerSettleSchema = z.object({ settledOn: z.iso.date() }).strict();
export const networkPrepareSchema = z.object({ expectedRecipient: z.email().max(254).optional(), ask: ask.optional(),
  subject: z.string().trim().min(1).max(200).optional(), body: z.string().trim().min(1).max(20000).optional() }).strict();
export const networkListQuerySchema = z.object({ view: z.enum(["leads","all","suggested"]).default("leads"),
  limit: z.coerce.number().int().min(1).max(200).default(50) }).strict();
```

## 4. Conversation-starter templates

`conversationStarterDraft(ctx): { subject, body }` and `networkNudgeDraft(ctx)` are pure. Facts come only from records. A line whose fact is missing is dropped, never filled with a guess. The result must pass the existing `bookingCopyLintViolations`, and the service rejects a draft that fails (`BadRequest`, "Nothing was prepared.").

```ts
type StarterContext = { artistName: string; theirName: string; firstName: string | null; kind; ask;
  city: string | null; sharedVenue: { name: string; when: "recently" | null } | null;
  ourNextShow: { dayLabel: string; venueName: string; city: string } | null; // our confirmed BandEvent in their city, next 120d
  genreLine: string | null; linkUrl: string | null; introducedByName: string | null };
```
Shared pieces:
- `greet` = `Hey ${firstName ?? theirName + " folks"},` for a band, otherwise `Hi ${firstName ?? "there"},`.
- `hook` = `${introducedByName} said we should say hi.`, else `Saw you played ${sharedVenue.name} recently.`, else `Been hearing good things about ${theirName}${city ? " around " + city : ""}.`
- `us` = `We're ${artistName}${genreLine ? ", " + genreLine : ""}.`
- `link` and the sign-off `— ${artistName}`.

| kind × ask | Subject | Ask line (body = greet, hook, us, ask line, link, sign-off) |
|---|---|---|
| band × co_bill | `${artistName} + ${theirName}${city ? " in " + city : ""}?` | "Low-key idea: want to share a bill sometime? We'd push it hard on both sides. No dates in mind yet, just saying hi first." |
| band × show_trade | `Show trade? ${artistName} / ${theirName}` | "Want to trade shows? We'd get you on a bill in our town and you'd do the same in yours. Happy to go first." |
| band × opener | `Opening slot for ${theirName}?` | With ourNextShow: "We're playing ${venueName} on ${dayLabel}. Want the opening slot?" Without it: "If you ever need an opener, we'd love to." |
| band × hello / venue_staff × hello | `Hi from ${artistName}` | "No ask, just wanted to put a face to the name. Hope to catch a show soon." |
| promoter × hello | `${artistName}, on your radar?` | "Not pitching a date today. What do you look for in a local band, and how do you like to be approached?" |
| scene × feature | `${artistName} for ${theirName}?` | Podcast/radio/blog: "If you ever feature local bands, we'd love to send a track." Photographer: "Would you want to shoot a show? We'll put you on the list." fb_group: "Mind if we share our shows in the group now and then?" Append ourNextShow when present. |
| scene × hello | `Hi from ${artistName}` | "Big fans of what you do for the scene. Just saying hi." |
| nudge (any) | `Re: ${starterSubject}` | `${greet}` then "Floating this back up in case it got buried. No pressure either way." then the sign-off |

**Becoming an approval** (`NetworkingService.prepare`, one `Serializable` transaction, mirroring `QuietVenuesService.prepare`):
1. Load the connection with its touches, approvals, ledger, venues, and contact. Recompute `networkingNextStep`. If the state is not `starter|nudge`, throw a `Conflict` with the plain reason and "Nothing was prepared."
2. Run `assertVenuesContactable(tx, artistId, linkedVenueIds)` and `assertNotOptedOut(tx, artistId, [email], "Nothing was prepared.")` from `booking/venue-do-not-contact.ts`.
3. Render the template, or use the person-edited subject/body from `networkPrepareSchema`. Pass it through `withComplianceHooks(message, config)` from `booking-agent/outbound-compliance.ts`, using the same `ComplianceConfig` env the booking agent builds. It adds nothing when the config is unset. Lint it.
4. Create the `NetworkTouch` (kind `starter_drafted|nudge_drafted`, `ask`, `occurredAt = now`, summary = subject).
5. Call `approvals.createMany(artistId, [{ title: "Draft hello — ${name} (${askLabel})", actionType: "outbound_email_batch", payload: { drafts: [{ message: { to, subject, body, ...(headers && { headers }) } }] }, sourceKey: networkSourceKey(id, touch.id), proposedBy: actor.email, actorOperatorId: actor.id }], { tx })`. Set `touch.approvalRequestId`.
6. Write the `auditEvent` `network.starter_prepared` / `network.nudge_prepared` (aggregateType `NetworkConnection`). Return `{ approval: { id, status }, preview: { subject, body }, step }`.

Approval, execution, rejection, and reconciliation run entirely through the existing Approvals flow. Execution makes a Gmail **draft**. A person sends it from Gmail.

## 5. API (`apps/api/src/networking/`)

`NetworkingController` at `@Controller("networking")` with `@UseGuards(SessionAuthGuard)`. The artist comes from `membership.resolveArtistId(operator.id, req.storyboardSession, x-artist-id)`, as in `quiet-venues.controller.ts`. Reads are open to any role. Every mutation first calls `roles.assertCanMutateWorkflow(operator.id, artistId)`, which keeps viewers read-only. Nothing new is owner-only. Bodies are parsed with `safeParse`, and a failure becomes `BadRequestException(error.flatten())`.

| Method & path | Body / query | Does |
|---|---|---|
| `GET /networking/connections` | `networkListQuerySchema` | `leads`: active rows where nextStep ∈ {starter, nudge}, sorted by priority. `all`: every non-suggested row, by updatedAt. `suggested`: suggested rows. Each row: `{ id, kind, name, status, email?, warmth, warmthBand, priority, reasons, nextStep, openLedger: { weOwe, theyOwe }, lastTouchAt, sharedVenues[] }`. Also returns `{ weeklyDraftsUsed, weeklyDraftCap }`. |
| `GET /networking/connections/:id` | | Row plus `touches[]` (with approval status), `ledger[]`, `introducedBy`, `introduced[]`. |
| `POST /networking/connections` | create schema | Validates contact, venues, and introducer for the same artist. Creates a `Contact` (`contactKind: general`, `role: kind label`) when `contact` is given. Status `active`. Audit `network.connection_created`. A duplicate `nameKey` returns 409 "Already in your network." |
| `PATCH /networking/connections/:id` | patch schema | Updates fields and replaces `venues` when sent. Turning `doNotContact` on sets `doNotContactAt`. Audit `network.connection_updated` (changed keys only, no email). |
| `POST /networking/connections/:id/touches` | touch schema | Logs a manual touch. With `optOut: true` on `reply_logged`, the same transaction sets `doNotContact`, upserts `BookingOptOut { kind: email, source: manual }`, and audits `opt_out_added` (aggregateType `booking_agent`, metadata `{ kind, value }`), the shape `follow-ups.ts` already honors. |
| `POST /networking/connections/:id/ledger` | ledger create | Audit `network.ledger_opened`. |
| `PATCH /networking/ledger/:entryId` | settle | Audit `network.ledger_settled`. |
| `POST /networking/connections/:id/prepare` | `networkPrepareSchema` | §4. Returns a 409 when the policy says no. |
| `POST /networking/suggestions/refresh` | none | Reads `BookingProspect` (kind venue, status ≠ disqualified, artist-scoped) `sourceMetadata.discoverySources.*.recentActs`. Runs `splitActNames`. Upserts up to 50 `suggested` band connections on `[artistId, kind, nameKey]`, never touching active/archived rows. Links `NetworkConnectionVenue(relation: played)` when the prospect has `venueId`, otherwise stores it in `sourceMetadata.venues`. Never creates Contacts. Audit `network.suggestions_refreshed {created, updated}`. |

`NetworkingService` holds the queries. It loads everything for an artist in a fixed number of queries (connections, touches+approval status, ledger, venue links, active sprints, open opportunities by venue, recent campaign recipients by contact, opt-outs, prepared-draft count for 7d) and computes the rest in memory with the shared functions. The list is capped at 200. Register it with `NetworkingModule` (imports `ApprovalsModule` and the auth providers the booking module uses) in `app.module.ts`.

**Discovery change (additive, 2 files):** `DiscoveryVenue.recentActs?: string[]`. `TicketmasterVenueDiscoverySource` maps the matching `events[].name`, and `MockVenueDiscoverySource` returns two fixed act names. In `saveDiscovery`, the per-source evidence becomes `{ mode, sourceUrl, recentShows, recentActs: venue.recentActs ?? [] }`. Prospect matching and dates are unchanged.

## 6. Web UI (DESIGN.md tokens, `packages/ui` primitives, 44px)

**Nav:** add `{ href: "/network", label: "Network" }` after Contacts in `packages/shared/src/app-nav.ts`. It is not added to the 8-item phone root, so it appears under **More**. Update `app-nav.test.mjs` if it pins counts.

**`/network` page** (`apps/web/src/app/(app)/network/page.tsx` server loader + `network-client.tsx`):
- `PageHeader`: eyebrow "Booking", title "Network", description "Bands, promoters, venue people, and scene folks worth knowing. This creates a draft. Nothing is sent." The one primary action is **Add connection** (members/owners only).
- Tab row (`overflow-x-auto` inside itself, `min-h-11` tabs): **Start conversations** · **Everyone** · **Suggested (n)**. A line under it reads "N of 5 drafts this week" in `text-[var(--text-muted)]`.
- Each row is a `SurfaceCard padding="sm"` with:
  - the name (`text-lg font-semibold`, `min-w-0 break-words`) and a kind `Badge` (neutral)
  - a warmth Badge: success for hot, accent for warm, neutral for "Cool" or "New"
  - a ledger Badge: violet "They owe you", warning "You owe them"
  - up to 3 `reasons` in `text-sm text-[var(--text-secondary)]`
  - controls: an ask `sb-select` (only asks valid for the kind), `sb-btn-secondary` **Draft hello** / **Draft nudge** (label from nextStep), `sb-btn-ghost` **Log reply** and **Details**
- A `wait`/`stop` row shows its reason in plain words instead of the draft button. Examples: "Draft waiting in Approvals", "Resting until Mar 14" (via `describeTaskDueDate`), "Add an email to start".
- Drafting opens an inline preview with editable subject (`sb-input`) and body (`textarea.sb-input`, 8 rows) and the button **Add to Approvals**. On success: "Waiting in Approvals. Nothing is sent." with a link to `/approvals`.
- **Details** (a `<details>` disclosure) shows touches, ledger with **Add** / **Settle**, introduced-by, linked venues, **Archive**, and **Do not contact**.
- **Suggested** rows show the evidence "On a bill at Tower Theatre (Jan 12)", plus `sb-btn-secondary` **Add to network**, which opens the edit form so a person adds the email, and `sb-btn-ghost` **Dismiss** (→ archived). There is also a `sb-btn-secondary` **Find bands at my target rooms** (→ refresh).
- Viewers see rows and badges but no mutation controls.
- Load failure: "Network could not be loaded. A missing list is not an empty network."

**Dashboard card** (`apps/web/src/app/(app)/dashboard/networking-leads-card.tsx`): `SurfaceCard` with kicker "Networking", title "Start a conversation", and the top 3 `leads` (`limit=3`). Each shows name, kind, and its first reason. The first row's button is `sb-btn-primary` (one primary per block); the rest are secondary and link to `/network#<id>` to draft, with no inline draft on the dashboard. A footer link reads "See your network". The card renders nothing when there are zero leads and zero suggestions. A load error shows the quiet-venues-style alert. It goes after `ComingUpCard` and before `WhatsWorkingCard` in both dashboard layouts in `dashboard/page.tsx`. Fetch it in the existing parallel loader with its own `loadError` flag. All targets are `min-h-11`, and the 390px page must not scroll horizontally.

## 7. File-by-file build list (in order)

1. `prisma/schema.prisma`: enums, 4 models, back-relations (§2).
2. `prisma/migrations/20261214180000_networking_v1/migration.sql`: generated, then `pnpm db:generate`.
3. `packages/shared/src/networking.ts`: constants, zod DTOs, `networkWarmth`, `networkingPriority`, `networkingNextStep`, `splitActNames`, `conversationStarterDraft`, `networkNudgeDraft`, source-key helpers, `NETWORK_ASKS_BY_KIND`, labels.
4. `packages/shared/src/index.ts`: `export * from "./networking";`.
5. `packages/shared/test/networking.test.mjs`.
6. `apps/api/src/booking-agent/venue-discovery-sources.ts`: optional `recentActs` on the type, Ticketmaster, and mock.
7. `apps/api/src/booking-agent/venue-discovery.ts`: `recentActs` in the evidence object.
8. `apps/api/src/networking/networking.service.ts`, `networking.controller.ts`, `networking.module.ts`, and the `app.module.ts` import.
9. `apps/api/test/networking.test.mjs`.
10. `packages/shared/src/app-nav.ts` (+ test fix if needed).
11. `apps/web/src/app/(app)/network/page.tsx`, `network-client.tsx`.
12. `apps/web/src/app/(app)/dashboard/networking-leads-card.tsx` and `dashboard/page.tsx` wiring.
13. Docs: one delivery entry in `docs/codex-handoff.md`, a README feature bullet, and an API table row in `docs/developer-runbook.md`.

Do not edit `first-pitch-approval.ts`, `schemas/approvals.ts`, `approvals.service.ts`, `follow-up-guard.ts`, or `follow-ups.ts`.

## 8. Test plan (`node --test` against `dist`, the repo runner)

**`packages/shared/test/networking.test.mjs`** (pure, fixed `now`):
- Warmth: an empty list is 0. One `reply_logged` at 0d is 30 and at 45d is 15. It caps at 100. A non-executed outbound adds 0.
- Priority: unknown reach gives R=30. 20,000 reach gives R=100. Empty genres give G=50. Two target venues give S=68. `theyOwe=1, weOwe=1` gives Q=70. Promoter ×1.10 is clamped to 100. The goingCold bonus fires only inside 30–120d and below 0.6×peak. `reasons` has at most 3 entries and never says "Shares" when genres are unknown.
- Next step, one case per rule in order:
  - suggested and archived → stop
  - DNC, linked-venue DNC, and opt-out (email and domain) → stop
  - no email → wait
  - open draft → wait
  - 5 prepared in 7d → wait `weekly_cap` with the correct `until`
  - a campaign recipient 13d ago → wait, 15d ago → passes
  - first, they_replied, nudge at 10d, too_soon at 9d, resting until +90d, rested at 90d
  - 3 unanswered starters → stop
- `splitActNames`: "Bad Genes w/ Rad Dad, Low Fi" minus own name gives `["Bad Genes", "Low Fi"]`. "Tom & the Cats" stays whole. Tribute and karaoke are dropped. Results are deduped.
- Templates:
  - every `NETWORK_ASKS_BY_KIND` pair renders a non-empty subject and body
  - no `undefined`/`null`/`${` appears in the output
  - missing facts drop their line
  - a co_bill with introducedBy uses the intro hook
  - the opener line uses ourNextShow only when present
  - every output passes `bookingCopyLintViolations`
- Zod: rejects contactId with contact, sceneRole on a band, an http link, `optOut` on a non-reply, and unknown keys.

**`apps/api/test/networking.test.mjs`** (Nest `Test` module with a stubbed `PrismaService` client and session cookie, like `booking-loop.test.mjs`):
- A viewer can GET and gets 403 on POST/PATCH/prepare.
- `x-artist-id` for a band the operator does not belong to is refused. A contactId/venueId from another artist returns 404.
- prepare:
  - creates exactly one `outbound_email_batch` approval whose payload has only `drafts`, with no `campaign` or `followUp` key
  - sourceKey is `network:<id>:<touchId>`
  - the touch is linked and an audit row is written
- A second prepare while the first is pending returns 409 "Nothing was prepared."
- prepare refuses an opted-out email, a DNC connection, a linked DNC venue, and the weekly cap.
- Log reply with `optOut` writes DNC, `BookingOptOut`, and the `opt_out_added` audit.
- Suggestions refresh: creates suggested rows from `recentActs`, skips own name and existing active rows, never creates a Contact, and is idempotent on a second run.
- Extend the existing venue-discovery test (or add a case) to show `recentActs` is persisted in evidence and dates/matching are unchanged.

**Web/e2e:** run `pnpm test:e2e:mobile-visual`. Add `/network` to the mobile-visual route list if the spec enumerates routes, and check the 390px PNGs for no horizontal scroll and 44px controls.

**Gate:** `pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm manager:eval`.

## 9. Guardrails
Zero auto-send: the only outbound path is `ApprovalsService.createMany` → a person approves → Gmail draft. No scheduler, queue, or Telegram path touches networking. Opt-out and DNC are checked on list and again inside the prepare transaction, and a logged "stop" feeds the shared `BookingOptOut`. `withComplianceHooks` is applied. Reads are open to any role, mutations use `assertCanMutateWorkflow`, and every mutation writes an `auditEvent` in its transaction. One additive migration, no new dependencies.


### Reviewing a changed recipient

The editor supplies the address shown in the preview as `expectedRecipient` on prepare. This is a precondition only. The server still reads the destination from the active band's contact in the transaction. A mismatch, including a changed plus tag, returns 409 before any touch or approval is created. Existing clients that omit the optional field retain the previous behavior.

After a conflict, the editor reads the current connection without resubmitting the note. If the connection is still eligible, the writer can compare both addresses and keep the edited text. Accepting the address only updates the preview. Adding the draft to Approvals is a separate action. Execution rechecks the linked draft and touch. The first manual confirmation fixes the sent time and approved address, even when two people confirm concurrently.

### Finding older connections

Everyone searches the current band's active and archived connections by name or home city. Search is case insensitive and treats percent signs and underscores literally. The directory returns 50 rows by default, newest added first. Send the previous response's `nextCursor` as `after` with the same `search` and `view=all` to load another page. A null cursor means the end. Refresh the search if the anchor no longer matches.

The ranked leads and suggestions views keep their existing candidate limit. Detail and prepare use a direct band-scoped ID lookup, independent of directory position. Follow-up policy, introduction history and weekly draft limits still use the band's full touch history.

### Confirming a manual send

Both Mark sent buttons open a review. The permission-checked, uncached `GET /networking/touches/:touchId/sent-review` reads the executed draft's subject and destination and the contact's current address. It returns only those fields and a review key. Cancel and Escape write nothing. The web client passes the key when confirming, so a changed address or approval requires fresh review. Every client must obtain the key before posting. Missing or malformed keys return 400. A stale review returns 409 and requires a fresh review before another confirmation. A retry with a valid key after a committed write returns the existing receipt. The normal band, permission, execution, timing and single-confirmation checks still apply. Confirmation records the approved destination and never contacts a mail provider.

### Signing a networking note

An owner chooses a signer in Booking Inbox under reply voice. New hellos and nudges use that member's chosen first or full name while it still matches a current member of this artist. Without a valid choice they use the band's name. Templates never infer a second band or home market from the artist's name. The signature is text in the note. Check the actual From mailbox in Gmail.

The editor sends `draftFacts.identityKey` as `expectedIdentityKey` with edited copy. A missing or stale key returns 409 before creating a touch or approval. The operator can copy the text, then reset to review the new identity. For an unedited server-generated draft the API reads the current identity directly. The signature must match on the last line before the compliance footer is added.

New networking approvals keep `networkIdentityKey` outside the Gmail message. A changed identity at approval or execution expires the unclaimed request, preserves its original text and records an audit event. The operator can then review a fresh note subject to the usual limits. Older approvals without a snapshot retain their original checks and need manual signature review. No existing approval is rewritten. Manual send history always refers to the original executed draft.
