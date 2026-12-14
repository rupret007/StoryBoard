export interface SentryIssue {
  id: string;
  shortId: string;
  title: string;
  count: string;
  permalink: string;
}
export function buildSentryIssuesRequest(options: {
  baseUrl?: string;
  org?: string;
  project?: string;
  release?: string;
  token: string;
}): { url: string; headers: Record<string, string> };
export function interpretSentryResponse(
  status: number,
  body: unknown
): { ok: true; issues: SentryIssue[] } | { ok: false; error: string };
export function runSentryCheck(options: {
  env: Record<string, string | undefined>;
  release: string | null;
  fetchImpl?: typeof fetch;
}): Promise<{ status: "skipped" | "pass" | "fail" | "error"; line: string; issues: SentryIssue[] }>;
