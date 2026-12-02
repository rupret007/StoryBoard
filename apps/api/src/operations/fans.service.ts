import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { csvCell } from "../common/csv";
import type { Prisma } from "../generated/prisma/client";
import { FanSource } from "../generated/prisma/enums";
import { PrismaService } from "../prisma/prisma.service";

const eventId = z.string().min(1).optional();
const status = z.enum(["subscribed", "unsubscribed", "all"]).default("subscribed");
const optionalText = (max: number) => z.string().trim().max(max).refine((text) => !text.includes("\0"), "Invalid text").nullable().optional();
const details = z.object({ name: optionalText(120), city: optionalText(80) });
const notes = optionalText(300);
const fanRow = details.extend({ email: z.string().trim().toLowerCase().pipe(z.email().max(254)) });
const consent = z.literal(true);
export const fanCreate = fanRow.extend({ source: z.enum(FanSource).default("other"), eventId, consent, notes });
export const fanImport = z.object({ rows: z.array(z.unknown()).min(1).max(500), source: z.enum(FanSource), eventId, consent });
export const fanPatch = details.extend({ notes, unsubscribed: z.boolean().optional() })
  .refine((fields) => Object.values(fields).some((value) => value !== undefined), "Provide a fan change");
export const fanExport = z.object({ status, eventId });
export const fanSummaryQuery = z.object({ eventId });
export const fanList = fanExport.extend({
  q: z.string().trim().max(254).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  cursor: z.string().min(1).max(128).optional()
});

const orderBy = [{ createdAt: "desc" }, { id: "desc" }] satisfies Prisma.FanOrderByWithRelationInput[];
const include = { event: { select: { title: true } } } satisfies Prisma.FanInclude;

function fanFilter(artistId: string, filters: z.infer<typeof fanExport>): Prisma.FanWhereInput {
  return {
    artistId,
    ...(filters.eventId === undefined ? {} : { eventId: filters.eventId }),
    ...(filters.status === "all" ? {} : { unsubscribedAt: filters.status === "subscribed" ? null : { not: null } })
  };
}

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

