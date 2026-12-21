import { z } from "zod";

export const catalog = {
  openai: ["gpt-5.4-mini", "gpt-5.4"],
  anthropic: ["claude-sonnet-4-6", "claude-opus-4-6"]
} as const;
export const providerSchema = z.enum(["openai", "anthropic"]);
export const keySchema = z.string().min(16).max(512).regex(/^[A-Za-z0-9_.-]+$/);
export type Provider = keyof typeof catalog;

export function supported(provider: Provider, model: string) {
  return catalog[provider].some(value => value === model);
}

// GET model metadata only. Never follow a redirect with credentials or consume a response body.
export async function probe(provider: Provider, model: string, key: string) {
  if (!supported(provider, model)) return "unsupported";
  const origin = provider === "openai" ? "https://api.openai.com" : "https://api.anthropic.com";
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (provider === "anthropic") headers["anthropic-version"] = "2026-10-21";
  try {
    const response = await fetch(`${origin}/v1/models/${model}`, {
      method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(4000)
    });
    await response.body?.cancel();
    if (response.status === 200) return "connected";
    if (response.status === 401 || response.status === 403) return "denied";
    if (response.status === 404) return "unsupported";
  } catch {
    // Never propagate transport diagnostics, which can contain request headers.
  }
  return "unavailable";
}
