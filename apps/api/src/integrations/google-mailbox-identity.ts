import { createHash } from "node:crypto";

/** The label is stored only after Google verifies the email claim. */
export function googleMailboxId(verifiedEmail: string | null | undefined): string | null {
  const email = verifiedEmail?.trim().toLowerCase();
  return email ? createHash("sha256").update(email).digest("hex") : null;
}
