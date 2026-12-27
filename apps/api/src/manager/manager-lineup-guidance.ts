/**
 * Where a bandleader records who plays.
 *
 * A band adds people on Band profile, not in Manager. A band whose recorded
 * people are all inactive reactivates them there; telling that band to add
 * people invites duplicates. Every Manager answer about availability, the
 * lineup, or a venue package uses this one wording when nobody is active.
 */
export type ManagerLineupFacts = { members: readonly unknown[]; inactivePeople?: number };

export function managerLineupGuidance(facts: ManagerLineupFacts): { reason: string; nextStep: string } | null {
  if (facts.members.length) return null;
  if (facts.inactivePeople) {
    return {
      reason: "Every recorded person is inactive, so no active lineup is available.",
      nextStep: "Open Band profile and tap Reactivate for each person who plays."
    };
  }
  return {
    reason: "No active lineup is recorded.",
    nextStep: "Open Band profile and add each person who plays."
  };
}

/**
 * "Who is available?", "Who is in our active lineup?" and "What’s our lineup?"
 *
 * "Available" has to be what the who-clause says. "Who is the contact at Harbor
 * Hall, and which dates are available?" asks about a venue, not about who plays.
 */
export function managerQuestionAsksWhoIsAvailable(question: string) {
  const text = question.replaceAll("’", "'");
  return /\bwho(?:'s| is| are)\s+(?:(?:all|also|actually|really|still|not|even|definitely|probably|likely|going to be)\s+)*(?:available|availability)\b/i.test(text)
    || /\b(?:who(?:'s| is| are)\b[^?]*\b(?:in|on)|what(?:'s| is))\s+(?:the|our|this)\s+(?:(?:active|current)\s+)?lineup\b/i.test(text);
}

/**
 * An availability or lineup question is answered from records only when nobody
 * is active. With active people the provider reads each recorded response for
 * the show, so the question has to keep reaching it.
 */
export function managerQuestionNeedsRecordedLineupAnswer(question: string, facts: ManagerLineupFacts) {
  return facts.members.length === 0 && managerQuestionAsksWhoIsAvailable(question);
}
