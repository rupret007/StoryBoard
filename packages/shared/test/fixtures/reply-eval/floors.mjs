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

// Harder set (32 fixtures in hard-fixtures.mjs). First-run baseline 2026-12-06
// D1: kind 17/32, dates 30/32, fee 31/32, redirect 32/32, bounce 32/32,
// overall 88.75%. Raised 2026-12-06 D4: kind 19/32, overall 90.0%. Closed
// hard-multi-04 (yes plus a draw question) and hard-instr-02 (we don't book).
// Raised 2026-12-06 #240: kind 22/32. Raised again 2026-12-06 after merging
// #240 with a joke fee mocked against the room: kind 25/32, fee 32/32,
// overall 94.375%. Closed hard-sarc-02. Floors only rise;
// frozen fixtures were not edited. Later PRs may only raise these.
const HARD_KIND = 25 / 32;
const HARD_DATES = 30 / 32;
const HARD_FEE = 32 / 32;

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
