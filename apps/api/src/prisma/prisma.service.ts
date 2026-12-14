import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { SHUTDOWN_STEP_MS, withDeadline } from "../common/shutdown";
import type { PrismaClient } from "../generated/prisma/client";
import { createPrismaClient } from "../lib/prisma";

@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly client: PrismaClient;

  constructor() {
    this.client = createPrismaClient();
  }

  async onModuleDestroy(): Promise<void> {
    await withDeadline(this.client.$disconnect(), SHUTDOWN_STEP_MS);
  }
}
