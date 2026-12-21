// Protected tokens match the PR 16 fixer, plus the shapes Scenario 11 keeps as written:
// hyphenated proper names (Jean-Luc, Winston-Salem), numeric ranges (7-10 PM, $300-500) and month-day dates.
const protectedShapes = /((?:https?:\/\/|www\.)[^\s<>"“”]+|[\w.!#$%&'*+/=?^_`{|}~-]{1,64}@[\w.-]+\.\w+|\b\d{4}-\d{2}-\d{2}\b|(?<![\w&])[#@][\p{L}\p{N}_-]+|(?<!\d)(?:\+?1[ .-])?(?:\(\d{3}\)[ .-]?|\d{3}[-.\u2010-\u2015])\d{3}[-.\u2010-\u2015]\d{4}(?!\d)|\b\p{Lu}[\p{L}]+(?:[-\u2010\u2011]\p{Lu}[\p{L}]+)+\b|\$?\d+(?:\.\d+)?[ \t]*[-\u2010-\u2015\u2212][ \t]*\$?\d+|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*-\d{1,2}\b)/giu;
const DASH = /[-\u2010-\u2015\u2212]/u;

/** True when prose outside the protected shapes still contains a dash. */
export function hasProseDash(text: string) {
  // A dash that opens a list line is a bullet, the same way the PR 16 fixer reads it.
  const prose = text.replace(/(^|\n)([ \t]*)[-\u2010-\u2015\u2212][ \t]+(?=\S)/g, "$1$2");
  return DASH.test(prose.split(protectedShapes).filter((_, i) => i % 2 === 0).join(" "));
}
import { finding } from "../copy";
import type { Check, GuardrailFix } from "../types";

export const formatting: Check = ({ body, subject, intent }, ctx) => {
  const issues = [];
  const fix: GuardrailFix = { kind: "apply_transform", label: "Remove dashes", transform: "strip_dashes" };
  // Drafts written before pitch intent existed (and replies, whose subject comes from the
  // original thread) only warn, so drafts already waiting keep approving as before. A pitch
  // that declares its intent is held to the band's no dash rule.
  const dashSeverity = intent && !ctx.reply ? "block" : "warn";
  if (ctx.noDashes) {
    if (subject && hasProseDash(subject))
      issues.push(finding("dash_in_subject", "Remove dashes from the subject", "Your band’s writing rules leave out dashes.", dashSeverity, fix));
    if (hasProseDash(body))
      issues.push(finding("dash_in_prose", "Remove dashes from the message", "Keep links, dates, names and ranges as written.", dashSeverity, fix));
  }
  if (body.split(/\n\s*\n/).some(p => p.length > 450 || (p.match(/[.!?]+(?:\s|$)/g)?.length ?? 0) > 4))
    issues.push(finding("wall_of_text", "Break up the long paragraph", "Short paragraphs are easier to read on a phone.", "warn"));
  if (body.split("\n").some(line => /https?:\/\//i.test(line) && !/^https?:\/\/\S+$/i.test(line.trim())))
    issues.push(finding("link_not_on_own_line", "Give each link its own line", "Make links easier to tap.", "warn"));
  if (/\S[^\n]*\n[ \t]*(?:[•*-]|\d+\.) /u.test(body))
    issues.push(finding("list_without_blank_lines", "Space out the list", "Add blank lines around list items.", "warn"));
  const closing = body.trim().match(/(?:^|\n)(thanks|best|cheers|regards|sincerely|thank you)[!,]?\s*\n([^\n]+)$/i);
  if (closing && ctx.signerName && ![ctx.signerName, ctx.bandName].some(name => name && name.trim() === closing[2]!.trim()))
    // Drafts saved before pitch intent existed keep approving as before; a signer mismatch only warns for them.
    issues.push(finding("sender_persona_mismatch", "Check the signature", "The name differs from your band’s saved signer.",
      intent && !ctx.reply ? "block" : "warn"));
  if (closing && ctx.signOff && !ctx.signOff.toLowerCase().includes(closing[1]!.toLowerCase()))
    issues.push(finding("signoff_differs", "Check your closing", "This differs from your usual sign-off.", "warn"));
  return issues;
};
