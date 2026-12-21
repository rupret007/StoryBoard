import type { GuardrailFinding, GuardrailSeverity, GuardrailFix } from "./types";

export function finding(code: string, title: string, detail: string, severity: GuardrailSeverity = "block",
  fix: GuardrailFix | null = null): GuardrailFinding {
  return { code, title: title.slice(0, 60), detail: detail.slice(0, 240), severity,
    tier: severity === "block" ? 3 : 1, overridable: false, quote: null, fix };
}

export function unavailable() {
  return finding("evaluation_failed", "We couldn’t check this email", "Check the draft and recipient, then try again. Nothing was sent.");
}
