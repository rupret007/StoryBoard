import { describeTaskDueDate } from "@storyboard/shared";

const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);

/** Open tasks already on the My Tasks list. Ids, emails, and phone numbers stay off the clipboard. */
export type OpenTaskCopyInput = {
  title?: string | null;
  status?: string | null;
  dueAt?: string | Date | null;
  blockedReason?: string | null;
};

function isControl(code: number) {
  return code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

function isHiddenFormat(code: number) {
  return code === 0x00ad || (code >= 0x200b && code <= 0x200d) || code === 0xfeff || code === 0x2060 || BIDI.has(code);
}

/**
 * Soft hyphens, zero-width marks, and bidi overrides are deleted before redaction so they cannot split an email or phone.
 * Other control characters become spaces and do not survive into the clipboard text.
 */
function scrubTaskCopy(value: string | null | undefined): string {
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
  const phone = /(?:\+?\d{1,3}[\s.-])?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{10,}\b/g;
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

function statusLabel(status: string | null | undefined): "blocked" | "in progress" | "todo" {
  if (status === "blocked") return "blocked";
  if (status === "in_progress") return "in progress";
  return "todo";
}

function dueLabel(dueAt: string | Date | null | undefined, now: Date): string | null {
  const due = describeTaskDueDate(dueAt, now);
  if (!due) return null;
  if (due.timing === "past") return "overdue";
  if (due.timing === "today") return "today";
  return due.label;
}

/**
 * Plain text for the device clipboard. Open tasks only: status, title, and due label.
 * Nothing is sent.
 */
export function formatOpenTasksCopyText(tasks: readonly OpenTaskCopyInput[] | null | undefined, now: Date = new Date()): string {
  const open = (Array.isArray(tasks) ? tasks : []).filter((task) => task && task.status !== "done");
  if (!open.length) return "No open tasks.";
  const lines = ["Open tasks"];
  for (const task of open) {
    const title = scrubTaskCopy(task.title) || "Task";
    const status = statusLabel(task.status);
    const due = dueLabel(task.dueAt, now);
    const reason = scrubTaskCopy(task.blockedReason);
    lines.push(`• ${status} — ${title}${due ? ` — ${due}` : ""}${reason ? ` — ${reason}` : ""}`);
  }
  return lines.join("\n");
}
