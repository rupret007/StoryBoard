import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  bookingAgentSettingsSchema, defaultBookingAgentSettings,
  type BookingAgentSettingsPatch, type BookingOptOut
} from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class BookingAgentService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async settings(artistId: string) {
    const row = await this.prisma.client.bookingAgentSettings.findUnique({ where: { artistId } });
    return bookingAgentSettingsSchema.parse(row ?? defaultBookingAgentSettings);
  }

  changeSettings(artistId: string, actor: RequestOperator, patch: BookingAgentSettingsPatch) {
    return this.prisma.client.$transaction(async (tx) => {
      const row = await this.lockSettings(tx, artistId);
      const before = bookingAgentSettingsSchema.parse(row);
      const next = bookingAgentSettingsSchema.safeParse({ ...before, ...patch });
      if (!next.success) throw new BadRequestException(next.error.issues.map(({ message }) => message));
      const after = next.data;
      if (JSON.stringify(before) === JSON.stringify(after)) return after;
      await tx.bookingAgentSettings.update({
        where: { artistId }, data: { ...after, updatedByOperatorId: actor.id }
      });
      await this.log(tx, artistId, actor, row.id, "settings_changed", { before, after });
      return after;
    });
  }

  setKillSwitch(artistId: string, actor: RequestOperator, engaged: boolean) {
    return this.prisma.client.$transaction(async (tx) => {
      const row = await this.lockSettings(tx, artistId);
      const before = row.killSwitchEngaged;
      if (before !== engaged) {
        await tx.bookingAgentSettings.update({
          where: { artistId }, data: { killSwitchEngaged: engaged, updatedByOperatorId: actor.id }
        });
        await this.log(tx, artistId, actor, row.id, "kill_switch_changed", { before, after: engaged });
      }
      return { engaged };
    });
  }

  private async lockSettings(tx: Prisma.TransactionClient, artistId: string) {
    await tx.bookingAgentSettings.createMany({ data: { artistId }, skipDuplicates: true });
    // Lock before reading the before-state so concurrent audits follow commit order.
    await tx.$queryRaw`SELECT "id" FROM "BookingAgentSettings" WHERE "artistId" = ${artistId} FOR NO KEY UPDATE`;
    return tx.bookingAgentSettings.findUniqueOrThrow({ where: { artistId } });
  }

  optOuts(artistId: string) {
    return this.prisma.client.bookingOptOut.findMany({ where: { artistId }, orderBy: { createdAt: "asc" } });
  }

  addOptOut(artistId: string, actor: RequestOperator, entry: BookingOptOut & { reason?: string | undefined }) {
    return this.prisma.client.$transaction(async (tx) => {
      const [row] = await tx.bookingOptOut.createManyAndReturn({
        data: { ...entry, reason: entry.reason ?? null, artistId, source: "manual" }, skipDuplicates: true
      });
      if (!row) throw new ConflictException("This address or domain is already suppressed.");
      await this.log(tx, artistId, actor, row.id, "opt_out_added", { kind: row.kind, value: row.value });
      return row;
    });
  }

  removeOptOut(artistId: string, actor: RequestOperator, id: string) {
    return this.prisma.client.$transaction(async (tx) => {
      const where = { artistId, id, source: "manual" as const };
      const row = await tx.bookingOptOut.findFirst({ where });
      if (!row || (await tx.bookingOptOut.deleteMany({ where })).count !== 1) throw new NotFoundException();
      await this.log(tx, artistId, actor, row.id, "opt_out_removed", { kind: row.kind, value: row.value });
      return { removed: true };
    });
  }

  private log(tx: Prisma.TransactionClient, artistId: string, actor: RequestOperator,
    aggregateId: string, action: string, metadata: Record<string, unknown>) {
    return this.audit.log({
      artistId, aggregateType: "booking_agent", aggregateId, action,
      actorOperatorId: actor.id, actorLabel: actor.email, metadata
    }, tx);
  }
}
