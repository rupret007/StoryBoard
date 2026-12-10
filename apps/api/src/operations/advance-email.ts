import { createHash } from "node:crypto";
import { ConflictException } from "@nestjs/common";
import { z } from "zod";
import type { Prisma } from "../generated/prisma/client";
import { readAdvancePacketFacts } from "./advance-packet-facts";

const PREFIX = "advance-email:";
const ATTEMPT_SUFFIX = ":attempt:";
const email = z.email();

export async function advanceEmailAttemptKey(tx: Prisma.TransactionClient, artistId: string, fingerprint: string) {
  const rejected = await tx.approvalRequest.count({ where: {
    artistId, status: "rejected",
    OR: [{ sourceKey: fingerprint }, { sourceKey: { startsWith: `${fingerprint}${ATTEMPT_SUFFIX}` } }]
  } });
  return rejected ? `${fingerprint}${ATTEMPT_SUFFIX}${rejected}` : fingerprint;
}

export function planAdvanceEmail(facts: Awaited<ReturnType<typeof readAdvancePacketFacts>>) {
  const { event, fresh, input, recipient } = facts;
  if (event.type !== "gig" || event.status !== "confirmed" || !event.startsAt) {
    return { problem: "Confirm the show and save its date before drafting an advance email." } as const;
  }
  if (!event.venue) return { problem: "Link the venue before drafting an advance email." } as const;
  if (event.venue.doNotContact) return { problem: "This venue is marked do not contact." } as const;
  const to = recipient?.trim();
  if (!email.safeParse(to).success || !to) return { problem: "Add an email to the deal or the venue contact." } as const;
  if (!fresh.venueQuestions.length) return { problem: "The venue logistics are complete." } as const;
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: facts.zone, month: "short", day: "numeric", year: "numeric"
  }).format(event.startsAt);
  const message = {
    to,
    subject: `Show advance · ${input.bandName} · ${day}`.replace(/\s+/g, " "),
    body: [
      "Hi,", "",
      `Could you confirm these details for ${input.bandName} at ${event.venue.name} on ${day}?`,
      "Please put each answer on its own labeled line.", "",
      ...fresh.venueQuestions.map((question) => `- ${question}`),
      "", "Thanks,", input.bandName
    ].join("\n")
  };
  const draft = { venueId: event.venue.id, message };
  const digest = createHash("sha256").update(JSON.stringify([event.opportunityId, event.title, draft])).digest("hex");
  return { fingerprint: `${PREFIX}1:${event.id}:${digest}`, draft };
}

/** A saved approval's recipient and questions must still match the show before Gmail drafts it. */
export async function assertAdvanceEmailCurrent(
  tx: Prisma.TransactionClient, artistId: string,
  approval: { sourceKey: string | null; actionType: string; eventId: string | null }
) {
  if (!approval.sourceKey?.startsWith(PREFIX)) return;
  if (approval.actionType !== "outbound_email_batch" || !approval.eventId) {
    throw new ConflictException("The advance email is missing its show.");
  }
  const plan = planAdvanceEmail(await readAdvancePacketFacts(tx, artistId, approval.eventId));
  const fingerprint = approval.sourceKey.replace(/:attempt:[1-9]\d*$/, "");
  if ("problem" in plan || plan.fingerprint !== fingerprint) {
    throw new ConflictException("The show or contact changed. Prepare a new advance email.");
  }
}
