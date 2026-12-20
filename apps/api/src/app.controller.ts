import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { getMvpModules } from "@storyboard/shared";
import { apiReleaseName } from "./health-release";
import { PrismaService } from "./prisma/prisma.service";
import { StoryboardQueueService } from "./queue/storyboard-queue.service";

@Controller()
export class AppController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: StoryboardQueueService
  ) {}

  @Get("health")
  health() {
    return this.healthBody();
  }

  @Get("api/health")
  apiHealth() {
    return this.healthBody();
  }

  private async healthBody() {
    const release = apiReleaseName();
    const queue = this.queue?.healthSnapshot ? await this.queue.healthSnapshot() : null;
    return {
      name: "storyboard-api",
      status: "ok",
      ...(release ? { release } : {}),
      queue
    };
  }

  @Get("ready")
  async ready() {
    let database = false;
    try {
      await this.prisma.client.$queryRawUnsafe("SELECT 1");
      database = true;
    } catch {
      database = false;
    }
    const { redis, workerEnabled, workerRunning } = this.queue.readiness();
    const dependencies = { database, redis, workerEnabled, workerRunning };
    if (!database || !redis) {
      throw new ServiceUnavailableException({
        status: "not_ready",
        ...dependencies,
        queueCounts: null
      });
    }
    return {
      name: "storyboard-api",
      status: "ready",
      ...dependencies,
      queueCounts: await this.queue.jobCounts()
    };
  }

  @Get("meta")
  meta() {
    return {
      product: "BandDuder",
      modules: getMvpModules()
    };
  }
}
