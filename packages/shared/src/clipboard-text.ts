const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);

function isControl(code: number) {
  return code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

/** Soft hyphens, zero-width marks, and bidi overrides. Deleted, not turned into spaces, before redaction. */
function isHiddenFormat(code: number) {
  return code === 0x00ad || (code >= 0x200b && code <= 0x200f) || code === 0xfeff || code === 0x2060 || BIDI.has(code);
}

/**
 * Clipboard and read-only answer text.
 * U+00AD, zero-width characters, and bidi marks are deleted before email, phone, token, and query-URL redaction
 * so they cannot split a contact detail. C0/C1 controls become spaces and do not survive.
 */
export function scrubClipboardText(value: string | null | undefined): string {
  if (typeof value !== "string" || !value) return "";
  let cleaned = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (isHiddenFormat(code)) continue;
    if (isControl(code)) {
      cleaned += " ";
      continue;
    }
    cleaned += char;
  }
  const email = /[A-Z0-9._%+-]+\s*@\s*[A-Z0-9.-]+\.[A-Z]{2,}/gi;
  const token = /\b(?:sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+\S{8,})/gi;
  const phone = /(?:\+?\d{1,3}[\s.-])?(?:\(\d{3}\)\s*|\d{3}[\s.-])\d{3}[\s.-]\d{4}\b|\b\d{10,}\b/g;
  const queryUrl = /\b(?:https?:\/\/|www\.)\S*\?\S*/gi;
  return cleaned
    .replace(queryUrl, "[redacted]")
    .replace(/mailto:\S+/gi, "[redacted]")
    .replace(/sms:\S+/gi, "[redacted]")
    .replace(email, "[redacted]")
    .replace(token, "[redacted]")
    .replace(phone, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
}

/** Same redaction as `scrubClipboardText`, then bare URLs and scriptable schemes. */
export function scrubCopiedField(value: string | null | undefined): string {
  return scrubClipboardText(value)
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[redacted]")
    .replace(/\b(?:javascript|data|file):[^\s]*/gi, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
}
