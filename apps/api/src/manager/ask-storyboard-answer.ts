import type { AskStoryBoardCitation } from "@storyboard/shared";
import { z } from "zod";
import { managerAnswerClaimsUnverifiedWrite } from "./manager-write-claim";

type AskIntent =
  | { kind: "pending"; search: string; alias?: string }
  | { kind: "contact"; search: string; weekday: string | null }
  | { kind: "silence"; days: number }
  | { kind: "follow_up"; search: string }
  | { kind: "money" | "next_show" | "overview" };

export const ASK_EVIDENCE_LIMIT = 12;

export type AskEvidence = AskStoryBoardCitation & {
  summary: string;
  // Construct only from code-owned labels and typed fields. CRM prose stays local.
  facts: Record<string, string | number | boolean | null>;
};

const weekday = /\b(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)s?\b/i;
const unquote = (value: string) => value.trim().replace(/^["“']|["”']$/g, "");

export function askIntent(question: string): AskIntent {
  const value = question.replaceAll("’", "'").replace(/[?!.]+$/, "").trim();
  const followUp = /^(?:please )?(?:prepare|draft|propose) (?:an? |the )?follow[- ]?up (?:for|with|to) (.+)$/i.exec(value);
  if (followUp?.[1]) return { kind: "follow_up", search: unquote(followUp[1]) };

  const contact = /\bwho (?:books|handles booking|is the (?:booking )?contact)\b(.*?)\bat\s+(.+)$/i.exec(value);
  if (contact?.[2]) {
    const day = weekday.exec(contact[1] ?? "")?.[1];
    return { kind: "contact", search: unquote(contact[2]), weekday: day ? day[0]!.toUpperCase() + day.slice(1).toLowerCase() : null };
  }

  if (/\b(?:average|avg|typical)\b/i.test(value) && /\b(?:show|gig|settlements?|earnings?|gross|net|make)\b/i.test(value)) return { kind: "money" };
  if (/\bnext (?:confirmed )?(?:show|gig)\b/i.test(value)) return { kind: "next_show" };
  if (/\b(?:haven't|hadn't|hasn't|not|never) (?:yet )?(?:replied|responded|heard back)|\b(?:no repl(?:y|ies)|no response|unanswered|gone quiet)\b/i.test(value)) {
    const days = Number(/\b(\d{1,4})\s*days?\b/i.exec(value)?.[1] ?? 7);
    return { kind: "silence", days: Math.max(1, Math.min(365, days)) };
  }
  const pending = /\bpending (?:for|in|with)\s+(.+)$/i.exec(value);
  if (pending?.[1]) {
    const search = unquote(pending[1]);
    if (/^(?:okc|oklahoma city)$/i.test(search)) return { kind: "pending", search: "Oklahoma City", alias: "OKC" };
    return { kind: "pending", search };
  }
  return { kind: "overview" };
}

export function askEvidenceLinks(evidence: AskEvidence[]): AskStoryBoardCitation[] {
  return evidence.map(({ id, href, label }) => ({ id, href, label }));
}

export function askProviderFacts(evidence: AskEvidence[]) {
  return evidence.map(({ facts }, index) => ({ ref: `R${index + 1}`, facts }));
}

const providerAnswerSchema = z.object({
  answer: z.string().trim().min(1).max(1600),
  citations: z.array(z.string().regex(/^R[1-9]\d?$/)).min(1).max(ASK_EVIDENCE_LIMIT)
}).strict();

export function resolveAskProviderAnswer(output: unknown, evidence: AskEvidence[]) {
  const parsed = providerAnswerSchema.safeParse(output);
  if (!parsed.success) return null;
  const { answer, citations } = parsed.data;
  if (/https?:|www\.|\]\(|<\w|\b(?:file|data|javascript):/i.test(answer) || managerAnswerClaimsUnverifiedWrite(answer)) return null;
  const unique = [...new Set(citations)];
  const indices = unique.map((ref) => Number(ref.slice(1)) - 1);
  if (indices.some((index) => !evidence[index])) return null;
  const marks = [...answer.matchAll(/\[\[(R[1-9]\d?)\]\]/g)].map((match) => match[1]);
  if (marks.some((mark) => !mark || !unique.includes(mark)) || unique.some((ref) => !marks.includes(ref))) return null;
  return {
    answer: answer.replace(/\[\[(R[1-9]\d?)\]\]/g, (_, ref: string) => `[${unique.indexOf(ref) + 1}]`),
    citations: askEvidenceLinks(indices.map((index) => evidence[index]!))
  };
}
