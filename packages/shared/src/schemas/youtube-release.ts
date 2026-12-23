import { z } from "zod";
import { dateTimeLocalToIso } from "../zoned-date-time";

// Look up a prior upload by tenant-scoped receipt. Never trust a browser-supplied video ID.
const source = { sourceTargetId: z.string().trim().min(1).max(128).optional() };
export const youtubeReleaseSchema = z.discriminatedUnion("visibility", [
  z.object({ ...source, visibility: z.enum(["private", "unlisted", "public"]) }).strict(),
  z.object({
    ...source,
    visibility: z.literal("schedule"),
    local: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
    timeZone: z.string().trim().min(1).max(100)
  }).strict()
]);
export type YouTubeRelease = z.infer<typeof youtubeReleaseSchema>;

// Keep historical receipts readable. Revalidate the clock on writes, including just before provider I/O.
export function resolveYouTubeRelease(input: unknown, now = Date.now()) {
  const release = youtubeReleaseSchema.parse(input === undefined ? { visibility: "private" } : input);
  if (release.visibility !== "schedule") return release;
  const result = dateTimeLocalToIso(release.local, release.timeZone);
  if (!result.ok) throw new Error(result.message);
  if (!(Date.parse(result.value) > now)) throw new Error("Choose a future YouTube release time.");
  return { ...release, publishAt: result.value };
}
