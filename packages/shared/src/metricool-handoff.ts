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
  title: z.string().min(1).max(100),
  type: z.enum(["video", "short"]),
  privacy: z.literal("private"),
  madeForKids: z.boolean(),
  tags: z.array(z.string().min(1).max(40)).max(8)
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
  title: z.string().nullable(),
  youtubeData: metricoolYoutubeDataSchema.optional()
});
export type MetricoolCopyBundle = z.infer<typeof metricoolCopyBundleSchema>;

export const metricoolHandoffSchema = z.object({
  version: z.literal(METRICOOL_HANDOFF_VERSION),
  blogId,
  compatible: z.literal(true),
  publishes: z.literal(false),
  autoPublish: z.literal(false),
  payload: metricoolCreateScheduledPostSchema,
  info: metricoolPostInfoSchema,
  bundles: z.array(metricoolCopyBundleSchema).min(1),
  notice: z.string()
});
export type MetricoolHandoff = z.infer<typeof metricoolHandoffSchema>;

/**
 * Networks have different approved captions, so one scheduled Metricool post (one shared
 * `info.text`) cannot represent them without silently picking a winner. No `payload`/`info` is
 * offered here: each bundle is a manual copy for its own network, never an executable payload.
 */
export const metricoolManualCopySchema = z.object({
  version: z.literal(METRICOOL_HANDOFF_VERSION),
  blogId,
  compatible: z.literal(false),
  publishes: z.literal(false),
  autoPublish: z.literal(false),
  bundles: z.array(metricoolCopyBundleSchema).min(2),
  notice: z.string()
});
export type MetricoolManualCopy = z.infer<typeof metricoolManualCopySchema>;

export type MetricoolHandoffResult = MetricoolHandoff | MetricoolManualCopy;

export const metricoolAnalyticsPushSchema = z.object({
  capturedAt: z.string().datetime(),
  metrics: z.record(z.string(), z.union([z.string(), z.number()])).optional()
});

export const metricoolSyncSchema = z.object({
  metricoolPostId: z.string().trim().min(1).max(80).optional(),
  analytics: metricoolAnalyticsPushSchema.optional(),
  blogId: blogId.optional()
}).refine((value) => Boolean(value.metricoolPostId || value.analytics), {
  message: "Provide a Metricool post id or an analytics snapshot."
});
export type MetricoolSyncInput = z.infer<typeof metricoolSyncSchema>;

const ANALYTICS_KEYS = new Set([
  "impressions", "reach", "likes", "comments", "shares", "views", "followers",
  "subscribers", "saves", "clicks", "note"
]);

export function socialScheduleNote(metricool: { blogId: string } | null | undefined, referenceCount = 0): string {
  const brand = metricool?.blogId ? "Metricool brand saved." : "No Metricool blog is saved for this band.";
  const refs = referenceCount ? referenceCount + " saved reference" + (referenceCount === 1 ? "" : "s") +
    ". Check the date, platform and caption in Metricool." : "Check Metricool for upcoming posts.";
  return brand + " Live calendar unverified. " + refs;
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
      return new URL(url).protocol === "https:";
    } catch {
      return false;
    }
  }).slice(0, 10);
}

export class HandoffInputError extends Error {}

const METRICOOL_TEXT_LIMIT = 5000;
const METRICOOL_YOUTUBE_TITLE_LIMIT = 100;

function requireEnabledSupportedTargets(targets: readonly MetricoolHandoffTarget[]): MetricoolHandoffTarget[] {
  const enabled = targets.filter((target) =>
    target.enabled && (METRICOOL_NETWORKS as readonly string[]).includes(target.platform)
  );
  if (enabled.length === 0) {
    throw new HandoffInputError("Choose Facebook, Instagram, or YouTube before building a Metricool handoff.");
  }
  const seen = new Set<string>();
  for (const target of enabled) {
    if (seen.has(target.platform)) {
      throw new HandoffInputError(
        `This drop has two enabled ${NETWORK_LABEL[target.platform as MetricoolNetwork]} targets. ` +
          "Fix the duplicate before copying a Metricool handoff."
      );
    }
    seen.add(target.platform);
  }
  return enabled;
}

