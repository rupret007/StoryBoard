import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomBytes } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { hashOpaqueToken } from "../auth/opaque-token";
import type { RequestOperator } from "../auth/request-operator";
import { PrismaService } from "../prisma/prisma.service";
import { renderCalendar } from "./ics";

const day = 86_400_000;
const hour = 3_600_000;

@Injectable()
export class CalendarFeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService
  ) {}

  async status(operatorId: string, artistId: string) {
    const row = await this.prisma.client.calendarFeedToken.findFirst({
      where: { operatorId, artistId, revokedAt: null },
      select: { createdAt: true, lastUsedAt: true }
    });
    return { active: !!row, createdAt: row?.createdAt ?? null, lastUsedAt: row?.lastUsedAt ?? null };
  }

  async rotate(operator: RequestOperator, artistId: string) {
    const token = randomBytes(32).toString("base64url");
    const base = (this.config.get<string>("API_URL")?.trim() || "http://localhost:4000").replace(/\/+$/, "");
    await this.change(operator, artistId, hashOpaqueToken(token));
    return { url: `${base}/calendar-feed/${token}.ics` };
  }

  async revoke(operator: RequestOperator, artistId: string) {
    await this.change(operator, artistId);
    return { active: false };
  }

  private async change(operator: RequestOperator, artistId: string, tokenHash?: string) {
    const operatorId = operator.id;
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const revoked = await tx.calendarFeedToken.updateManyAndReturn({
          where: { operatorId, artistId, revokedAt: null },
          data: { revokedAt: new Date() },
          select: { id: true }
        });
        const changes = revoked.map(({ id }) => ({ id, action: "calendar_feed.revoked" }));
        if (tokenHash) {
          const { id } = await tx.calendarFeedToken.create({
            data: { operatorId, artistId, tokenHash }, select: { id: true }
          });
          changes.push({ id, action: "calendar_feed.created" });
        }
        for (const { id, action } of changes) {
          await this.audit.log({
            artistId, aggregateType: "calendar_feed", aggregateId: id, action,
            actorOperatorId: operatorId, actorLabel: operator.email, metadata: {}
          }, tx);
        }
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error &&
        (error.code === "P2034" || error.code === "P2002")) {
        throw new ConflictException("The private link changed. Reload the calendar and try again.");
      }
      throw error;
    }
  }

  async read(token: string, now = new Date()) {
    if (token.length !== 43 || !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(token)) throw new NotFoundException();
    const client = this.prisma.client;
    const feed = await client.calendarFeedToken.findUnique({
      where: { tokenHash: hashOpaqueToken(token), revokedAt: null },
      select: { id: true, operatorId: true, artistId: true, lastUsedAt: true, artist: { select: { name: true } } }
    });
    if (!feed) throw new NotFoundException();
    const { id, operatorId, artistId } = feed;
    const active = { id, operatorId, artistId, revokedAt: null };
    const member = await client.artistMembership.findUnique({
      where: { operatorId_artistId: { operatorId, artistId } }, select: { id: true }
    });
    if (!member) {
      await client.calendarFeedToken.updateMany({ where: active, data: { revokedAt: now } });
      throw new NotFoundException();
    }

    const events = await client.bandEvent.findMany({
      where: { artistId, startsAt: { gte: new Date(+now - 30 * day), lte: new Date(+now + 365 * day) } },
      select: {
        id: true, title: true, type: true, status: true, startsAt: true, endsAt: true, updatedAt: true,
        locationName: true, venue: { where: { artistId }, select: { name: true, city: true } }
      },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }]
    });
    const cutoff = new Date(+now - hour);
    if (!feed.lastUsedAt || feed.lastUsedAt <= cutoff) {
      await client.calendarFeedToken.updateMany({
        where: { ...active, OR: [{ lastUsedAt: null }, { lastUsedAt: { lte: cutoff } }] },
        data: { lastUsedAt: now }
      });
    }
    return renderCalendar(feed.artist.name, events);
  }
}
