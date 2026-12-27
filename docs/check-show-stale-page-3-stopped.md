# Outside check of `show-stale-page`, round 3: what the stop means

Item: `show-stale-page` (fix). Checked commit: `40faeb13` "Codex draft: show-stale-page (#526)".
Records read on 2026-12-27 from `/home/rupret007/work/state/checks/bandduder-1224/`.
This note changes no code. It was written by the second attempt of
`fw-check-stopped-show-stale-page-show-s`, from the records only; it did not run the app or the tester.

## The stop

Round 3 (`show-stale-page-3/`, tester cursor, 06:46 to 06:54) did not end early. The tester
finished and wrote a verdict:

- `show-stale-page-3/tester-output.json`: `"subtype":"success"`, `is_error:false`, 438,928 ms.
- `show-stale-page-3/verdict.json`: `FIX`, with two defects.

The `check-item` wrapper did not write the round into `show-stale-page.json` when the tester
ended. That is the "stopped without a recorded round" this item is about.

## The round is now on record

`show-stale-page.json` has four rounds. Round 3 is there now:

| # | verdict | was | sha | at | folder |
| --- | --- | --- | --- | --- | --- |
| 1 | FIX | | `5cd8a557` | 03:26:14 | `show-stale-page-1` |
| 2 | SETUP | | `7b359940` | 03:56:54 | `show-stale-page-2` |
| 3 | SETUP | FIX | `40faeb13` | 06:54:11 | `show-stale-page-3` |
| 4 | UNFINISHED | | `40faeb13` | 07:07:02 | `show-stale-page-4` |

Round 3 was **not** written by the wrapper. It was added by hand by the worker that ran the
round (the first attempt of this item), who also changed the verdict from `FIX` to `SETUP` and
gave the reason in the round's `why`. Anyone relying on it should know it is a hand-written
entry; the tester's own `verdict.json` in the folder still says `FIX`.

## Why this stop needs nothing

The two defects in round 3 are the same fault seen at two sizes: every "Save event details" in
Manage readiness details returned `400 Unrecognized key: "expectedUpdatedAt"`, including a
first save by the person with the current page. The save never reached the stale check, so the
round says nothing about whether a stale save is refused.

The round's `why` gives the cause: the API for that round was started from a stale
`packages/shared` build whose strict `eventPatchSchema` had no `expectedUpdatedAt`.

Round 4 (`show-stale-page-4/`, same sha `40faeb13`) is consistent with that cause. On the app
as it was then running:

- neither of its two notes files contains a `400`; the stale saves returned `409` with the
  bandmate message (`run-notes.txt`, `run-rest-notes.txt`);
- the paths named in round 1's defect, where a typed value used to survive an unrelated page
  refresh and then overwrite a bandmate's save, were refused and the first person's value
  stayed after reload: add merch, save another show, and the show-card timezone
  (`run-rest-notes.txt`);
- the "Generate advance checklist" step of that path was not exercised: the tester logged
  `no Generate advance checklist button on sam card`. The save after it was refused, but the
  refresh that step was meant to cause did not happen.

So there is no defect in the work to fix on account of round 3, and nothing further to do
about the missing record: it is in the ledger.

## What is still open

`show-stale-page` has no `PASS` or `FIX` from a finished `check-item` run.

- Round 1 was `FIX` against `5cd8a557`; the builder's answer is `40faeb13`, which is what
  rounds 3 and 4 ran against.
- Round 4 is `UNFINISHED`. It has no `verdict.json`, its `tester-output.json` is empty, and
  its last step died with `Target page, context or browser has been closed`. The ledger gives
  one reason: "the code changed while the tester was at work". `d8a19ccb` landed on this
  branch at 06:52:38, before round 4 started at 06:57; the record does not say what else moved.
- Round 4's partial evidence is in favour of the fix, not against it. That is not a verdict.

The next step is one more `check-item show-stale-page` run on a branch that is not moving.
That takes 10 to 40 minutes and was not run for this note.

## Re-deriving this note

From `/home/rupret007/work/state/checks/bandduder-1224/`:

```
python3 -I -c "import json;d=json.load(open('show-stale-page.json'));[print(i,r['verdict'],r.get('was',''),r['sha'][:8],r['at'],r['folder'].rsplit('/',1)[1]) for i,r in enumerate(d['rounds'],1)]"
grep -c 400 show-stale-page-4/run-notes.txt show-stale-page-4/run-rest-notes.txt
ls show-stale-page-4/verdict.json; wc -c show-stale-page-4/tester-output.json
```

Observed: rounds `1 FIX`, `2 SETUP`, `3 SETUP (was FIX)`, `4 UNFINISHED`; `0` lines with `400`
in each round 4 notes file; no `verdict.json` in round 4; `0` bytes in its `tester-output.json`.
