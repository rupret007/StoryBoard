import type { SystemMailCategory } from "./system-mail.types";

function assertHeaderValue(value: string) {
  if (/[\r\n\0]/.test(value)) throw new Error("Unsafe mail header value");
  return value;
}

/**
 * RFC 2369 and RFC 8058 headers for non-security system mail. The https URL
 * enables one-click unsubscribe; the mailto is a fallback for clients that only
 * support the older form. Security mail returns no headers.
 */
export function buildUnsubscribeHeaders(input: {
  category: SystemMailCategory;
  unsubscribeUrl?: string | null;
  fallbackMailto?: string | null;
}): Record<string, string> {
  if (input.category === "security") return {};
  const targets: string[] = [];
  if (input.unsubscribeUrl) {
    const url = new URL(input.unsubscribeUrl);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      throw new Error("Unsubscribe URL must use https");
    }
    targets.push(`<${assertHeaderValue(url.toString())}>`);
  }
  if (input.fallbackMailto) {
    targets.push(`<mailto:${assertHeaderValue(input.fallbackMailto)}?subject=unsubscribe>`);
  }
  if (!targets.length) return {};
  return {
    "List-Unsubscribe": targets.join(", "),
    ...(input.unsubscribeUrl ? { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {})
  };
}
