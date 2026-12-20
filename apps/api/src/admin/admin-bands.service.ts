import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { PrismaService } from "../prisma/prisma.service";
import { StoryboardQueueService } from "../queue/storyboard-queue.service";
import { DEFAULT_KILL_SWITCHES } from "../common/band-kill-switches";

const CONTENT_KEYS = [
  "email", "emails", "pitch", "pitches", "message", "messages", "song", "songs",
  "note", "notes", "venue", "venues", "contact", "contacts", "fromEmail", "body",
  "snippet", "accountLabel", "telegramChatId"
];

export type AdminBandKillSwitchPatch = {
  aiDisabled?: boolean;
  jobsPaused?: boolean;
  integrationsPaused?: boolean;
  reason?: string | null;
};

function monthStartUtc(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function connectionHealth(rows: Array<{ status: string; healthStatus: string | null }>) {
  if (!rows.length) return { status: "none", connections: 0, unhealthy: 0 };
  const unhealthy = rows.filter((row) =>
    row.status !== "active" || (row.healthStatus != null && row.healthStatus !== "healthy")
  ).length;
  return {
    status: unhealthy ? "degraded" : "healthy",
    connections: rows.length,
    unhealthy
  };
}

@Injectable()
export class AdminBandsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly jobs: StoryboardQueueService
  ) {}

  async list(operator: RequestOperator) {
    const month = monthStartUtc();
    const [artists, plans, usage, connections, failures] = await Promise.all([
      this.prisma.client.artist.findMany({
        select: { id: true, slug: true, name: true },
        orderBy: { name: "asc" }
      }),
      this.prisma.client.artistPlan.findMany({
        select: {
          artistId: true,
          plan: true,
          aiDisabled: true,
          jobsPaused: true,
          integrationsPaused: true,
          killSwitchReason: true,
          killSwitchUpdatedAt: true
        }
      }),
      this.prisma.client.artistAiUsageDaily.groupBy({
        by: ["artistId"],
        where: { day: { gte: month } },
        _sum: { calls: true, inputTokens: true, outputTokens: true }
      }),
      this.prisma.client.integrationConnection.findMany({
        select: { artistId: true, status: true, healthStatus: true }
      }),
      this.jobs.recentFailures()
    ]);

    const planByArtist = new Map(plans.map((row) => [row.artistId, row]));
    const usageByArtist = new Map(usage.map((row) => [row.artistId, row._sum]));
    const connectionsByArtist = new Map<string, Array<{ status: string; healthStatus: string | null }>>();
    for (const row of connections) {
      const list = connectionsByArtist.get(row.artistId) ?? [];
      list.push({ status: row.status, healthStatus: row.healthStatus });
      connectionsByArtist.set(row.artistId, list);
    }
    const failedByArtist = new Map<string, number>();
    for (const row of failures ?? []) {
      if (!row.artistId) continue;
      failedByArtist.set(row.artistId, (failedByArtist.get(row.artistId) ?? 0) + 1);
    }

    const bands = artists.map((artist) => {
      const plan = planByArtist.get(artist.id);
      const sums = usageByArtist.get(artist.id);
      return {
        id: artist.id,
        slug: artist.slug,
        name: artist.name,
        plan: plan?.plan ?? "pilot",
        usage: {
          aiCalls: sums?.calls ?? 0,
          inputTokens: sums?.inputTokens ?? 0,
          outputTokens: sums?.outputTokens ?? 0
        },
        failedJobsCount: failures ? (failedByArtist.get(artist.id) ?? 0) : null,
        connectionHealth: connectionHealth(connectionsByArtist.get(artist.id) ?? []),
        aiDisabled: plan?.aiDisabled ?? DEFAULT_KILL_SWITCHES.aiDisabled,
        jobsPaused: plan?.jobsPaused ?? DEFAULT_KILL_SWITCHES.jobsPaused,
        integrationsPaused: plan?.integrationsPaused ?? DEFAULT_KILL_SWITCHES.integrationsPaused,
        killSwitchReason: plan?.killSwitchReason ?? null,
        killSwitchUpdatedAt: plan?.killSwitchUpdatedAt?.toISOString() ?? null
      };
    });

    await this.audit.log({
      artistId: null,
      aggregateType: "PlatformAdmin",
      aggregateId: "admin.bands",
      action: "admin.bands.viewed",
      actorOperatorId: operator.id,
      actorLabel: operator.email,
      metadata: { bandCount: bands.length }
    });

    return { bands };
  }

  async updateKillSwitches(artistId: string, patch: AdminBandKillSwitchPatch, operator: RequestOperator) {
    if (!artistId?.trim()) throw new BadRequestException("Band id is required.");
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: { id: true }
    });
    if (!artist) throw new NotFoundException("Band not found");

    const current = await this.prisma.client.artistPlan.findUnique({ where: { artistId } });
    const next = {
      aiDisabled: patch.aiDisabled ?? current?.aiDisabled ?? false,
      jobsPaused: patch.jobsPaused ?? current?.jobsPaused ?? false,
      integrationsPaused: patch.integrationsPaused ?? current?.integrationsPaused ?? false,
      killSwitchReason: patch.reason === undefined ? (current?.killSwitchReason ?? null) : patch.reason,
      killSwitchUpdatedAt: new Date()
    };

    const saved = await this.prisma.client.artistPlan.upsert({
      where: { artistId },
      create: { artistId, plan: current?.plan ?? "pilot", limits: current?.limits ?? {}, ...next },
      update: next,
      select: {
        artistId: true,
        plan: true,
        aiDisabled: true,
        jobsPaused: true,
        integrationsPaused: true,
        killSwitchReason: true,
        killSwitchUpdatedAt: true
      }
    });

    await this.audit.log({
      artistId,
      aggregateType: "ArtistPlan",
      aggregateId: artistId,
      action: "admin.bands.kill_switch.updated",
      actorOperatorId: operator.id,
      actorLabel: operator.email,
      metadata: {
        aiDisabled: saved.aiDisabled,
        jobsPaused: saved.jobsPaused,
        integrationsPaused: saved.integrationsPaused,
        reason: saved.killSwitchReason
      }
    });

    return {
      id: saved.artistId,
      plan: saved.plan,
      aiDisabled: saved.aiDisabled,
      jobsPaused: saved.jobsPaused,
      integrationsPaused: saved.integrationsPaused,
      killSwitchReason: saved.killSwitchReason,
      killSwitchUpdatedAt: saved.killSwitchUpdatedAt?.toISOString() ?? null
    };
  }
}

export function adminBandsPayloadLeaksContent(payload: unknown): boolean {
  const seen = new Set<unknown>();
  const walk = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    if (seen.has(value)) return false;
    seen.add(value);
    if (Array.isArray(value)) return value.some(walk);
    return Object.entries(value as Record<string, unknown>).some(([key, nested]) =>
      CONTENT_KEYS.includes(key) || walk(nested)
    );
  };
  return walk(payload);
}
