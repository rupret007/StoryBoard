import { Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { StoryboardQueueService } from "../queue/storyboard-queue.service";
import { BookingAgentService, lockBookingAgentArtist } from "./booking-agent.service";

@Injectable()
export class BookingAgentScheduler implements OnApplicationBootstrap {
  private readonly log = new Logger(BookingAgentScheduler.name);

  constructor(private readonly queue: StoryboardQueueService, private readonly prisma: PrismaService,
    private readonly agent: BookingAgentService) {
    this.queue.bookingAgentRunner = (artistId) => this.agent.run(artistId, {});
  }

  onApplicationBootstrap() {
    void this.reconcile();
  }

  private async reconcile() {
    try {
      // A Dev login session can arm this schedule. Startup must drop it.
      // Re-syncing here would stamp it as an ordinary job and use real Gmail.
      const cleared = new Set(await this.queue.clearDevLoginBookingAgentSchedules());
      const scheduled = await this.queue.scheduledBookingAgentArtists();
      const active = this.queue.bookingAgentSchedulerEnabled()
        ? await this.prisma.client.bookingAgentSettings.findMany({
          where: { enabled: true, killSwitchEngaged: false }, select: { artistId: true }
        }) : [];
      for (const artistId of new Set([...scheduled, ...active.map((row) => row.artistId)])) {
        if (cleared.has(artistId)) continue;
        if (this.queue.bookingAgentSchedulerEnabled()) await this.sync(artistId);
        else await this.queue.syncBookingAgentSchedule(artistId, false);
      }
    } catch {
      this.log.warn("Booking agent schedule reconciliation failed");
    }
  }

  async sync(artistId: string) {
    if (!this.queue.bookingAgentSchedulerEnabled()) return;
    try {
      await this.prisma.client.$transaction(async (tx) => {
        await lockBookingAgentArtist(tx, artistId);
        const settings = await this.agent.settings(artistId, tx);
        await this.queue.syncBookingAgentSchedule(artistId, settings.enabled && !settings.killSwitchEngaged);
      });
    } catch {
      this.log.warn("Booking agent schedule update failed");
    }
  }
}