function requireApprovedCaption(target: MetricoolHandoffTarget): string {
  const label = NETWORK_LABEL[target.platform as MetricoolNetwork];
  const caption = target.caption;
  if (!caption.trim()) {
    throw new HandoffInputError(`${label} has no approved caption. Write one before copying a Metricool handoff.`);
  }
  if (caption.length > METRICOOL_TEXT_LIMIT) {
    throw new HandoffInputError(
      `${label}'s caption is ${caption.length} characters, over the handoff's ${METRICOOL_TEXT_LIMIT} character limit. ` +
        "Shorten it before copying a handoff."
    );
  }
  return caption;
}

function requireYoutubeTitle(caption: string, explicitTitle: string | null | undefined): string {
  const title = explicitTitle?.trim() ? explicitTitle : caption;
  if (title.length > METRICOOL_YOUTUBE_TITLE_LIMIT) {
    throw new HandoffInputError(
      `The YouTube title is ${title.length} characters, over the ${METRICOOL_YOUTUBE_TITLE_LIMIT} character limit. ` +
        "Shorten the YouTube title or caption before copying a handoff."
    );
  }
  return title;
}

/**
 * Turns an already-approved StoryBoard drop into a Metricool MCP payload.
 * autoPublish stays false, so Metricool does not publish it by itself.
 *
 * Metricool's `createScheduledPost` carries one shared `info.text` for every network on the post.
 * When every enabled network has the same approved caption, that is safe and this returns one
 * schedulable payload (`compatible: true`). When captions differ, a single shared payload would
 * silently apply one network's approved copy to the others, so this instead returns a manual,
 * non-executable copy per network (`compatible: false`) and no `payload`/`info`.
 */
export function buildMetricoolHandoff(input: {
  blogId: string;
  publicationAt: Date;
  timeZone: string;
  mediaUrls?: readonly string[];
  targets: readonly MetricoolHandoffTarget[];
}): MetricoolHandoffResult {
  const enabled = requireEnabledSupportedTargets(input.targets);
  const captions = new Map<MetricoolNetwork, string>();
  for (const target of enabled) {
    captions.set(target.platform as MetricoolNetwork, requireApprovedCaption(target));
  }
  const video = enabled.some((target) => target.mediaKind === "video");
  const bundles: MetricoolCopyBundle[] = [];
  const providers: MetricoolPostInfo["providers"] = [];
  let facebookData: MetricoolPostInfo["facebookData"];
  let instagramData: MetricoolPostInfo["instagramData"];
  let youtubeData: MetricoolPostInfo["youtubeData"];
  for (const target of enabled) {
    const network = target.platform as MetricoolNetwork;
    const caption = captions.get(network) as string;
    providers.push({ network });
    if (network === "facebook") facebookData = { type: "POST" };
    if (network === "instagram") instagramData = { type: video ? "REEL" : "POST" };
    if (network === "youtube") {
      const title = requireYoutubeTitle(caption, target.title);
      if ((target.tags?.length ?? 0) > 8 || target.tags?.some(tag => !tag.trim() || tag.length > 40)) {
        throw new HandoffInputError("Review the YouTube tags. Use up to eight tags of up to 40 characters each.");
      }
      youtubeData = {
        title,
        type: "video",
        privacy: "private",
        madeForKids: false,
        tags: [...(target.tags ?? [])]
      };
      bundles.push({ network: NETWORK_LABEL[network], text: caption, title, youtubeData });
    } else {
      bundles.push({ network: NETWORK_LABEL[network], text: caption, title: target.title ?? null });
    }
  }

  const distinctCaptions = new Set(captions.values());
  if (distinctCaptions.size > 1) {
    return metricoolManualCopySchema.parse({
      version: METRICOOL_HANDOFF_VERSION,
      blogId: input.blogId,
      compatible: false,
      publishes: false,
      autoPublish: false,
      bundles,
      notice:
        "These networks have different approved captions. Copy each one into Metricool by hand. Nothing was scheduled."
    });
  }

  const when = formatMetricoolPublication(input.publicationAt, input.timeZone);
  const media = httpsMedia(input.mediaUrls ?? []);
  const text = [...distinctCaptions][0] as string;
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
    compatible: true,
    publishes: false,
    autoPublish: false,
    payload,
    info,
    bundles,
    notice: "Copy the approved captions into Metricool. Automatic publishing is off in this copy. Nothing was scheduled."
  });
}
