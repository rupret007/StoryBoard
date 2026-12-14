export const MIN_TAP_PX: number;
export const SMOKE_PAGES: { id: string; path: string }[];
export const STAGE_LINK_PAGES: string[];
export const TAP_TARGET_SELECTOR: string;

export interface TapFact {
  label: string;
  width: number;
  height: number;
  left: number;
  right: number;
  hidden: boolean;
  inHiddenTree: boolean;
  inlineTextLink: boolean;
  checkboxLabelHeight: number | null;
}

export function collectTapFacts(selector: string): {
  vw: number;
  overflow: number;
  wide: string[];
  candidates: TapFact[];
};
export function findSmallTapTargets(candidates: TapFact[], vw: number, min?: number): string[];
export function isAllowedHttpFailure(
  status: number,
  url: string,
  options: { signedOut: boolean; apiBase: string }
): boolean;

export interface SmokeRow {
  project: string;
  id: string;
  title: string;
  status: "pass" | "fail" | "skip";
  ms: number;
  detail: string;
}

export function summarizeResults(report: unknown): {
  rows: SmokeRow[];
  counts: { pass: number; fail: number; skip: number };
};
export function formatTable(rows: SmokeRow[]): string;
export function redactSecrets(text: string, secrets: (string | undefined)[]): string;
export class SmokeConfigError extends Error {}
export function resolveSmokeConfig(
  env: Record<string, string | undefined>,
  options?: { root?: string; now?: Date }
): {
  baseUrl: string;
  apiUrl: string;
  outDir: string;
  requireLogin: boolean;
  release: string | null;
};
export function smokeExitCode(result: { browserFailed: boolean; sentryStatus: string }): 0 | 1 | 2 | 3;
