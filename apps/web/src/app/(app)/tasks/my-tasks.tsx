"use client";

import { Badge, SurfaceCard } from "@storyboard/ui";
import { describeTaskDueDate } from "@storyboard/shared";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { formatOpenTasksCopyText } from "@/lib/task-tools";
import type { Task } from "@/lib/types";

export function MyTasks({ artistId, tasks, canManage, onSaved }: { artistId: string; tasks: Task[]; canManage: boolean; onSaved: () => void }) {
  const open = tasks.filter((task) => task.status !== "done");
  const [copy, setCopy] = useState<{ mode: "copied" | "manual"; text: string } | null>(null);
  const artistRef = useRef(artistId);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  artistRef.current = artistId;

  function clearCopyTimer() {
    if (copyTimer.current != null) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (copyTimer.current != null) {
        clearTimeout(copyTimer.current);
        copyTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setCopy(null);
    if (copyTimer.current != null) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }, [artistId]);

  async function copyOpen() {
    clearCopyTimer();
    const text = formatOpenTasksCopyText(open, new Date());
    const requestedArtist = artistRef.current;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
      if (!mounted.current || artistRef.current !== requestedArtist) return;
      setCopy({ mode: "copied", text });
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null;
        if (mounted.current) setCopy((current) => current?.mode === "copied" ? null : current);
      }, 2500);
    } catch {
      if (!mounted.current || artistRef.current !== requestedArtist) return;
      setCopy({ mode: "manual", text });
    }
  }

  return <section className="min-w-0 space-y-3" aria-label="My tasks">
    {open.length > 0 ? <div className="flex min-w-0 flex-wrap items-center gap-2">
      <button type="button" className="sb-btn-secondary min-h-11 max-w-full min-w-0 whitespace-normal" data-testid="copy-open-tasks" onClick={() => void copyOpen()}>Copy open tasks</button>
      {copy?.mode === "copied" ? <span role="status" data-testid="copy-open-tasks-status" className="inline-flex min-h-11 items-center rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] px-3 text-sm font-medium text-[var(--text-secondary)]">Copied</span> : null}
    </div> : null}
    {copy?.mode === "manual" ? <div className="min-w-0 max-w-full" data-testid="copy-open-tasks-fallback-wrap">
      <p role="status" className="text-xs text-[var(--text-muted)]">Select and copy the open tasks. Nothing was sent.</p>
      <textarea aria-label="Open tasks" data-testid="copy-open-tasks-fallback" className="sb-input box-border mt-1.5 min-h-11 w-full min-w-0 max-w-full" readOnly value={copy.text} rows={6} />
      <button type="button" className="sb-btn-secondary mt-2 min-h-11 max-w-full whitespace-normal" data-testid="copy-open-tasks-dismiss" onClick={() => { clearCopyTimer(); setCopy(null); }}>Dismiss</button>
    </div> : null}
    {!open.length ? <p className="text-sm text-[var(--text-muted)]">No open tasks are assigned to you. All band tasks remain available.</p> : null}
    {open.map((task) => <MyTask key={task.id} artistId={artistId} task={task} canManage={canManage} onSaved={onSaved} />)}
  </section>;
}

function MyTask({ artistId, task, canManage, onSaved }: { artistId: string; task: Task; canManage: boolean; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const due = describeTaskDueDate(task.dueAt);
  const waiting = (task.prerequisites ?? []).filter((item) => item.prerequisiteTask.status !== "done");
  async function setStatus(status: "in_progress" | "done") {
    setBusy(true); setError("");
    try { await apiFetch(`/tasks/${task.id}`, { method: "PATCH", artistId, json: { status } }); onSaved(); }
    catch (err) { setError(err instanceof Error ? err.message : "Task update failed"); }
    finally { setBusy(false); }
  }
  return <SurfaceCard>
    <div className="flex items-start justify-between gap-3"><h2 className="min-w-0 break-words font-semibold">{task.title}</h2><Badge variant={task.status === "blocked" ? "danger" : "neutral"}>{task.status.replaceAll("_", " ")}</Badge></div>
    <p className="mt-2 text-sm text-[var(--text-muted)]">{due ? `${due.label}${due.timing === "past" ? " (overdue)" : due.timing === "today" ? " (today)" : ""}` : "No due date recorded"}</p>
    {task.blockedReason ? <p className="mt-2 text-sm">Blocked: {task.blockedReason}</p> : null}
    {task.waitingOn ? <p className="mt-2 text-sm">Waiting on: {task.waitingOn}</p> : null}
    {waiting.length ? <p className="mt-2 text-sm">First finish: {waiting.map((item) => item.prerequisiteTask.title).join(", ")}</p> : null}
    {canManage ? <div className="mt-4 flex min-w-0 flex-wrap gap-2">
      {task.status === "todo" ? <button type="button" className="sb-btn-secondary min-h-11 max-w-full min-w-0 whitespace-normal" disabled={busy || waiting.length > 0} onClick={() => void setStatus("in_progress")}>Start task</button> : null}
      <button type="button" className="sb-btn-primary min-h-11 max-w-full min-w-0 whitespace-normal" disabled={busy || waiting.length > 0 || task.status === "blocked"} onClick={() => void setStatus("done")}>Mark done</button>
      {task.status === "blocked" ? <p className="text-sm text-[var(--text-muted)]">Resolve the blocker in All band tasks before marking this done.</p> : null}
    </div> : null}
    {error ? <p className="mt-2 text-sm text-red-300" role="alert">{error}</p> : null}
  </SurfaceCard>;
}
