// Booking-funnel reply eval scorer.
//
// No network. Given a frozen set of fixtures (subject, body, received date,
// from) and a reader function, scores how well the reader read each of the
// five fields a human booker cares about: kind, dates, fee, redirect, bounce.

import type { CampaignReplyKind, CampaignReplyMessage } from "./campaign-reply-read";

export const REPLY_EVAL_FIELDS = ["kind", "dates", "fee", "redirect", "bounce"] as const;
export type ReplyEvalField = (typeof REPLY_EVAL_FIELDS)[number];

export type ReplyEvalExpected = {
  kind: CampaignReplyKind;
  dates: readonly string[];
  proposedFeeMinor: number | null;
  redirectEmail: string | null;
  bounce: "hard" | "soft" | null;
};

export type ReplyEvalFixture = {
  id: string;
  note: string;
  message: CampaignReplyMessage;
  expected: ReplyEvalExpected;
};

export type ReplyEvalActual = {
  kind: CampaignReplyKind;
  dates: readonly string[];
  proposedFeeMinor: number | null;
  redirectEmail: string | null;
  bounce: "hard" | "soft" | null;
};

export type ReplyEvalCase = {
  id: string;
  note: string;
  fields: Record<ReplyEvalField, boolean>;
  expected: ReplyEvalExpected;
  actual: ReplyEvalActual;
};

export type ReplyEvalFieldScore = { correct: number; total: number; accuracy: number };

export type ReplyEvalSummary = {
  total: number;
  fieldAccuracy: Record<ReplyEvalField, ReplyEvalFieldScore>;
  overall: number;
  cases: ReplyEvalCase[];
};

function sameDates(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function sameEmail(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function compareReplyEval(expected: ReplyEvalExpected, actual: ReplyEvalActual): Record<ReplyEvalField, boolean> {
  return {
    kind: actual.kind === expected.kind,
    dates: sameDates(actual.dates ?? [], expected.dates ?? []),
    fee: (actual.proposedFeeMinor ?? null) === (expected.proposedFeeMinor ?? null),
    redirect: sameEmail(actual.redirectEmail ?? null, expected.redirectEmail ?? null),
    bounce: (actual.bounce ?? null) === (expected.bounce ?? null)
  };
}

export function scoreReplyEval(
  fixtures: readonly ReplyEvalFixture[],
  read: (message: CampaignReplyMessage) => ReplyEvalActual
): ReplyEvalSummary {
  const field: Record<ReplyEvalField, ReplyEvalFieldScore> = {
    kind: { correct: 0, total: 0, accuracy: 0 },
    dates: { correct: 0, total: 0, accuracy: 0 },
    fee: { correct: 0, total: 0, accuracy: 0 },
    redirect: { correct: 0, total: 0, accuracy: 0 },
    bounce: { correct: 0, total: 0, accuracy: 0 }
  };
  const cases: ReplyEvalCase[] = [];
  for (const fixture of fixtures) {
    const actual = read(fixture.message);
    const fields = compareReplyEval(fixture.expected, actual);
    for (const key of REPLY_EVAL_FIELDS) {
      field[key].total += 1;
      if (fields[key]) field[key].correct += 1;
    }
    cases.push({ id: fixture.id, note: fixture.note, fields, expected: fixture.expected, actual });
  }
  for (const key of REPLY_EVAL_FIELDS) {
    const score = field[key];
    score.accuracy = score.total === 0 ? 0 : score.correct / score.total;
  }
  const sum = REPLY_EVAL_FIELDS.reduce((acc, key) => acc + field[key].accuracy, 0);
  const overall = sum / REPLY_EVAL_FIELDS.length;
  return { total: fixtures.length, fieldAccuracy: field, overall, cases };
}

export function formatReplyEvalSummary(summary: ReplyEvalSummary): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const lines = [
    `Fixtures: ${summary.total}`,
    "Per-field accuracy:"
  ];
  for (const key of REPLY_EVAL_FIELDS) {
    const score = summary.fieldAccuracy[key];
    lines.push(`  ${key.padEnd(8)} ${score.correct}/${score.total}  ${pct(score.accuracy)}`);
  }
  lines.push(`Overall: ${pct(summary.overall)}`);
  return lines.join("\n");
}

export function listReplyEvalMisses(summary: ReplyEvalSummary): string {
  const misses = summary.cases.filter((c) => REPLY_EVAL_FIELDS.some((f) => !c.fields[f]));
  if (!misses.length) return "No misses.";
  const lines = ["Misses:"];
  for (const c of misses) {
    const wrong = REPLY_EVAL_FIELDS.filter((f) => !c.fields[f]);
    lines.push(`  ${c.id} [${wrong.join(",")}]`);
    for (const f of wrong) {
      const exp = describeField(f, c.expected);
      const got = describeField(f, c.actual);
      lines.push(`    ${f}: expected ${exp}, got ${got}`);
    }
  }
  return lines.join("\n");
}

function describeField(field: ReplyEvalField, side: ReplyEvalExpected | ReplyEvalActual): string {
  switch (field) {
    case "kind": return side.kind;
    case "dates": return JSON.stringify(side.dates ?? []);
    case "fee": return side.proposedFeeMinor === null ? "null" : String(side.proposedFeeMinor);
    case "redirect": return side.redirectEmail ?? "null";
    case "bounce": return side.bounce ?? "null";
  }
}
