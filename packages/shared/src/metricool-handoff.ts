import { z } from "zod";

export const METRICOOL_HANDOFF_VERSION = "metricool_handoff_v1" as const;
export const METRICOOL_NETWORKS = ["facebook", "instagram", "youtube"] as const;
export type MetricoolNetwork = (typeof METRICOOL_NETWORKS)[number];

const blogId = z.string().regex(/^\d{1,20}$/);

export const metricoolBandRecordSchema = z.object({
  blogId,
  verifiedAt: z.string().datetime(),
  verifiedBy: z.string().trim().min(1).max(320)
});
export type MetricoolBandRecord = z.infer<typeof metricoolBandRecordSchema>;

export const metricoolYoutubeDataSchema = z.object({
  title: z.string().trim().min(1).max(100),
  type: z.enum(["video", "short"]),
  privacy: z.enum(["public", "unlisted", "private"]),
  madeForKids: z.boolean(),
  tags: z.array(z.string().trim().min(1).max(40)).max(8)
});

export const metricoolPostInfoSchema = z.object({
  autoPublish: z.literal(false),
  draft: z.literal(false),
  text: z.string().max(5000),
  media: z.array(z.string().url()).max(10),
  providers: z.array(z.object({ network: z.enum(METRICOOL_NETWORKS) })).min(1).max(3),
  publicationDate: z.object({
    dateTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/),
    timezone: z.string().trim().min(1).max(80)
  }),
  facebookData: z.object({ type: z.literal("POST") }).optional(),
  instagramData: z.object({ type: z.enum(["POST", "REEL"]) }).optional(),
  youtubeData: metricoolYoutubeDataSchema.optional()
});
export type MetricoolPostInfo = z.infer<typeof metricoolPostInfoSchema>;

/** Arguments for Metricool's free MCP `createScheduledPost` tool. Nothing is sent from here. */
export const metricoolCreateScheduledPostSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/),
  blogId,
  info: z.string().min(2)
});
export type MetricoolCreateScheduledPost = z.infer<typeof metricoolCreateScheduledPostSchema>;

export const metricoolCopyBundleSchema = z.object({
  network: z.enum(["Facebook", "Instagram", "YouTube"]),
  text: z.string(),
  title: z.string().nullable()
});
export type MetricoolCopyBundle = z.infer<typeof metricoolCopyBundleSchema>;

export const metricoolHandoffSchema = z.object({
  version: z.literal(METRICOOL_HANDOFF_VERSION),
  blogId,
  publishes: z.literal(false),
  autoPublish: z.literal(false),
  payload: metricoolCreateScheduledPostSchema,
  info: metricoolPostInfoSchema,
  bundles: z.array(metricoolCopyBundleSchema).min(1),
  notice: z.string()
});
export type MetricoolHandoff = z.infer<typeof metricoolHandoffSchema>;

export const metricoolAnalyticsPushSchema = z.object({
  capturedAt: z.string().datetime(),
  metrics: z.record(z.string(), z.union([z.string(), z.number()])).optional()
});

export const metricoolSyncSchema = z.object({
  metricoolPostId: z.string().trim().min(1).max(80).optional(),
  analytics: metricoolAnalyticsPushSchema.optional()
}).refine((value) => Boolean(value.metricoolPostId || value.analytics), {
  message: "Provide a Metricool post id or an analytics snapshot."
});
export type MetricoolSyncInput = z.infer<typeof metricoolSyncSchema>;

const ANALYTICS_KEYS = new Set([
  "impressions", "reach", "likes", "comments", "shares", "views", "followers",
  "subscribers", "saves", "clicks", "note"
]);

export function socialScheduleNote(metricool: { blogId: string } | null | undefined, scheduledCount = 0): string {
  const saved = metricool?.blogId
    ? `Metricool blog ${metricool.blogId} is saved in StoryBoard.`
    : "No Metricool blog is saved for this band.";
  const scheduled = scheduledCount > 0
    ? ` ${scheduledCount} ${scheduledCount === 1 ? "drop is" : "drops are"} recorded as scheduled in Metricool. That is not a public post.`
    : " Metricool schedules appear here only after an owner records a Metricool post id.";
  return `${saved}${scheduled} Native platform schedules are not fetched.`;
}

export function readMetricoolBandRecord(metadata: unknown): MetricoolBandRecord | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const parsed = metricoolBandRecordSchema.safeParse((metadata as { metricool?: unknown }).metricool);
  return parsed.success ? parsed.data : null;
}

