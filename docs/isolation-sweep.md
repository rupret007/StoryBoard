# Cross-band isolation sweep

[isolation-sweep.test.mjs](../apps/api/test/isolation-sweep.test.mjs) discovers compiled controllers and checks every declared route for `SessionAuthGuard` or an exact method/path exception. It reads the Nest module graph for global guard providers and checks both class and handler metadata. The current global guard is `CsrfOriginGuard`. The sweep calls handlers with the real membership and role services, a fictional two-band dataset, and fake dependencies. The non-member check requests Band B while the operator's session is set to Band A. The viewer check requests Band A with a viewer membership.

## Controller inventory

**Header** means `CurrentOperator` plus `MembershipService.resolveArtistId` using `x-artist-id`, then the current session band or first membership as fallbacks. All controllers below use `SessionAuthGuard`. Auth uses it on individual session handlers. **Member** means `RolePolicyService.assertCanMutateWorkflow` or an equivalent member minimum. **Owner** means `assertOwner` or a service-side owner check. Each row has route metadata and non-member coverage where applicable, plus viewer denial for band changes. The last column records deeper checks and gaps.

| Controller and route prefix | Band resolution | Write policy | Record-level coverage |
| --- | --- | --- | --- |
| ApprovalsController `/approvals` | Header | Member. Social approval actions also require owner in the service. | List, detail, approve/reject/execute and reconciliation reject cross-band records. Includes calendar-hold approvals. |
| ArtistsController `/artists` | Default slug, then explicit membership | GET has a legacy bootstrap side effect, described below. | Foreign default artist denied. |
| AuditEventsController `/audit-events` | Header | Owner for `GET /audit-events/export`, which records an audit event. | Two-band event feed and export. The export covers masking, CSV quoting and formula safety, date filters, and the row cap. |
| AuthController `/auth` | `me` enumerates the signed-in operator's memberships. Session switch checks the body band. | Logout and session switch affect the current session. | `me` filters memberships and discards a stale band. Viewer session switch succeeds for an owned membership and fails for a foreign band. |
| BookingAdvisorController `/booking-advisor` | Header | Member for generation, feedback and outcomes. Owner for settings. | Latest-run read. Feedback/outcome record IDs untested here. |
| BookingAgentController `/booking-agent` | Header | Owner for tick, reply ingestion, settings, opt-out removal and kill-switch release. Member for engagement and adding opt-outs. | Action/reply lists and statuses, tracked threads, settings, opt-outs and foreign opt-out deletion. Console status, audit and holds. |
| BookingCampaignsController `/booking-campaigns` | Header | Member. Owner required to select immediate delivery. Member to prepare follow-ups; any band role reads `/follow-ups`. | List/detail. Recipient and delivery paths untested here. Follow-up rows are filtered by campaign and prospect band. |
| BookingLoopController `/booking-loop` | Header | Read-only | Existing `booking-loop.test.mjs` covers header, viewer and tenant queries, including venue reminders and recorded pitch history. |
| BookingMarketSprintsController `/market-sprints` | Header | Member | List and foreign detail. Related funnel queries untested here. |
| BookingOpportunitiesController `/booking-opportunities`, `/booking/opportunities` | Header | Member | List/detail, patch and stage transition on foreign IDs, including opportunities in `hold`. Conflict detail, preview and batch reads exclude foreign opportunities, gigs and time off. |
| BookingOpportunitiesController `/booking/opportunities/:id/booked` | Header | Member | Viewer 403 and foreign opportunity 404. |
| BookingProfilesController `/booking-profile` | Header | Member | Band-keyed profile read. |
| BookingProspectsController `/booking-prospects` | Header | Member | List/detail, patch, contact attachment and conversion reject foreign IDs. Discovery provider data untested here. |
| BookingRepliesController `/booking-replies` | Header | Member. Owner for settings. | Inbox list/detail. Sync, analysis and approval preparation internals untested here. |
| CommandsController `/commands` | Header | Member | Route boundary. Individual command handlers and queued work untested here. |
| ContactsController `/contacts` | Header | Member | List/detail/update. Existing `artist-ownership.test.mjs` checks venue links. |
| DashboardController `/dashboard` | Header | Read-only | Stats count only Band A. Approval attention is stubbed and insights internals are untested here. |
| ManagerTodayController `/manager/today` | Header | Any band role reads; member to `POST /prepare` and `POST /feedback`, `/feedback/undo` | Prepare creates pending approvals only through the campaign and follow-up services. Integration test checks that another band's records never appear and that another band cannot prepare this band's campaign. Feedback (done / snooze / never-suggest) is per band, only for an item on this band's current list, never mutes failed sends or replies, never changes the work itself, and is listed back with an undo; `GET /digest` is the in-app daily digest (read-only, never emailed). `manager-today-feedback.test.mjs` covers isolation, roles and the digest. |
| ReplyTriageController `/reply-triage` | Header | Any band role reads; member to `POST /campaign/:id/prepare-reply` | Reads campaign and booking agent replies for the band only. Prepare locks the reply row, refuses another band's reply (404), allows one open answer per reply and creates a pending Gmail-draft approval only. |
| BandRulesController `/band-rules` | Header | Any band role reads `GET /` and `GET /check`; member to `PATCH /`; owner to `POST /approve` | Reads and writes only the selected band's rules row. Every change clears the owner approval and is audited; approval checks the reviewed `updatedAt`. Rules start empty; nothing is invented and nothing is sent. |
| BookingHoldsController `/booking/holds`, `/booking/opportunities/:id/hold`, `/booking/opportunities/:id/release-hold` | Header | Any band role reads holds; member to place or release | Lists and changes only the band's own bookings; writes lock the booking row and refuse another band's (404). Placing checks the band's shows, holds and time off and needs an explicit "hold anyway" to pass them. Nothing is sent and no calendar is written. |
| DealFlowController `/deal-flow` | Header | Any band role reads; member to `POST /start`, `/:id/prepare-counter`, `/:id/accept`, `/:id/pass` | Lists and changes the band's deals only. Every write locks the deal or booking row and refuses another band's records (404). Counters and acceptances are pending Gmail-draft approvals; accepting records the booking like "Booked it" and never sends. |
| EpkController `/epk` | Header | Read-only | Two-band profile selection, foreign header and stale session. Existing `epk-http.test.mjs` checks projection and viewer access. |
| IntegrationsGoogleLinkController `/integrations/google/authorize` | Query band, explicit membership | Owner, including this GET | Foreign and missing bands both return 403 before the artist lookup. |
| IntegrationsStatusController `/integrations/status` | Query band, session or first membership via MembershipService | Read-only | Route boundary. Connection and adapter reads untested here. |
| ManagerController `/manager` | Header | Member for most changes. Owner for settings, eval changes and memory sensitivity changes. | Band-keyed profile read. Existing `member-accounts.test.mjs` covers account links. Remaining Manager service queries are outside this sweep. |
| MembershipsController `/memberships` | Query/body band checked in admin and invite services | Owner for roster/invite reads and administration. Invite acceptance uses token and account email. | Real service role checks for team routes. Existing `membership-invite-roles.test.mjs` covers acceptance. |
| OnboardingController `/onboarding` | Body source band for additional workspace. First workspace requires no memberships. | Additional workspace requires ownership of the source band. | Real service owner check. Existing `onboarding-retry.test.mjs` covers first-workspace eligibility. |
| SetupController `/setup-status` | Header | Read-only | Route boundary. Existing `setup-status.test.mjs` covers viewer selection and non-members. |
| SocialController `/social` | Header. OAuth start also accepts a query band. | Member for media and drops. Owner for approve-and-post and OAuth start. | Foreign post detail rejected. Upload/file and publishing internals untested here. |
| TasksController `/tasks` | Header | Member | List/detail, patch and prerequisite add/remove. Existing `artist-ownership.test.mjs` checks related records. |
| VenuesController `/venues` | Header | Member | List/detail/update, including the schedule PATCH. `PUT /venues/:id/do-not-contact`: member may mark with a reason, owner-only clear; a foreign band's venue is 404. Existing `venue-booking.test.mjs` checks pack and prospect paths; `venue-do-not-contact.test.mjs` checks the flag and every outbound refusal. |
| VenueRelationshipController `/venue-relationships` | Header | Member | Per-band tier, our person (this venue's contacts only) and a history of notes, calls, visits and show outcomes. Viewers read; members write. A foreign band's venue is 404 and its shows cannot take an outcome. `venue-relationship.test.mjs`. |
| GrokBotEscalationsController `/grokbot/escalations` | Header | Member / Owner | Any role reads handoffs and `GET /suggestions` (this band's venues and offers only; never do-not-contact venues or ones already handed off). Members request, withdraw and record a structured result; only an owner approves, and approval is the only step that can reach Grok Bot (existing signed webhook, if configured). Calls and negotiation are refused for do-not-contact venues at request and at approval. A result needs an approved handoff and is recorded once. Briefings carry names and band facts, never phone numbers or emails. A foreign band's handoff is 404. The HMAC callback refuses handoffs that were not approved. `grokbot-handoff.test.mjs`. |
| VenueTargetsController `/venue-targets` | Header | Member | "Pitch these 10" and the call / web-form lane, ranked over this band's venues only, with do-not-contact, in-progress and recently contacted venues left out and band rules flagged. Viewers read; members add a call / web-form task (one per venue, idempotent). A foreign band's venue is 404; DNC and email venues are refused. Nothing contacts anyone. `venue-targets.test.mjs`. |
| WeeklySummaryController `/weekly-summary` | Header | Read-only | Two-band pipeline, tasks, pending approvals, audit and commands. |
| WorkflowNotificationsController `/workflow/notifications` | Header and recipient operator | Viewer may mark their own notification as read. | List/count/mark-read reject foreign band and other-recipient records. |
| WorkflowSettingsController `/workflow` | Header | Owner for escalation, Telegram settings and registration tokens. Viewer may edit their own preferences. | Personal write checks artist/operator key. Owner controls also deny members. |
| EventsController `/events` | Header | Member | List, foreign detail, and `GET /events/calendar` with viewer access and same-window band isolation. Scheduling and logistics records untested here. |
| SongsController `/songs` | Header | Member | List. Import and catalog status internals untested here. |
| SetlistsController `/setlists` | Header | Member | List. Linked songs and change internals untested here. |
| ProjectsController `/projects` | Header | Member | Project detail. Readiness and plan generation untested here. |
| DealsController `/deals` | Header | Member | List. Agreement and delivery details untested here. |
| DocumentTemplatesController `/document-templates` | Header | Owner for create/activate, member for starter pitches and pitch template reads | Agreement template list. Template mutation internals untested here. |
| InvoicesController `/invoices` | Header | Member | List. Payment and update internals untested here. |
| ExpensesController `/expenses` | Header | Member | List. Expense writes untested at the service layer here. |
| SettlementSheetController `/settlement-sheets` | Header | Member to save, read for any member | `GET/PUT /settlement-sheets/:eventId`: a foreign band's show is 404; finalized or voided settlements refuse. `settlement-sheet.test.mjs` covers terms, rounding, splits and isolation. Records only; no payment calls. |
| AdvancePacketController `/advance-packets` | Header | Member / Owner | One show's advance packet built from the accepted deal and the show (contacts by name and role only), plus deposit / balance check-in tasks. Viewers read; members draft and add tasks; only an owner approves, and only the exact unchanged draft (`expectedUpdatedAt` and a fresh rebuild must match). Approving records the review only; no approval request, draft or send. A foreign band's show is 404; a cancelled show refuses changes. `advance-packet.test.mjs`. |
| MemberPayoutsController `/member-payouts` | Header | Member records, owner-only undo | `POST /member-payouts/:settlementId/:bandMemberId/paid` and `/undo`: a foreign band's settlement or member is 404 (locked by a join on both band ids); only finalized settlements. `member-payouts.test.mjs` covers it. Records only; no money movement. |
| SettlementsController `/settlements` | Header | Member | List, plus `POST /settlements/:id/merch`, which adds show merch to a draft gross once (server-recorded, idempotent). Settlement edits and finalization are otherwise untested at the service layer here. |
| LedgerController `/ledger` | Header. CSV also accepts a band in the URL through MembershipService. | Member | `GET /ledger/currencies` lists codes from the resolved band's entries and finalized settlements, including for viewers. Summary, member history, writes, and CSV cover foreign-band records. |
| MerchController `/merch` | Header | Member | Inventory, low-stock alerts, sales and summaries. Viewers can read their band's low-stock list. Foreign item, sale and event IDs cannot be used. |

## Routes with other authentication or write boundaries

| Controller | Session-guard exception and authorization |
| --- | --- |
| AppController | `GET /health`, `/ready`, `/meta` are public diagnostics/product metadata. |
| AuthController | `GET /auth/operator/google/start`, `/auth/operator/google/callback` establish a session via OAuth state. `GET /auth/dev/login` is deployment-gated. |
| GoogleOAuthCallbackController | `GET /auth/google/callback` uses signed state, the matching operator session and a current owner check for the signed band. Existing `google-oauth-callback.test.mjs` covers denial before token exchange. |
| SocialOAuthController | `GET /auth/meta/callback`, `/auth/youtube-publish/callback`, `/auth/tiktok/callback` use signed state, the matching operator and current band ownership. Existing `social-oauth.test.mjs` checks the owner boundary. |
| SocialMediaPublicController | `GET /social/media/:id/public/:token` uses the token for that file. The sweep checks the exception metadata. |
| StripeWebhookController | `POST /integrations/stripe/webhook` verifies the raw-body signature. The sweep checks the exception metadata. |
| TelegramWebhookController | `POST /integrations/telegram/webhook` uses a band-bound `/start` token and checks the webhook secret when configured. The sweep checks the exception metadata. |

The exact viewer-write exceptions are `POST /auth/session/artist`, `PATCH /workflow/preferences` and `PATCH /workflow/notifications/:id/read`. Logout, first-workspace creation and invite acceptance use the operator or invite policies above. `GET /manager/settings` and `GET /booking-advisor/settings` can initialize default settings for the resolved band. The sweep checks non-member denial on those GETs.

## Findings and limits

- Fixed an existence leak in Google authorization. With OAuth configured, the old lookup gave an authenticated non-member 400 for a missing band and 403 for an existing foreign band. Membership and owner checks now run before the lookup.
- `GET /artists/default` is read-only. A missing default band answers 403 "Not a member of this artist", the same as a foreign one, and nothing is created on read. Covered by the sweep.
- BookingAgentController's console reads (`/status`, `/audit`, `/holds`, `/actions`, `/replies`) are covered with two-band data: only the requested band's rows come back, non-members get 403, and non-owner members see masked email addresses.
- `GET /audit-events/export` serves the selected band's newest 10,000 events as CSV by default or as `{ events, truncated }` with `format=json`. The `X-Audit-Truncated` header is available in both formats. Optional `from` and `to` bounds accept inclusive UTC calendar dates (`YYYY-MM-DD`) or ISO timestamps with a timezone. Both formats mask contact information in actor labels and metadata, and redact values for secret-bearing metadata keys. Denied requests skip audit reads and writes. A successful export records `audit_exported` with the format, row count, truncation flag and normalized bounds.
- The fake database exercises selected predicates and top-level rows. Nested Prisma relations, database constraints, transactions under concurrency, provider execution and background jobs require separate verification. The suite reads guard declarations, including module-level `APP_GUARD`, and calls handlers directly. CI provides full-suite and browser coverage.

Run from the repository root after building shared and generating the Prisma client.

```sh
pnpm --filter @storyboard/api exec nest build -b swc
node --test apps/api/test/isolation-sweep.test.mjs
```
