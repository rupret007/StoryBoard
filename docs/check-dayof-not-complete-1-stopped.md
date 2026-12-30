# Day-of headline outside check, December 26, 2026

**PASS, no defects.** The tester saved this verdict in
`bandduder-1224/dayof-not-complete-1/verdict.json` under `~/work/state/checks/`.
On December 27 all 15 cited files were present and nonempty. There was no
`dayof-not-complete.json` ledger or later round for the original item.
This note records the result for `fw-check-stopped-dayof-not-complete-day`.
The cause of the missing ledger entry is unknown.

## Why the original check needs no repeat

The saved evidence covers the reported fault and both neighboring states.
With the clock at 10 AM Central and no checkpoints left, the phone and desktop
pages both read “Show starts Sat, Dec 26, 2026, 4:00 PM CST.”
The tester saw the same time after reload and back navigation.

| State | Evidence in the original round | Result |
| --- | --- | --- |
| Six hours before | `raw/mobile-360.txt`, `raw/desktop-360.txt` | Start time with no completion message |
| In progress | `raw/mobile--20_80.txt` | Stay on the event until curfew |
| Ended | `raw/mobile--180_-40.txt` | Sequence complete and post-show work due |

The archived `raw/builder-headline-test-on-0c3f5592.txt` shows the six-hour
case failed because it told the viewer to finish post-show work. The started
and ended cases passed. The fixed build passed both tests in
`raw/builder-headline-test.txt`.

The day-of source and regression test at `7b9a71f7` match the fix merged in
`59ed8ada` (#496). Running `node --test apps/api/test/event-day-of-headline.test.mjs`
again passed both tests, including the case with a past load-in.
The original tester used one signed-in viewer. A second account was unavailable,
but the viewer could see all three states required for this check.

## Review of the record, December 29, 2026

The outside check of `fw-check-stopped-dayof-not-complete-day` stopped in
`fw-check-stopped-dayof-not-complete-day-` without a recorded round or verdict.
The PASS above belongs to the original day-of check only.

No repeat is needed for `fw-check-stopped-fw-check-stopped-dayof`. The worker
needed an explanation of the missing round. Commit `e3ddc68e` (#552) already
preserves the original verdict, the evidence for each state and the gap in
the ledger. The stopped review leaves that record intact.

At `6b54a711`, the day-of source and headline test still matched `59ed8ada`.
Both tests passed again. A separate call to `deterministicEventDayOf` for a
4 PM Central show on December 26 with a 6 PM end and no checkpoints showed
the start time at 10 AM, the curfew guidance at 4:20 PM and the post-show
message at 7 PM. The original tester files were unavailable here, so this
review could verify the headlines but could not recount the archived files.