@Injectable()
export class FansService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async requireEvent(db: Prisma.TransactionClient, artistId: string, id?: string) {
    if (id !== undefined && !await db.bandEvent.findFirst({ where: { id, artistId }, select: { id: true } })) {
      throw new NotFoundException("Show not found");
    }
  }

  async list(artistId: string, input: z.infer<typeof fanList>) {
    const db = this.prisma.client;
    await this.requireEvent(db, artistId, input.eventId);
    const where = fanFilter(artistId, input);
    if (input.q) {
      const match = { contains: input.q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
      where.OR = [{ email: match }, { name: match }, { city: match }];
    }
    if (input.cursor) {
      const anchor = await db.fan.findFirst({ where: { artistId, id: input.cursor }, select: { id: true, createdAt: true } });
      if (!anchor) throw new NotFoundException("Fan list cursor expired");
      where.AND = [{ OR: [
        { createdAt: { lt: anchor.createdAt } },
        { createdAt: anchor.createdAt, id: { lt: anchor.id } }
      ] }];
    }
    const rows = await db.fan.findMany({ where, orderBy, include, take: input.limit + 1 });
    const fans = rows.slice(0, input.limit);
    return { fans, nextCursor: rows.length > input.limit ? fans.at(-1)!.id : null };
  }

  async create(artistId: string, input: z.infer<typeof fanCreate>, actor: RequestOperator) {
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        await this.requireEvent(tx, artistId, input.eventId);
        const fan = await tx.fan.create({ data: {
          ...input, artistId, consentAt: new Date(), eventId: input.eventId ?? null,
          name: input.name ?? null, city: input.city ?? null, notes: input.notes ?? null
        } });
        await this.log(tx, artistId, fan.id, actor, "fan.created");
        return fan;
      });
    } catch (error) {
      if (hasCode(error, "P2002")) throw new ConflictException("A fan with this email already exists in this band");
      throw error;
    }
  }

  import(artistId: string, { rows, ...context }: z.infer<typeof fanImport>, actor: RequestOperator) {
    const invalid: { row: number; reason: string }[] = [];
    const consentAt = new Date();
    const data = rows.flatMap((row, index) => {
      const parsed = fanRow.safeParse(row);
      if (parsed.success) return [{
        ...parsed.data, ...context, artistId, consentAt, eventId: context.eventId ?? null,
        name: parsed.data.name ?? null, city: parsed.data.city ?? null
      }];
      const field = parsed.error.issues[0]?.path[0];
      const reason = field === "email" ? "Enter a valid email address" :
        field === "name" ? "Name must be text up to 120 characters" :
        field === "city" ? "City must be text up to 80 characters" : "Expected email, name, city";
      invalid.push({ row: index + 1, reason });
      return [];
    });

    return this.prisma.client.$transaction(async (tx) => {
      await this.requireEvent(tx, artistId, context.eventId);
      const created = data.length ? (await tx.fan.createMany({ data, skipDuplicates: true })).count : 0;
      const skippedDuplicates = data.length - created;
      if (created) await this.log(tx, artistId, artistId, actor, "fan.imported", { created, skippedDuplicates, invalidCount: invalid.length });
      return { created, skippedDuplicates, invalid };
    });
  }

  patch(artistId: string, id: string, { unsubscribed, name, city, notes }: z.infer<typeof fanPatch>, actor: RequestOperator) {
    return this.prisma.client.$transaction(async (tx) => {
      const where = { artistId, id };
      const [fan] = await tx.fan.updateManyAndReturn({ where, data: {
        ...(name === undefined ? {} : { name }),
        ...(city === undefined ? {} : { city }),
        ...(notes === undefined ? {} : { notes }),
        ...(unsubscribed === undefined ? {} : { unsubscribedAt: unsubscribed ? new Date() : null })
      } });
      if (!fan) throw new NotFoundException("Fan not found");
      await this.log(tx, artistId, id, actor, "fan.updated", unsubscribed === undefined ? {} : { unsubscribed });
      return fan;
    });
  }

  remove(artistId: string, id: string, actor: RequestOperator) {
    return this.prisma.client.$transaction(async (tx) => {
      if (!(await tx.fan.deleteMany({ where: { artistId, id } })).count) throw new NotFoundException("Fan not found");
      await this.log(tx, artistId, id, actor, "fan.deleted");
      return { ok: true };
    });
  }

  async exportCsv(artistId: string, filters: z.infer<typeof fanExport>, actor: RequestOperator) {
    const db = this.prisma.client;
    await this.requireEvent(db, artistId, filters.eventId);
    const rows = await db.fan.findMany({ where: fanFilter(artistId, filters), orderBy, include });
    const lines = rows.map((fan) => [
      fan.email, fan.name, fan.city, fan.source, fan.event?.title ?? null, fan.consentAt.toISOString(),
      fan.unsubscribedAt ? "unsubscribed" : "subscribed"
    ].map(csvCell).join(","));
    await this.log(db, artistId, artistId, actor, "fan.exported", { count: rows.length, status: filters.status });
    return ["email,name,city,source,show,consent_at,status", ...lines, ""].join("\r\n");
  }

  async summary(artistId: string, eventId?: string) {
    const db = this.prisma.client;
    await this.requireEvent(db, artistId, eventId);
    const groups = await db.fan.groupBy({
      by: ["eventId"], where: { artistId, eventId: eventId ?? { not: null } },
      _count: { eventId: true }, orderBy: [{ _count: { eventId: "desc" } }, { eventId: "asc" }], take: 10
    });
    const ids = groups.flatMap((group) => group.eventId === null ? [] : [group.eventId]);
    const events = ids.length ? await db.bandEvent.findMany({ where: { artistId, id: { in: ids } }, select: { id: true, title: true } }) : [];
    const titles = new Map(events.map((event) => [event.id, event.title]));
    const byShow = groups.flatMap(({ eventId, _count }) =>
      eventId !== null && titles.has(eventId) ? [{ eventId, title: titles.get(eventId)!, count: _count.eventId }] : []);
    const [subscribed, unsubscribed] = await Promise.all([
      db.fan.count({ where: fanFilter(artistId, { eventId, status: "subscribed" }) }),
      db.fan.count({ where: fanFilter(artistId, { eventId, status: "unsubscribed" }) })
    ]);
    return { subscribed, unsubscribed, byShow };
  }

  private log(tx: Prisma.TransactionClient, artistId: string, aggregateId: string, actor: RequestOperator, action: string, metadata = {}) {
    return this.audit.log({ artistId, aggregateType: "Fan", aggregateId, action, actorOperatorId: actor.id, metadata }, tx);
  }
}
