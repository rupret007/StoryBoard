import { describeTaskDueDate, scrubClipboardText } from "@storyboard/shared";

/** Open tasks already on the My Tasks list. Ids, emails, and phone numbers stay off the clipboard. */
export type OpenTaskCopyInput = {
  title?: string | null;
  status?: string | null;
  dueAt?: string | Date | null;
  blockedReason?: string | null;
};

/**
 * Soft hyphens, zero-width marks, and bidi overrides are deleted before redaction so they cannot split an email or phone.
 * Other control characters become spaces and do not survive into the clipboard text.
 */
function scrubTaskCopy(value: string | null | undefined): string {
  return scrubClipboardText(value);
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
