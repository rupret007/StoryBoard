// Recorded floor scores for the reply eval. Set once at baseline; later PRs may
// raise these but never lower them.
//
// Baseline recorded 2026-12-06: 48 fixtures, 43/48 kind, 48/48 on each of
// dates/fee/redirect/bounce, 97.92% overall.
// Raised 2026-12-06 B2: 47/48 kind, 99.58% overall. Only ooo-02-vacation
// remains: its subject literally says "Auto-reply:", which is legitimate
// auto-reply evidence; fixing that one would be fixture tuning, not a reader
// improvement, so we leave it as a documented miss.

const KIND = 47 / 48;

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
