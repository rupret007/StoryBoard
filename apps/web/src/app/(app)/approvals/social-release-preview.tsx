import {
  describeYouTubeRelease,
  readYouTubeRelease,
  socialReceiptLabel,
  youtubeAudienceLabel,
  youtubeReceiptDetail,
  youtubeReceiptStatus,
  type YouTubeReceipt
} from "@storyboard/shared";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function rows(value: unknown) {
  return Array.isArray(value) ? value.map(record) : [];
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null;
}

const STATES: ReadonlySet<string> = new Set(["private", "scheduled", "unlisted", "public", "processing", "failed", "missing"]);

export function youtubeApprovalProblem(payload: unknown) {
  const enabled = rows(record(payload).targets).filter((row) => row.enabled === true);
  const target = enabled.find((row) => row.platform === "youtube");
  if (!target) return null;
  const release = readYouTubeRelease(target.youtubeRelease);
  if (release?.visibility === "schedule" && enabled.length > 1) {
    return "Schedule YouTube separately. Other destinations would post immediately.";
  }
  return describeYouTubeRelease(target.youtubeRelease).problem;
}

/** The YouTube decision an owner carries out from Approvals, and what YouTube reported afterwards. */
export function SocialReleasePreview({ payload, waiting }: { payload: unknown; waiting: boolean }) {
  const source = record(payload);
  const target = rows(source.targets).find((row) => row.platform === "youtube" && row.enabled === true);
  if (!target) return null;
  const release = readYouTubeRelease(target.youtubeRelease);
  const summary = describeYouTubeRelease(target.youtubeRelease);
  const zone = release?.visibility === "schedule" ? release.timeZone : null;
  const execution = record(source.executionResult);
  const result = rows(execution.results).find((row) => row.platform === "youtube");
  const simulation = target.accountAdapterMode === "mock" || source.adapterMode === "mock" ||
    execution.socialMode === "mock" || result?.deliveryState === "simulated";
  const problem = waiting ? youtubeApprovalProblem(payload) : null;
  const state = !simulation && execution.socialMode === "real" && typeof result?.youtubeState === "string" && STATES.has(result.youtubeState)
    ? result.youtubeState as YouTubeReceipt["state"] : null;
  const checkedAt = text(result?.youtubeCheckedAt);
  const mismatch = result?.youtubeApprovalMismatch === true || result?.approvalMismatch === true;
  const confirmed = state === "public" ? result?.deliveryState === "published" &&
    result.posted === true && Boolean(text(result.externalPostId))
    : state === "processing" ? result?.deliveryState === "processing"
    : result?.deliveryState === "private_upload";
  const receipt = state && checkedAt && confirmed && !mismatch ? {
    state, checkedAt, processing: state === "processing", publishAt: text(result?.youtubePublishAt) ?? undefined, publishedAt: undefined
  } : null;
  const facts: Array<[string, string]> = [
    ["Channel", text(target.accountLabel) ?? "No connected channel"],
    ["Video", `${release?.sourceTargetId ? "Existing upload" : "New upload"}: ${text(target.title) ?? "Untitled"}`],
    ["Audience", youtubeAudienceLabel(typeof target.youtubeMadeForKids === "boolean" ? target.youtubeMadeForKids
      : release?.sourceTargetId ? null : false)],
    ["Action", summary.action],
    ["Date, time and zone", release?.visibility === "schedule"
      ? summary.when ?? `${release.local.replace("T", " ")} (${release.timeZone})`
      : release?.visibility === "public" ? "Right after it is carried out" : "No public release"]
  ];
  return (
    <section className="mt-3 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3" aria-label="YouTube release" data-testid="approval-youtube-release">
      {simulation ? (
        <p className="mb-2 text-sm text-[var(--text-secondary)]">YouTube simulation only. Nothing publishes here.</p>
      ) : null}
      <dl className="grid gap-2 text-sm [overflow-wrap:anywhere]">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="sb-label">{label}</dt>
            <dd className="text-[var(--text-primary)]">{value}</dd>
          </div>
        ))}
      </dl>
      {problem ? (
        <p role="alert" className="mt-2 text-sm text-[var(--warning)]">{problem} BandDuder will refuse this release. Draft a new one.</p>
      ) : null}
      {!simulation && result && !receipt ? (
        <p role="alert" className="mt-2 text-sm text-[var(--warning)]">
          {mismatch ? "The result differs from your approval." : "YouTube delivery is unconfirmed."} Check YouTube Studio before another attempt.
        </p>
      ) : null}
      {receipt ? (
        <p className="mt-2 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
          {socialReceiptLabel({
            // Rebuilds the label from the saved result, so a passed schedule never reads as public.
            status: youtubeReceiptStatus(receipt),
            externalPostId: text(result?.externalPostId)
          })}. {youtubeReceiptDetail(receipt, zone)}
        </p>
      ) : null}
      <a className="mt-1 inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline" href="/social">
        {waiting ? "Open Social" : "Open Social to check YouTube"}
      </a>
    </section>
  );
}
