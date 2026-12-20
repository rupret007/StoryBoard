import {
  Controller, ForbiddenException, Get, Header, ServiceUnavailableException, UseGuards
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { CurrentOperator } from "../auth/current-operator.decorator";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { PrismaService } from "../prisma/prisma.service";
import { BOOKING_AGENT_RUN_JOB, StoryboardQueueService } from "./storyboard-queue.service";
import { isScan } from "./workflow-jobs";

const knownNames = new Set([
  BOOKING_AGENT_RUN_JOB, "venue.enrich", "research.refresh", "invite.send",
  "approval.notify", "membership.invite_accepted", "integration.connection_changed"
]);

@Controller("admin/jobs")
@UseGuards(SessionAuthGuard)
export class AdminJobsController {
  constructor(
    private readonly config: ConfigService,
    private readonly jobs: StoryboardQueueService,
    private readonly prisma: PrismaService
  ) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(@CurrentOperator() operator: RequestOperator) {
    const admin = this.config.get<string>("PLATFORM_ADMIN_EMAIL")
      || this.config.get<string>("BOOTSTRAP_OWNER_EMAIL");
    if (!admin || operator.email !== admin) {
      throw new ForbiddenException("Platform admin access required");
    }

    const failed = await this.jobs.recentFailures();
    if (!failed) throw new ServiceUnavailableException("Job history unavailable");
    // Never echo payload fields, job IDs, provider errors, traces or arbitrary
    // queue names. Resolve band labels from the application database only.
    const ids = new Set(failed.flatMap(({ artistId }) => artistId ? [artistId] : []));
    const bands = await this.prisma.client.artist.findMany({
      where: { id: { in: [...ids] } }, select: { id: true, name: true }
    });
    const names = new Map(bands.map(({ id, name }) => [id, name]));
    return failed.map(({ artistId, name, attempts, failedAt }) => ({
      band: artistId ? names.get(artistId) ?? "Unavailable band" : "Platform",
      job: isScan(name) || knownNames.has(name) ? name : "Unknown job",
      attempts,
      failedAt
    }));
  }
}
