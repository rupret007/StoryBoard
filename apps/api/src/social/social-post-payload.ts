import { socialPostBatchPayloadSchema, type SocialPostBatchPayload } from "@storyboard/shared";

// Pure approval data validation. Preview and execution share a schema without
// bringing the publishing adapter into the handoff.
export function parseSocialPostPayload(payload: unknown): SocialPostBatchPayload {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return socialPostBatchPayloadSchema.parse(payload);
  }
  const source = { ...payload } as Record<string, unknown>;
  for (const key of ["dryRunPreview", "executionResult", "executionError", "executionFailedAt"]) delete source[key];
  return socialPostBatchPayloadSchema.parse(source);
}
