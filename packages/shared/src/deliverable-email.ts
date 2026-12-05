/**
 * Whether an address can go in a real email To header. Local sign-in
 * identities (for example the Dev login operator on a private instance) use
 * reserved names such as `@localhost`; Gmail rejects those with "Invalid To
 * header". Pure and deterministic; it never contacts anyone.
 */
const RESERVED_TLDS = new Set(["localhost", "local", "test", "invalid", "example", "internal", "lan", "home"]);
const ADDRESS = /^[^\s@<>,;:"()[\]\\]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)$/;

export type DeliverableEmailCheck = { ok: true } | { ok: false; reason: "empty" | "malformed" | "reserved_domain" };

export function checkDeliverableEmail(address: string | null | undefined): DeliverableEmailCheck {
  const value = (address ?? "").trim();
  if (!value) return { ok: false, reason: "empty" };
  if (/[\r\n]/.test(value)) return { ok: false, reason: "malformed" };
  const match = ADDRESS.exec(value);
  if (!match) return { ok: false, reason: "malformed" };
  const labels = match[1]!.toLowerCase().split(".");
  if (labels.some((label) => !label || label.startsWith("-") || label.endsWith("-"))) return { ok: false, reason: "malformed" };
  const tld = labels.at(-1)!;
  if (!/^[a-z]{2,}$/.test(tld)) return { ok: false, reason: "malformed" };
  if (RESERVED_TLDS.has(tld)) return { ok: false, reason: "reserved_domain" };
  return { ok: true };
}

export function isDeliverableEmail(address: string | null | undefined) {
  return checkDeliverableEmail(address).ok;
}
