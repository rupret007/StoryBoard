# Where the real users stopped · 2026-12-26

Counts only. No name, email, contact, note or amount was read or written down.

**Source.** The nightly backup of the live database taken 2026-12-26 03:21 CT
(`storyboard_demo-20261226T092125Z.dump`), restored into a scratch database that
was dropped afterwards. Counts come from the app's own tables and its activity
log (`AuditEvent`), read with `scripts/funnel-counts.mjs` and re-run against
the same dump on 2026-12-26 after the script was corrected. PostHog has no key
in this environment, so there is no per-visit data; this is what the app itself
recorded.

Bands are numbered in creation order. Band 2 is the seeded demo band and is left
out of the step counts.

## Totals

| Count | Value |
| --- | --- |
| Login accounts | 3 |
| Bands | 4 (1 demo, 3 real) |
| Bands with no member at all | 1 |
| Memberships | 7 (5 owner, 1 member, 1 viewer) |
| Activity-log events | 260, on 10 UTC days, 2026-12-05 to 2026-12-22 |
| Events after 2026-12-22 | 0 |

## Steps reached (real bands only)

| Step | Bands | Rows |
| --- | --- | --- |
| Band created | 3 | 3 |
| Band has an owner | 2 | 4 |
| Booking profile saved | 2 | 2 |
| Contacts added | 2 | 158 |
| Market sprint created | 2 | 3 |
| Prospects added | 2 | 176 |
| Campaign drafted | 2 | 16 |
| Approval requested | 2 | 21 |
| Approval approved | 1 | 5 (16 of 21 still pending) |
| Pitch sent | 1 | 5 (11 of 16 deliveries still pending) |
| Reply received | 2 | 2 |
| Opportunity created | 1 | 73 (70 still at `target`, 3 at `outreach`) |
| Hold placed | 0 | 0 |
| Show created | 1 | 2 (both `completed`) |
| Invoice created | 0 | 0 |
| Settlement created | 0 | 0 |
| Social post created | 1 | 3 |
| Manager chat started | 0 | 0 |

## Per band

| Band | Members | Owners | Contacts | Venues | Songs | Prospects | Campaigns | Approvals asked | Approvals approved | Pitches sent | Replies | Opportunities | Shows | Invoices | Activity events |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 3 | 2 | 104 | 75 | 19 | 128 | 15 | 15 | 5 | 5 | 1 | 73 | 2 | 0 | 137 |
| 3 | 2 | 2 | 54 | 0 | 0 | 48 | 1 | 6 | 0 | 0 | 1 | 0 | 0 | 0 | 49 |
| 4 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

Band 2 is the demo band: 74 events, 1 gig (a calendar event of another type is
not counted as a show), 1 hold placed, 1 invoice.

## Per person

| Person | Memberships | Activity events | Days active |
| --- | --- | --- | --- |
| 1 | 3 | 78 | 3 |
| 2 | 3 | 143 | 7 |
| 3 | 1 | 2 | 1 |

## Where they stopped

1. **At the approval step.** 21 approvals were asked for and 16 were never
   decided. Band 3 asked for 6 and approved none, so it never sent a pitch.
   Band 1 asked for 15 and approved 5.
2. **At pitch to booking.** 5 pitches went out and 2 replies came back. No hold
   was ever placed. 70 of 73 opportunities never left `target`.
3. **Before money.** Band 1 has 2 completed shows and 0 invoices and 0
   settlements. No real band ever opened an invoice or settled a show.
4. **At the first step, once.** Band 4 exists with no member and no activity,
   created 2026-12-13.
5. **In time.** The last activity-log event is 2026-12-22 (UTC). Nothing in the
   four days since.

Person 3 accepted one invite (2 events on 2026-12-17) and did nothing else.

## What this suggests for what to fix next

- **Approvals are the biggest stop.** Two thirds of approvals are still
  pending, and one band never got past them. Finding out why an approval is not
  decided (the card, the notice, or the person not coming back) is the first
  thing to look at.
- **The money step is unused.** Shows were completed and never invoiced or
  settled. Either nobody found it or it is too much work.
- **A band with no member is a bug to chase.** A band row with no owner matches
  the known "Get started" server error.
- **The numbers are small.** Three login accounts and four bands. One of the
  two active people did most of the work (143 of 260 events), so treat this as
  a lead, not a pattern.

## How to repeat this

```bash
# against a restored copy of a backup, never the live database
DATABASE_URL=postgresql://... node scripts/funnel-counts.mjs
```

`DATABASE_URL` is required: with no fallback to the PostgreSQL defaults, the
command cannot count a database other than the one it names.

The script runs read-only, selects only counts and fixed labels, and refuses to
print a row that holds anything else. An approval counts as approved only when
its status is `approved`, `executed` or `failed`; a hold counts when the
activity log says it was placed, not only while it is still held; a show is a
gig; the demo band is left out of every step. Its test is
`node --test scripts/test/funnel-counts.test.mjs`.
