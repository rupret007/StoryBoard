// Recorded floor scores for the reply eval. Set once at baseline; later PRs may
// raise these but never lower them.
//
// Baseline recorded 2026-12-06: 48 fixtures, 43/48 kind, 48/48 on each of
// dates/fee/redirect/bounce, 97.92% overall.
// Raised 2026-12-06 B2: 47/48 kind, 99.58% overall. Only ooo-02-vacation
// remains: its subject literally says "Auto-reply:", which is legitimate
// auto-reply evidence; fixing that one would be fixture-tuning, not a reader
// improvement, so we leave it as a documented miss.
// Raised 2026-12-06 D1: 48/48 kind, 100% overall. General rule: auto-reply
// wording plus away or return wording reads as out of office. Frozen fixtures
// were not edited.

const KIND = 48 / 48;

export const REPLY_EVAL_FLOORS = Object.freeze({
  overall: (KIND + 4) / 5,
  fields: Object.freeze({
    kind: KIND,
    dates: 1,
    fee: 1,
    redirect: 1,
    bounce: 1
  })
});

// Harder set (34 fixtures in hard-fixtures.mjs). First-run baseline 2026-12-06
// D1: kind 17/32, dates 30/32, fee 31/32, redirect 32/32, bounce 32/32,
// overall 88.75%. Raised 2026-12-06: kind 34/34, dates 34/34, fee 34/34,
// overall 100% after combining origin/main 55300b2 (#257 held-elsewhere,
// plus #246 closed calendar / hard-sarc-01 and hard-sarc-04, packed-calendar
// fee/date fixtures hard-multi-08 and hard-multi-09, and earlier #249/#250)
// with this branch's week-of rule. Frozen fixtures were not edited. Later
// overall 100% after combining origin/main 49bb934 (#259 maybe-night, plus
// #257 held-elsewhere, #246 closed calendar / hard-sarc-01 and hard-sarc-04,
// packed-calendar fee/date fixtures hard-multi-08 and hard-multi-09, and
// earlier #249/#250) with this branch's night-taken rule. Night-taken is
// not in the 34 harder fixtures. Frozen fixtures were not edited. Later
// PRs may only raise these.
const HARD_KIND = 34 / 34;
const HARD_DATES = 34 / 34;
const HARD_FEE = 34 / 34;

export const REPLY_EVAL_HARD_FLOORS = Object.freeze({
  overall: (HARD_KIND + HARD_DATES + HARD_FEE + 2) / 5,
  fields: Object.freeze({
    kind: HARD_KIND,
    dates: HARD_DATES,
    fee: HARD_FEE,
    redirect: 1,
    bounce: 1
  })
});
