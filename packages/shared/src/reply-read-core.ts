/**
 * Decisions the Gmail reader, the logged reader, and the booking classifier
 * share. A phrase is nurture or a links ask in one place, so the readers
 * cannot drift apart.
 */

/** Same later-words the Gmail reader uses for "in the spring" and "try again". */
const HEAR_LATER = /\b(?:(?:try|check|reach out|circle back|ask) (?:us )?(?:again )?(?:in|next|later|after)|(?:in|for) (?:the )?(?:spring|summer|fall|autumn|new year|next year)|later (?:this|in the) year|(?:after|in) (?:feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?))\b/i;
const LINKS_NOUN = /\b(?:demo|samples?|recordings?|epk|press kit)\b/i;
const LINKS_CUE = /\b(?:send|share|(?:love|want|like|need) to (?:hear|see|get|check))\b/i;

/** "We'd love to hear from you in the spring" is a later note, not interest. */
export function hearsFromYouLater(text: string): boolean {
  if (!/\bhear from you\b/i.test(text)) return false;
  const without = text.replace(/\bhear from you\b/gi, " ");
  if (LINKS_NOUN.test(without)) return false;
  return HEAR_LATER.test(text);
}

/** "I'd really love to hear your demo" (also samples and recordings) is a links ask. */
export function asksForLinks(text: string): boolean {
  return LINKS_CUE.test(text) && LINKS_NOUN.test(text);
}