export function withMetricoolBandRecord(metadata: unknown, record: MetricoolBandRecord | null): Record<string, unknown> {
  const base = metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? { ...(metadata as Record<string, unknown>) }
    : {};
  if (!record) {
    delete base.metricool;
    return base;
  }
  base.metricool = record;
  return base;
}

export function sanitizeMetricoolAnalytics(metrics: Record<string, string | number> | undefined): Record<string, string | number> {
  const clean: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(metrics ?? {})) {
    if (!ANALYTICS_KEYS.has(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) clean[key] = value;
    if (typeof value === "string") {
      const text = value.trim().slice(0, 160);
      if (text && !/token|secret|password/i.test(key)) clean[key] = text;
    }
  }
  return clean;
}

export type MetricoolHandoffTarget = {
  platform: string;
  enabled: boolean;
  caption: string;
  title?: string | null;
  tags?: readonly string[] | null;
  mediaKind?: string | null;
};

const NETWORK_LABEL: Record<MetricoolNetwork, MetricoolCopyBundle["network"]> = {
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube"
};

export function formatMetricoolPublication(instant: Date, timeZone: string): {
  date: string;
  publicationDate: { dateTime: string; timezone: string };
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset"
  }).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  const dateTime = `${read("year")}-${read("month")}-${read("day")}T${read("hour")}:${read("minute")}:${read("second")}`;
  const rawOffset = read("timeZoneName").replace(/^GMT|^UTC/, "");
  const offset = /[+-]\d{2}:\d{2}/.test(rawOffset) ? rawOffset : "+00:00";
  return { date: `${dateTime}${offset}`, publicationDate: { dateTime, timezone: timeZone } };
}

function httpsMedia(urls: readonly string[]): string[] {
  return urls.filter((url) => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }).slice(0, 10);
}

/**
 * Turns an already-approved StoryBoard drop into a Metricool MCP payload.
 * autoPublish stays false, so Metricool does not publish it by itself.
 */
export function buildMetricoolHandoff(input: {
  blogId: string;
  publicationAt: Date;
  timeZone: string;
  note: string;
  mediaUrls?: readonly string[];
  targets: readonly MetricoolHandoffTarget[];
}): MetricoolHandoff {
  const enabled = input.targets.filter((target) =>
    target.enabled && (METRICOOL_NETWORKS as readonly string[]).includes(target.platform)
  );
  if (enabled.length === 0) {
    throw new Error("Choose Facebook, Instagram, or YouTube before building a Metricool handoff.");
  }
  const when = formatMetricoolPublication(input.publicationAt, input.timeZone);
  const media = httpsMedia(input.mediaUrls ?? []);
  const video = enabled.some((target) => target.mediaKind === "video");
  const providers: MetricoolPostInfo["providers"] = [];
  const bundles: MetricoolCopyBundle[] = [];
  let facebookData: MetricoolPostInfo["facebookData"];
  let instagramData: MetricoolPostInfo["instagramData"];
  let youtubeData: MetricoolPostInfo["youtubeData"];
  for (const target of enabled) {
    const network = target.platform as MetricoolNetwork;
    if (providers.some((row) => row.network === network)) continue;
    providers.push({ network });
    const title = target.title?.trim() || null;
    bundles.push({ network: NETWORK_LABEL[network], text: target.caption, title });
    if (network === "facebook") facebookData = { type: "POST" };
    if (network === "instagram") instagramData = { type: video ? "REEL" : "POST" };
    if (network === "youtube") {
      youtubeData = {
        title: (title || target.caption || input.note).trim().slice(0, 100) || "Show",
        type: "video",
        privacy: "public",
        madeForKids: false,
        tags: (target.tags ?? []).map((tag) => tag.trim()).filter(Boolean).slice(0, 8)
      };
    }
  }
  const facebook = enabled.find((target) => target.platform === "facebook");
  const text = (facebook?.caption || enabled[0]?.caption || input.note).slice(0, 5000);
  const info: MetricoolPostInfo = {
    autoPublish: false,
    draft: false,
    text,
    media,
    providers,
    publicationDate: when.publicationDate,
    ...(facebookData ? { facebookData } : {}),
    ...(instagramData ? { instagramData } : {}),
    ...(youtubeData ? { youtubeData } : {})
  };
  const payload: MetricoolCreateScheduledPost = {
    date: when.date,
    blogId: input.blogId,
    info: JSON.stringify(info)
  };
  return metricoolHandoffSchema.parse({
    version: METRICOOL_HANDOFF_VERSION,
    blogId: input.blogId,
    publishes: false,
    autoPublish: false,
    payload,
    info,
    bundles,
    notice: "This is a copy for Metricool. autoPublish is off, so Metricool will not publish it by itself. StoryBoard has not marked this drop as posted."
  });
}
