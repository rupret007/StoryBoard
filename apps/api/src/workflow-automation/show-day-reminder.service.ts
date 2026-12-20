import { Injectable, Logger } from "@nestjs/common";
import { BandEventStatus, BandEventType, SettlementStatus } from "../generated/prisma/enums";
import { PrismaService } from "../prisma/prisma.service";
import { calendarFeedIsCurrent, showPacketIsCurrent } from "../calendar-feed/show-day-readiness";
import {
  dueShowDayReminders,
  localDayKey,
  showDayAlertCopy,
  showDayDedupeKey,
  type ShowDayReadiness
} from "./show-day-reminders";
import { WorkflowTelegramService } from "./workflow-telegram.service";

@Injectable()
export class ShowDayReminderService {
  private readonly log = new Logger(ShowDayReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: WorkflowTelegramService
  ) {}

  async scanArtist(artistId: string, now: Date): Promise<{ events: number; sends: number }> {
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: { id: true, telegramUrgentEnabled: true, telegramChatId: true }
    });
    if (!artist?.telegramUrgentEnabled || !artist.telegramChatId?.trim()) {
      return { events: 0, sends: 0 };
    }

    const windowStart = new Date(now.getTime() - 36 * 60 * 60 * 1000);
    const windowEnd = new Date(now.getTime() + 36 * 60 * 60 * 1000);
    const events = await this.prisma.client.bandEvent.findMany({
      where: {
        artistId,
        type: BandEventType.gig,
        status: { in: [BandEventStatus.confirmed, BandEventStatus.hold] },
        OR: [
          { startsAt: { gte: windowStart, lte: windowEnd } },
          { loadInAt: { gte: windowStart, lte: windowEnd } }
        ]
      },
      select: {
        id: true,
        startsAt: true,
        loadInAt: true,
        setAt: true,
        endsAt: true,
        curfewAt: true,
        timezone: true,
        updatedAt: true,
        setlistId: true,
        settlement: { select: { status: true } }
      }
    });

    let sends = 0;
    for (const event of events) {
      const dayKey = localDayKey(event.startsAt ?? event.loadInAt ?? now, event.timezone);
      if (!dayKey) continue;
      const due = dueShowDayReminders({
        now,
        startsAt: event.startsAt,
        loadInAt: event.loadInAt,
        setAt: event.setAt,
        endsAt: event.endsAt,
        curfewAt: event.curfewAt,
        timeZone: event.timezone,
        settlementFinalized: event.settlement?.status === SettlementStatus.finalized
      });
      if (due.length === 0) continue;
      const readiness = due.includes("preshow")
        ? await this.readiness(artistId, event.id, event.startsAt, event.updatedAt, event.setlistId, now)
        : undefined;
      for (const kind of due) {
        const text = showDayAlertCopy(kind, readiness);
        const result = await this.telegram.sendUrgent({
          artistId,
          category: "showDay",
          dedupeKey: showDayDedupeKey(kind, event.id, dayKey),
          text,
          aggregateType: "BandEvent",
          aggregateId: event.id,
          metadata: { kind, dayKey },
          omitArtistName: true
        });
        if (result.ok && result.delivered) sends += 1;
        if (!result.ok) this.log.warn(`show day reminder failed for ${kind}`);
      }
    }
    return { events: events.length, sends };
  }

  private async readiness(
    artistId: string,
    eventId: string,
    startsAt: Date | null,
    eventUpdatedAt: Date,
    setlistId: string | null,
    now: Date
  ): Promise<ShowDayReadiness> {
    const [activeTokenCount, setlist] = await Promise.all([
      this.prisma.client.calendarFeedToken.count({
        where: { artistId, revokedAt: null }
      }),
      setlistId
        ? this.prisma.client.setlist.findFirst({
            where: { id: setlistId, artistId },
            select: { artistId: true, updatedAt: true }
          })
        : Promise.resolve(null)
    ]);
    return {
      calendarFeedCurrent: calendarFeedIsCurrent({
        activeTokenCount,
        eventStartsAt: startsAt,
        eventArtistId: artistId,
        expectedArtistId: artistId,
        now
      }),
      showPacketCurrent: showPacketIsCurrent({
        eventArtistId: artistId,
        expectedArtistId: artistId,
        eventUpdatedAt,
        setlistId,
        setlistArtistId: setlist?.artistId ?? null,
        setlistUpdatedAt: setlist?.updatedAt ?? null
      })
    };
  }
}
