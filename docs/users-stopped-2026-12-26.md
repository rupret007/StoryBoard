# Where the real users stopped · 2026-12-26

**Check approvals first.** At the snapshot, 16 of 21 requests (76%) were
pending. Band 3 had 6 requests, 0 approvals and 0 recorded pitch sends.
Band 1 had 5 approvals and 5 sends, with 0 holds recorded.

Counts only. No name, email, contact, note or amount was read or written down.

**Source.** The nightly backup of the live database taken 2026-12-26 03:21 CT
(`storyboard_demo-20261226T092125Z.dump`), restored into a scratch database that
was dropped afterwards. Counts come from the app's own tables and its activity
log (`AuditEvent`), counted with `scripts/funnel-counts.mjs`. PostHog was
disabled, so these counts cannot identify the last screen anyone visited.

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
| Reply recorded | 2 | 2 |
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

The demo band (Band 2) had 74 events, 1 gig, 1 hold placed and 1 invoice.

## Per person

| Person | Memberships | Activity events | Days active |
| --- | --- | --- | --- |
| 1 | 3 | 78 | 3 |
| 2 | 3 | 143 | 7 |
| 3 | 1 | 2 | 1 |

These account totals include the demo band. Two accounts recorded activity
on multiple days. The third recorded just 2 events on 1 day. The counts below
show where each band stopped. They cannot assign a last action to either
active account.

## Where they stopped

- **Approvals.** Band 3 had 6 of 6 requests pending. Band 1 had 10 of 15
  pending and 5 approved. Requests cover all approval types.
- **Outreach.** Band 1 sent 5 pitches and Band 3 sent 0. Each band recorded
  1 reply. The report counts replies independently of deliveries, so these
  counts cannot establish a response rate.
- **Booking.** All 73 opportunities belonged to Band 1. At the snapshot,
  70 were at `target` and 3 at `outreach`. No real band logged a hold.
- **After a show.** Band 1 had 2 completed gigs, 0 invoices and 0 settlements.
- **Setup.** Band 4 had 0 members and 0 activity events.

The last recorded activity was on 2026-12-22 UTC. The log shows no further
events through the backup cutoff.

## What to check next

Start with whether a returning owner can find a pending request and approve
or reject it. Both active bands had pending requests, and one had no approvals
at all. The counts cannot tell whether anyone saw the requests or chose to
leave them pending. With only 2 accounts active on multiple days, check that
flow before changing it.

## How to repeat this

```bash
# against a restored copy of a backup, never the live database
DATABASE_URL=postgresql://... node scripts/funnel-counts.mjs
```

The script requires `DATABASE_URL`, ignores ambient PostgreSQL connection
settings and runs read-only. It checks output labels and counts and suppresses
database error details. Approved requests include `approved`, `executed` and
`failed`. Holds include placements later released. Shows count only gigs,
and creator counts require a matching gig in the same band. Every step
excludes the demo band.

Run `node --test scripts/test/funnel-counts.test.mjs` to check the report.
