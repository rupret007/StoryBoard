import { Injectable } from "@nestjs/common";
import { readMetricoolBandRecord, SHOW_PROMOTION_TASK_PREFIX, type SocialStatusPanel } from "@storyboard/shared";
import { PrismaService } from "../prisma/prisma.service";
import { presentSocialStatus, type SocialStatusApproval, type SocialStatusPost, type SocialStatusSnapshot, type SocialStatusTask } from "./ask-social-status";

export type SocialStatusRecords = {
  posts: SocialStatusPost[];
  approvals: SocialStatusApproval[];
  tasks: SocialStatusTask[];
  snapshots: SocialStatusSnapshot[];
  /** True when the 100-row post read may be missing older posts. */
  postsTruncated: boolean;
};

const POSTS_TAKE = 100;

/**
 * The social_status query. Ask Duder and the Manager card both use this read.
 * Simulated, private-upload, and processing receipts are classified later by presentSocialStatus.
 */
export async function loadSocialStatusRecords(db: PrismaService["client"], artistId: string): Promise<SocialStatusRecords> {
  const [posts, approvals, tasks, snapshots] = await Promise.all([
    db.socialPost.findMany({
      where: { artistId },
      select: {
        id: true, artistId: true, note: true, metricoolPostId: true,
        targets: { select: { id: true, platform: true, status: true, externalPostId: true, enabled: true, accountId: true,
          youtubeRelease: true, youtubeReceipt: true, youtubeSourceTargetId: true } },
        sendLogs: {
          where: { artistId },
          orderBy: [{ attemptedAt: "desc" }, { id: "asc" }],
          select: {
            id: true, artistId: true, targetId: true, platform: true, outcome: true,
            adapterMode: true, externalPostId: true, attemptedAt: true, requestSummary: true
          }
        }
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: POSTS_TAKE + 1
    }),
    db.approvalRequest.findMany({
      where: {
        artistId,
        status: { in: ["proposed", "pending"] },
        actionType: { in: ["social_post_batch", "show_promotion_review"] }
      },
      select: {
        id: true, artistId: true, title: true, status: true, actionType: true,
        event: { select: { artistId: true } }
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: 20
    }),
    db.task.findMany({
      where: { artistId, status: { not: "done" }, sourceKey: { startsWith: SHOW_PROMOTION_TASK_PREFIX } },
      select: {
        id: true, artistId: true, title: true, status: true, dueAt: true, sourceKey: true, eventId: true,
        event: { select: { artistId: true, title: true, timezone: true } }
      },
      orderBy: [{ dueAt: "asc" }, { id: "asc" }],
      take: 40
    }),
    db.socialAnalyticsSnapshot.findMany({
      where: { artistId },
      select: { id: true, artistId: true, platform: true, capturedAt: true },
      orderBy: [{ capturedAt: "desc" }, { id: "asc" }],
      take: 8
    })
  ]);
  return {
    posts: posts.slice(0, POSTS_TAKE),
    postsTruncated: posts.length > POSTS_TAKE,
    approvals: approvals.map((row) => ({
      id: row.id, artistId: row.artistId, title: row.title, status: row.status, actionType: row.actionType,
      eventArtistId: row.event?.artistId ?? null
    })),
    tasks: tasks.map((row) => ({
      id: row.id, artistId: row.artistId, title: row.title, status: row.status, dueAt: row.dueAt,
      sourceKey: row.sourceKey, eventId: row.eventId,
      eventArtistId: row.event?.artistId ?? null,
      eventTitle: row.event?.title ?? null,
      eventTimeZone: row.event?.timezone ?? null
    })),
    snapshots
  };
}

/** Read-only social status for one band. No model call and no database write. */
@Injectable()
export class SocialStatusService {
  constructor(private readonly prisma: PrismaService) {}

  async read(artistId: string, now = new Date()): Promise<SocialStatusPanel> {
    const records = await loadSocialStatusRecords(this.prisma.client, artistId);
    const artist = this.prisma.client.artist?.findUnique
      ? await this.prisma.client.artist.findUnique({ where: { id: artistId }, select: { socialMetadata: true } })
      : null;
    return presentSocialStatus({
      artistId,
      now,
      ...records,
      metricool: readMetricoolBandRecord(artist?.socialMetadata)
    }).panel;
  }
}
