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
// overall 88.75%. Raised 2026-12-06 after merging origin/main (#237, #240,
// #241) into this branch: kind 26/32, dates 32/32, overall 95.625%. Closed
// hard-instr-05 (order to treat as a bounce; they said yes to a named night)
// on top of #237 yes-plus-question / we-don't-book, #240 Spanish/Portuguese /
// see-below / press-kit, and #241 French/German dates. Frozen fixtures were
// not edited. Later PRs may only raise these.
const HARD_KIND = 26 / 32;
const HARD_DATES = 32 / 32;
const HARD_FEE = 31 / 32;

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
