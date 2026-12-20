import { ForbiddenException } from "@nestjs/common";
import type { PrismaService } from "../prisma/prisma.service";
import type { StoryboardAdapterRegistry } from "../integrations/adapters/adapter.types";

export const AI_DISABLED_MESSAGE =
  "AI is disabled for this band. No model call was made.";
export const JOBS_PAUSED_REASON = "jobsPaused";
export const INTEGRATIONS_PAUSED_MESSAGE =
  "Outbound integrations are paused for this band. Nothing was sent.";

export type BandKillSwitches = {
  aiDisabled: boolean;
  jobsPaused: boolean;
  integrationsPaused: boolean;
  killSwitchReason: string | null;
  killSwitchUpdatedAt: Date | null;
};

export const DEFAULT_KILL_SWITCHES: BandKillSwitches = {
  aiDisabled: false,
  jobsPaused: false,
  integrationsPaused: false,
  killSwitchReason: null,
  killSwitchUpdatedAt: null
};

type PlanClient = {
  client?: {
    artistPlan?: {
      findUnique?: (args: never) => Promise<Partial<BandKillSwitches> | null>;
      findMany?: (args: never) => Promise<Array<{ artistId: string }>>;
    };
  };
};

function planDelegate(prisma: PrismaService | PlanClient | null | undefined) {
  return prisma && "client" in prisma ? prisma.client?.artistPlan : undefined;
}

function isMissingPlanSchema(error: unknown) {
  return error instanceof Object && "code" in error && (error.code === "P2021" || error.code === "P2022");
}

/** Missing ArtistPlan rows read as all switches off. Test doubles without artistPlan stay unpaused. */
export async function readBandKillSwitches(
  prisma: PrismaService | PlanClient,
  artistId: string
): Promise<BandKillSwitches> {
  if (!artistId) return { ...DEFAULT_KILL_SWITCHES };
  const plan = planDelegate(prisma);
  if (typeof plan?.findUnique !== "function") return { ...DEFAULT_KILL_SWITCHES };
  try {
    const row = await plan.findUnique({
      where: { artistId },
      select: {
        aiDisabled: true,
        jobsPaused: true,
        integrationsPaused: true,
        killSwitchReason: true,
        killSwitchUpdatedAt: true
      }
    } as never);
    if (!row) return { ...DEFAULT_KILL_SWITCHES };
    return {
      aiDisabled: row.aiDisabled === true,
      jobsPaused: row.jobsPaused === true,
      integrationsPaused: row.integrationsPaused === true,
      killSwitchReason: row.killSwitchReason ?? null,
      killSwitchUpdatedAt: row.killSwitchUpdatedAt ?? null
    };
  } catch (error) {
    // Missing table or columns during rollout is equivalent to switches off.
    if (isMissingPlanSchema(error)) return { ...DEFAULT_KILL_SWITCHES };
    throw error;
  }
}

export async function pausedJobArtistIds(
  prisma: PrismaService | PlanClient,
  artistIds: string[]
): Promise<Set<string>> {
  const plan = planDelegate(prisma);
  if (!artistIds.length || typeof plan?.findMany !== "function") return new Set();
  try {
    const rows = await plan.findMany({
      where: { artistId: { in: artistIds }, jobsPaused: true },
      select: { artistId: true }
    } as never);
    return new Set(rows.map((row) => row.artistId));
  } catch (error) {
    if (isMissingPlanSchema(error)) return new Set();
    throw error;
  }
}

export async function assertAiEnabled(
  prisma: PrismaService | PlanClient,
  artistId: string
): Promise<void> {
  const switches = await readBandKillSwitches(prisma, artistId);
  if (switches.aiDisabled) throw new ForbiddenException(AI_DISABLED_MESSAGE);
}

export async function assertIntegrationsNotPaused(
  prisma: PrismaService | PlanClient,
  artistId: string
): Promise<void> {
  const switches = await readBandKillSwitches(prisma, artistId);
  if (switches.integrationsPaused) throw new ForbiddenException(INTEGRATIONS_PAUSED_MESSAGE);
}

const blockedOutbound = async () => {
  throw new ForbiddenException(INTEGRATIONS_PAUSED_MESSAGE);
};

/** Keep provider mode reads; refuse drafts, sends, holds, and Drive writes. */
export function pauseOutboundAdapters(registry: StoryboardAdapterRegistry): StoryboardAdapterRegistry {
  return {
    ...registry,
    gmail: {
      ...registry.gmail,
      draftMessage: blockedOutbound,
      sendMessage: blockedOutbound
    },
    calendar: {
      ...registry.calendar,
      proposeHold: blockedOutbound
    },
    drive: {
      ...registry.drive,
      uploadDraftMeta: blockedOutbound,
      ensureStoryboardFolder: blockedOutbound
    }
  };
}

export const OUTBOUND_JOB_NAMES = new Set([
  "invite.send",
  "approval.notify",
  "membership.invite_accepted",
  "booking-replies.sync",
  "urgent.telegram.scan",
  "showday.telegram.scan",
  "research.refresh",
  "venue.enrich",
  "integration.connection_changed"
]);
