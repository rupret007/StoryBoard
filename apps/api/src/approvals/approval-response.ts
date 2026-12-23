import { optOutSentence } from "../booking-agent/outbound-compliance";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function pick(source: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
}

function presentCompliancePayload(value: unknown, owner: boolean): unknown {
  if (typeof value === "string" && !owner) {
    const footer = value.lastIndexOf(`\n\n${optOutSentence}`);
    if (footer !== -1) return value.slice(0, footer);
  }
  if (Array.isArray(value)) return value.map((item) => presentCompliancePayload(item, owner));
  if (!value || typeof value !== "object" || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "headers")
    .map(([key, entry]) => [key, presentCompliancePayload(entry, owner)]));
}

/** HTTP-only projection: historical provider errors and media bearer URLs stay server-side. */
export function presentApprovalResponse(value: unknown, owner = false): unknown {
  if (Array.isArray(value)) return value.map((item) => presentApprovalResponse(item, owner));
  if (!value || typeof value !== "object" || value instanceof Date) return value;
  const source = record(value);
  const result = Object.fromEntries(Object.entries(source).filter(([key]) => key !== "approvedSnapshot" && key !== "executionClaimId").map(([key, entry]) => [key, presentApprovalResponse(entry, owner)]));
  if (record(source.payload).bookingAgentCompliance === true) {
    result.payload = presentCompliancePayload(source.payload, owner);
  }
  if (source.actionType !== "social_post_batch" || !source.payload) return result;
  const payload = record(source.payload);
  const safe = pick(payload, ["postId", "voiceKey", "adapterMode", "mediaKind", "reviewFingerprint"]);
  safe.targets = Array.isArray(payload.targets) ? payload.targets.map((target) => pick(record(target), [
    "targetId", "platform", "enabled", "caption", "title", "tags", "includeFacebookEvent",
    "facebookEventName", "facebookEventStartsAt", "facebookEventPlace", "accountExternalId", "accountLabel", "accountVoiceKey", "accountAdapterMode",
    "youtubeRelease", "youtubePublishAt", "youtubeMadeForKids"
  ])) : [];
  if (payload.dryRunPreview) {
    const preview = record(payload.dryRunPreview);
    safe.dryRunPreview = { ...pick(preview, ["at", "socialMode"]),
      wouldPublish: Array.isArray(preview.wouldPublish)
        ? preview.wouldPublish.map((entry) => pick(record(entry), ["platform", "account", "accountAdapterMode", "includeFacebookEvent", "youtubeRelease", "youtubePublishAt"])) : [] };
  }
  if (typeof payload.rejectionReason === "string") safe.rejectionReason = payload.rejectionReason;
  if (payload.executionError) safe.executionError = "Social execution needs review. Check the platform before preparing another approval.";
  if (payload.executionResult) {
    const execution = record(payload.executionResult);
    safe.executionResult = {
      ...pick(execution, ["at", "socialMode"]),
      results: Array.isArray(execution.results) ? execution.results.map((entry) => {
        const row = record(entry);
        const state = execution.socialMode === "mock" ? "simulated" : row.deliveryState ?? "unknown";
        const adapterDraftOnly = row.isDraftOnly;
        const isDraftOnly =
          typeof adapterDraftOnly === "boolean"
            ? adapterDraftOnly
            : ["private_upload", "draft_only", "processing"].includes(String(state));
        const youtube = row.platform === "youtube";
        const mismatch = youtube && row.youtubeApprovalMismatch === true;
        const posted = execution.socialMode === "real" && state === "published" && Boolean(row.externalPostId) &&
          (!youtube || (row.youtubeState === "public" && !mismatch));
        // A video ID alone grants access to an unlisted video. Project old payloads with the same privacy rules.
        return { ...pick(row, ["platform", "youtubeState", "youtubePublishAt", "youtubeCheckedAt", "youtubeApprovalMismatch"]),
          ...(!youtube || posted ? pick(row, ["externalPostId", "externalPostUrl"]) : {}),
          deliveryState: mismatch ? "unknown" : state,
          posted,
          isDraftOnly,
          ...(row.error ? { error: "Platform outcome needs review." } : {}) };
      }) : []
    };
  }
  result.payload = safe;
  return result;
}
