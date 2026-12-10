import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  dealTaskKey,
  paymentReminderSpecs,
  readAdvanceReply,
  type AdvancePacket
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { AdvancePacketStatus } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

import { readAdvancePacketFacts } from "./advance-packet-facts";
import { advanceEmailAttemptKey, planAdvanceEmail } from "./advance-email";
import { renderTextPdf } from "./simple-pdf";

type Db = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

/** JSONB reorders object keys, so compare packets with keys sorted. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
const samePacket = (saved: unknown, fresh: AdvancePacket) => canonical(saved) === canonical(fresh);

const iso = (date: Date | null) => date?.toISOString() ?? null;
const CHANGED = "The show or deal changed since this draft. Regenerate it and review it again.";

/**
 * Advance packet and payment check-ins for one show. The packet is built
 * from the deal and the show and stays a draft until an owner approves it;
 * approving records the review only. Reminder tasks are for a person to
 * check. Nothing here sends, signs or moves money.
 */
@Injectable()
export class AdvancePacketService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService
  ) {}

  private db() {
    return this.prisma.client as unknown as Db;
  }

  private view(facts: Awaited<ReturnType<typeof readAdvancePacketFacts>>, saved: { status: AdvancePacketStatus; content: Prisma.JsonValue; approvedAt: Date | null; updatedAt: Date } | null) {
    const stale = saved ? !samePacket(saved.content, facts.fresh) : false;
    const email = planAdvanceEmail(facts);
    return {
      event: { id: facts.event.id, title: facts.event.title, cancelled: facts.event.status === "cancelled", confirmed: facts.event.status === "confirmed", timezone: facts.event.timezone },
      emailProblem: "problem" in email ? email.problem : null,
      fieldNotes: { parkingNotes: facts.event.parkingNotes, hospitalityNotes: facts.event.hospitalityNotes, guestListNotes: facts.event.guestListNotes },
      packet: saved ? { status: saved.status, approvedAt: iso(saved.approvedAt), updatedAt: saved.updatedAt.toISOString(), content: saved.content as unknown as AdvancePacket, stale } : null,
      preview: facts.fresh,
      reminders: paymentReminderSpecs(facts.event.title, facts.zone, facts.input.deal)
    };
  }

  private assertOpen(facts: Awaited<ReturnType<typeof readAdvancePacketFacts>>) {
    if (facts.event.status === "cancelled") throw new BadRequestException("This show is cancelled. Nothing was changed.");
  }

  async get(artistId: string, eventId: string) {
    const db = this.db();
    const facts = await readAdvancePacketFacts(db, artistId, eventId);
    const saved = await db.advancePacket.findFirst({ where: { artistId, eventId } });
    return this.view(facts, saved);
  }

  async pdf(artistId: string, eventId: string) {
    const { fresh } = await readAdvancePacketFacts(this.db(), artistId, eventId);
    const compact = (value: string) => {
      const line = value.replace(/\s+/g, " ").trim();
      return line.length <= 88 ? line : `${line.slice(0, 85)}...`;
    };
    const sections = fresh.sections.flatMap(({ title, key, lines }) => [
      title,
      ...(key === "contacts" ? lines.slice(0, 5) : lines).map((line) => `- ${compact(line)}`),
      ""
    ]);
    const questions = fresh.missing.length ? ["Still to confirm", ...fresh.missing.map((line) => `- ${compact(line)}`)] : [];
    const body = [...sections, ...questions].slice(0, 53);
    return renderTextPdf(compact(fresh.title), [...body, "", "Full notes and contact list in StoryBoard."].join("\n")).bytes;
  }

  /** Create a request in Approvals; Gmail is only reached through explicit execution. */
  async prepareEmail(artistId: string, eventId: string, actor: Actor) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.prisma.client.$transaction(async (tx) => {
          const facts = await readAdvancePacketFacts(tx, artistId, eventId);
          const plan = planAdvanceEmail(facts);
          if ("problem" in plan) throw new BadRequestException(plan.problem);
          const sourceKey = await advanceEmailAttemptKey(tx, artistId, plan.fingerprint);
          const [approval] = await this.approvals.createMany(artistId, [{
            title: `Draft advance email for ${facts.event.title}`, actionType: "outbound_email_batch",
            eventId, opportunityId: facts.event.opportunityId, sourceKey,
            payload: { drafts: [plan.draft] }, proposedBy: actor.actorLabel, actorOperatorId: actor.actorOperatorId
          }], { tx });
          return { id: approval!.id, status: approval!.status };
        });
      } catch (error) {
        // A concurrent preparation can insert the same approval before the upsert.
        if (prismaErrorCode(error) !== "P2002") throw error;
        if (attempt === 2) throw new ConflictException("The advance email changed while preparing. Try again.");
      }
    }
  }

  private async replyPreview(db: Db, artistId: string, eventId: string, body: string) {
    const facts = await readAdvancePacketFacts(db, artistId, eventId);
    if (facts.event.type !== "gig" || facts.event.status !== "confirmed") {
      throw new BadRequestException("Confirm the show before recording a venue reply.");
    }
    const preview = readAdvanceReply(body, {
      startsAt: iso(facts.event.startsAt), timezone: facts.event.timezone, fields: facts.recordedFields
    });
    const review = createHash("sha256").update(JSON.stringify([artistId, eventId, facts.event.updatedAt, body, preview])).digest("hex");
    return { facts, preview: { ...preview, review } };
  }

  async previewReply(artistId: string, eventId: string, body: string) {
    return (await this.replyPreview(this.db(), artistId, eventId, body)).preview;
  }

  async applyReply(artistId: string, eventId: string, body: string, review: string, actor: Actor) {
    const changed = "The show changed while you reviewed the reply. Preview the reply again.";
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const { facts, preview } = await this.replyPreview(tx, artistId, eventId, body);
        if (preview.review !== review) throw new ConflictException(changed);
        const { backline, setLength, ...updates } = preview.updates;
        if (!Object.keys(preview.updates).length) return { applied: 0 };
        const production = [facts.event.productionNotes, backline && `Venue backline: ${backline}`, setLength && `Set length: ${setLength} minutes`]
          .filter(Boolean).join("\n");
        if ((backline || setLength) && production.length > 3000) {
          throw new BadRequestException("Shorten the show's production notes before adding backline or set length.");
        }
        const saved = await tx.bandEvent.updateMany({
          where: { id: eventId, artistId, status: "confirmed", updatedAt: facts.event.updatedAt },
          data: {
            ...updates,
            ...(backline || setLength ? { productionNotes: production } : {}),
            updatedAt: new Date(Math.max(Date.now(), +facts.event.updatedAt + 1))
          }
        });
        if (saved.count !== 1) throw new ConflictException(changed);
        const fields = Object.keys(preview.updates);
        await this.audit.log({
          artistId, aggregateType: "BandEvent", aggregateId: eventId, action: "advance_packet.reply_recorded",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
          metadata: { fields, manualLineCount: preview.manual.length }
        }, tx);
        return { applied: fields.length };
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (prismaErrorCode(error) === "P2034") throw new ConflictException(changed);
      throw error;
    }
  }

  /** Build (or rebuild) the draft. A changed packet goes back to draft; an unchanged approved one stays approved. */
  async generate(artistId: string, eventId: string, actor: Actor) {
    const db = this.db();
    const facts = await readAdvancePacketFacts(db, artistId, eventId);
    this.assertOpen(facts);
    const content = facts.fresh as unknown as Prisma.InputJsonValue;
    const existing = await db.advancePacket.findFirst({ where: { artistId, eventId } });
    if (existing && samePacket(existing.content, facts.fresh)) return this.view(facts, existing);
    let saved;
    try {
      saved = existing
        ? await db.advancePacket.update({ where: { id: existing.id }, data: { content, status: AdvancePacketStatus.draft, approvedBy: null, approvedAt: null, generatedBy: actor.actorOperatorId } })
        : await db.advancePacket.create({ data: { artistId, eventId, content, generatedBy: actor.actorOperatorId } });
    } catch (error) {
      if (prismaErrorCode(error) !== "P2002") throw error;
      saved = await db.advancePacket.update({ where: { eventId }, data: { content, status: AdvancePacketStatus.draft, approvedBy: null, approvedAt: null, generatedBy: actor.actorOperatorId } });
    }
    await this.audit.log({
      artistId, aggregateType: "BandEvent", aggregateId: eventId, action: "advance_packet.generated",
      actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
      metadata: { missing: facts.fresh.missing.length, sections: facts.fresh.sections.map((section) => section.key) }
    });
    return this.view(facts, saved);
  }

  /** Owner sign-off on the exact draft on screen. Records the review only; nothing is sent. */
  async approve(artistId: string, eventId: string, expectedUpdatedAt: string, actor: Actor) {
    const db = this.db();
    const facts = await readAdvancePacketFacts(db, artistId, eventId);
    this.assertOpen(facts);
    const saved = await db.advancePacket.findFirst({ where: { artistId, eventId } });
    if (!saved) throw new NotFoundException("Generate the advance packet first.");
    if (saved.updatedAt.toISOString() !== expectedUpdatedAt) throw new ConflictException("This draft changed while you were reviewing it. Reload and review it again.");
    if (!samePacket(saved.content, facts.fresh)) throw new ConflictException(CHANGED);
    if (saved.status === AdvancePacketStatus.approved) return this.view(facts, saved);
    const now = new Date();
    const updated = await db.advancePacket.updateMany({
      where: { id: saved.id, artistId, status: AdvancePacketStatus.draft, updatedAt: saved.updatedAt },
      data: { status: AdvancePacketStatus.approved, approvedBy: actor.actorOperatorId, approvedAt: now }
    });
    if (updated.count !== 1) throw new ConflictException("This draft changed while you were reviewing it. Reload and review it again.");
    await this.audit.log({
      artistId, aggregateType: "BandEvent", aggregateId: eventId, action: "advance_packet.approved",
      actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { packetId: saved.id }
    });
    return this.view(facts, await db.advancePacket.findUniqueOrThrow({ where: { id: saved.id } }));
  }

  /** Deposit and balance check-in tasks. Idempotent; open tasks follow date changes, done tasks are left alone. */
  async paymentReminders(artistId: string, eventId: string, actor: Actor) {
    const db = this.db();
    const facts = await readAdvancePacketFacts(db, artistId, eventId);
    this.assertOpen(facts);
    const { specs, skipped } = paymentReminderSpecs(facts.event.title, facts.zone, facts.input.deal);
    const tasks = [];
    let changed = 0;
    for (const spec of specs) {
      const sourceKey = facts.deal ? dealTaskKey(facts.deal.id, spec.kind) : `event-payment:${eventId}:${spec.kind}`;
      const dueAt = new Date(spec.dueAt);
      const select = { id: true, title: true, dueAt: true, status: true } as const;
      let task = await db.task.findUnique({ where: { artistId_sourceKey: { artistId, sourceKey } }, select });
      let created = false;
      let updated = false;
      if (!task) {
        try {
          task = await db.task.create({ data: { artistId, eventId, title: spec.title, sourceKey, dueAt }, select });
          created = true;
        } catch (error) {
          if (prismaErrorCode(error) !== "P2002") throw error;
          task = await db.task.findUniqueOrThrow({ where: { artistId_sourceKey: { artistId, sourceKey } }, select });
        }
      } else if (task.status !== "done" && (task.title !== spec.title || task.dueAt?.getTime() !== dueAt.getTime())) {
        task = await db.task.update({ where: { id: task.id }, data: { title: spec.title, dueAt }, select });
        updated = true;
      }
      if (created || updated) changed += 1;
      tasks.push({ kind: spec.kind, taskId: task.id, title: task.title, dueAt: iso(task.dueAt), status: task.status, created, updated });
    }
    if (changed) {
      await this.audit.log({
        artistId, aggregateType: "BandEvent", aggregateId: eventId, action: "advance_packet.payment_reminders",
        actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
        metadata: { kinds: tasks.filter((task) => task.created || task.updated).map((task) => task.kind) }
      });
    }
    return { tasks, skipped };
  }
}
