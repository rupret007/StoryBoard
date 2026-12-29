"use client";

import { Badge, EmptyState, SurfaceCard } from "@storyboard/ui";
import { CheckCircle2, CircleAlert, Link2, ListTodo, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ApiHttpError, apiFetch } from "@/lib/api";
import type { BandMember, BookingOpportunity, Task } from "@/lib/types";
import { describeTaskDueDate } from "@storyboard/shared";

import { MyTasks } from "./my-tasks";

const STATUSES = ["todo", "in_progress", "blocked", "done"] as const;

export function TasksClient({
  initialTasks,
  opportunities,
  members,
  loadError,
  contextError,
  artistId,
  currentOperatorId,
  canManage,
  showAll = false
}: {
  initialTasks: Task[];
  opportunities: BookingOpportunity[];
  members: BandMember[];
  loadError?: string;
  contextError?: string;
  artistId: string | null;
  currentOperatorId: string | null;
  canManage: boolean;
  /** A link from a show opens the whole band's list: its jobs often have no owner yet. */
  showAll?: boolean;
}) {
  const router = useRouter();
  const me = members.find((member) => member.active && currentOperatorId && member.linkedOperatorId === currentOperatorId);
  const [scope, setScope] = useState<"mine" | "all">(me && !showAll ? "mine" : "all");
  // The list arrives after the browser has looked for the link's anchor, so go to it once it is here.
  useEffect(() => {
    if (window.location.hash === "#band-task-list") document.getElementById("band-task-list")?.scrollIntoView({ block: "start" });
  }, []);
  const now = useMemo(() => new Date(), []);
  const grouped = useMemo(() => {
    const blocked: Task[] = [];
    const overdue: Task[] = [];
    const open: Task[] = [];
    const done: Task[] = [];
    for (const t of initialTasks) {
      if (t.status === "done") {
        done.push(t);
        continue;
      }
      if (t.status === "blocked") {
        blocked.push(t);
        continue;
      }
      if (describeTaskDueDate(t.dueAt, now)?.timing === "past") {
        overdue.push(t);
      } else {
        open.push(t);
      }
    }
    return { blocked, overdue, open, done };
  }, [initialTasks, now]);

  const [title, setTitle] = useState("");
  const [opportunityId, setOpportunityId] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [bandMemberId, setBandMemberId] = useState("");
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState("");
  const [createNotice, setCreateNotice] = useState("");

  async function createTask(e: React.FormEvent) {
    e.preventDefault();
    if (!artistId || !canManage || busy) return;
    setCreateError("");
    setCreateNotice("");
    if (!title.trim()) {
      setCreateError("Enter a task title.");
      return;
    }
    setBusy(true);
    try {
      await apiFetch("/tasks", {
        method: "POST",
        artistId,
        json: {
          title: title.trim(),
          opportunityId: opportunityId || undefined,
          dueAt: dueAt || undefined,
          bandMemberId: bandMemberId || null
        }
      });
      setTitle("");
      setOpportunityId("");
      setDueAt("");
      setBandMemberId("");
      setCreateNotice(`Task created: ${title.trim()}.`);
      router.refresh();
    } catch (err) {
      setCreateError(
        err instanceof ApiHttpError && err.status < 500
          ? err.message
          : "Could not confirm whether the task was created. Your draft is still here. Check the task list before trying again."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      {loadError ? (
        <div role="alert" className="text-sm text-amber-200">
          {loadError} <button className="sb-btn-secondary" onClick={() => router.refresh()}>Reload tasks</button>
        </div>
      ) : null}
      {!loadError && contextError ? (
        <div role="alert" className="text-sm text-amber-200">
          {contextError} <button type="button" className="sb-btn-secondary" onClick={() => router.refresh()}>Reload context</button>
        </div>
      ) : null}

      {!loadError ? <div className="space-y-2">
        {me ? <><label><span className="sb-label">Task view</span><select className="sb-select mt-1" value={scope} onChange={(event) => setScope(event.target.value as "mine" | "all")}><option value="mine">My tasks · {me.name}</option><option value="all">All band tasks</option></select></label>{scope === "mine" && artistId ? <MyTasks artistId={artistId} tasks={initialTasks.filter((task) => task.bandMemberId === me.id)} canManage={canManage} onSaved={() => router.refresh()} /> : null}</> : <p className="text-sm text-[var(--text-muted)]">Your account is not linked to an active performer. Ask an owner to link it in <a className="text-[var(--accent)] inline-flex min-h-11 items-center" href="/duder#member-accounts">Duder → Member accounts</a> to show My tasks.</p>}
        {!canManage ? <p className="text-sm text-[var(--text-muted)]">Read-only access. An owner or member can update tasks.</p> : null}
      </div> : null}
      <div hidden={scope === "mine" && Boolean(me)}>
      <fieldset className="m-0 min-w-0 space-y-8 border-0 p-0" disabled={!canManage || Boolean(loadError)}>
      <SurfaceCard>
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          New follow-up
        </h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          Every real commitment needs an owner and a credible date. If work is
          blocked, record why and who the band is waiting on.
        </p>
        <form
          className="mt-4 grid gap-4 sm:grid-cols-4"
          onSubmit={(ev) => void createTask(ev)}
        >
          <label className="sm:col-span-4">
            <span className="sb-label">Title</span>
            <input
              required
              className="sb-input mt-1.5"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label>
            <span className="sb-label">Owner</span>
            <select className="sb-select mt-1.5" value={bandMemberId} onChange={(e) => setBandMemberId(e.target.value)}>
              <option value="">Unassigned</option>
              {members.filter((member) => member.active).map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select>
          </label>
          <label>
            <span className="sb-label">Opportunity</span>
            <select
              className="sb-select mt-1.5"
              value={opportunityId}
              onChange={(e) => setOpportunityId(e.target.value)}
            >
              <option value="">None</option>
              {opportunities.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="sb-label">Due date</span>
            <input
              type="date"
              className="sb-input mt-1.5"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
            />
          </label>
          <div className="flex items-end">
            <button type="submit" disabled={busy} className="sb-btn-primary">
              Create task
            </button>
          </div>
        </form>
        <p role="status" className="sr-only">{createNotice}</p>
        {createError ? <p role="alert" className="mt-3 text-sm text-red-200">{createError}</p> : null}
      </SurfaceCard>

      {loadError ? null : initialTasks.length === 0 ? (
        <EmptyState
          title="No tasks"
          description="Create follow-ups so dashboard and summaries can surface what needs attention."
          icon={<ListTodo className="h-6 w-6" />}
        />
      ) : (
        <div id="band-task-list" className="scroll-mt-20 space-y-6">
          <TaskSection
            title="Blocked"
            subtitle="Cannot move until a recorded blocker is resolved"
            tasks={grouped.blocked}
            tone="danger"
            onSaved={() => router.refresh()}
            members={members}
            allTasks={initialTasks}
            artistId={artistId}
          />
          <TaskSection
            title="Overdue"
            subtitle="Due date in the past, not done"
            tasks={grouped.overdue}
            tone="warning"
            onSaved={() => router.refresh()}
            members={members}
            allTasks={initialTasks}
            artistId={artistId}
          />
          <TaskSection
            title="Open"
            subtitle="Upcoming or no due date"
            tasks={grouped.open}
            tone="neutral"
            onSaved={() => router.refresh()}
            members={members}
            allTasks={initialTasks}
            artistId={artistId}
          />
          <TaskSection
            title="Done"
            subtitle="Completed"
            tasks={grouped.done}
            tone="success"
            onSaved={() => router.refresh()}
            members={members}
            allTasks={initialTasks}
            artistId={artistId}
          />
        </div>
      )}
      </fieldset>
      </div>
    </div>
  );
}

function TaskSection({
  title,
  subtitle,
  tasks,
  tone,
  onSaved,
  members,
  allTasks,
  artistId
}: {
  title: string;
  subtitle: string;
  tasks: Task[];
  tone: "danger" | "warning" | "neutral" | "success";
  onSaved: () => void;
  members: BandMember[];
  allTasks: Task[];
  artistId: string | null;
}) {
  if (tasks.length === 0) {
    return null;
  }
  const border =
    tone === "danger"
      ? "border-red-500/20"
      : tone === "warning"
        ? "border-amber-500/20"
      : tone === "success"
        ? "border-emerald-500/20"
        : "border-[var(--border)]";

  return (
    <SurfaceCard className={border}>
      <div className="mb-4 flex items-center gap-2">
        {tone === "danger" ? (
          <CircleAlert className="h-4 w-4 text-red-400" />
        ) : tone === "warning" ? (
          <CircleAlert className="h-4 w-4 text-amber-400" />
        ) : tone === "success" ? (
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
        ) : (
          <ListTodo className="h-4 w-4 text-[var(--accent)]" />
        )}
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            {title}
          </h2>
          <p className="text-xs text-[var(--text-muted)]">{subtitle}</p>
        </div>
        <Badge variant={tone === "danger" ? "danger" : tone === "warning" ? "warning" : tone === "success" ? "success" : "neutral"} className="ml-auto">
          {tasks.length}
        </Badge>
      </div>
      <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label={`${title} tasks table`}>
        <table className="w-full text-left text-sm max-md:block md:min-w-[1420px]">
          <caption className="sr-only">{title} tasks</caption>
          <thead className="max-md:hidden text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <tr>
              <th scope="col" className="pb-2 pr-4">Task</th>
              <th scope="col" className="pb-2 pr-4">Status</th>
              <th scope="col" className="pb-2 pr-4">Owner</th>
              <th scope="col" className="pb-2 pr-4">Due</th>
              <th scope="col" className="pb-2 pr-4">Waiting on</th>
              <th scope="col" className="pb-2 pr-4">Blocker</th>
              <th scope="col" className="pb-2 pr-4">Prerequisites</th>
              <th scope="col" className="pb-2 pr-4">Opportunity</th>
              <th scope="col" className="pb-2 w-24"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="max-md:block">
            {tasks.map((t) => (
              <TaskRow artistId={artistId} key={t.id} task={t} onSaved={onSaved} members={members} allTasks={allTasks} />
            ))}
          </tbody>
        </table>
      </div>
    </SurfaceCard>
  );
}

/** Phones show each task as a card with no column headings, so each field carries its own. Controls keep their full aria-label. */
function PhoneLabel({ children }: { children: string }) {
  return <span aria-hidden="true" className="sb-label mb-1 md:hidden">{children}</span>;
}

function TaskRow({
  task: t,
  onSaved,
  members,
  allTasks,
  artistId
}: {
  task: Task;
  onSaved: () => void;
  members: BandMember[];
  allTasks: Task[];
  artistId: string | null;
}) {
  const savedOwnerValue = t.bandMemberId ?? (t.ownerLabel ? `legacy:${t.ownerLabel}` : "");
  const [status, setStatus] = useState(t.status);
  const [ownerValue, setOwnerValue] = useState(savedOwnerValue);
  const [dueAt, setDueAt] = useState(t.dueAt?.slice(0, 10) ?? "");
  const [waitingOn, setWaitingOn] = useState(t.waitingOn ?? "");
  const [blockedReason, setBlockedReason] = useState(t.blockedReason ?? "");
  const [prerequisiteTaskId, setPrerequisiteTaskId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setStatus(t.status);
    setOwnerValue(savedOwnerValue);
    setDueAt(t.dueAt?.slice(0, 10) ?? "");
    setWaitingOn(t.waitingOn ?? "");
    setBlockedReason(t.blockedReason ?? "");
  }, [t.status, t.bandMemberId, t.ownerLabel, t.dueAt, t.waitingOn, t.blockedReason, savedOwnerValue]);

  const changed = status !== t.status || ownerValue !== savedOwnerValue || dueAt !== (t.dueAt?.slice(0, 10) ?? "") || waitingOn !== (t.waitingOn ?? "") || (status === "blocked" ? blockedReason !== (t.blockedReason ?? "") : Boolean(t.blockedReason));

  async function save() {
    if (!artistId || !changed || (status === "blocked" && !blockedReason.trim())) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/tasks/${t.id}`, {
        method: "PATCH",
        artistId,
        json: { status, ...(ownerValue !== savedOwnerValue ? { bandMemberId: ownerValue && !ownerValue.startsWith("legacy:") ? ownerValue : null } : {}), dueAt: dueAt || null, waitingOn: status === "done" ? null : waitingOn.trim() || null, blockedReason: status === "blocked" ? blockedReason.trim() : null }
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Task update failed");
    } finally {
      setBusy(false);
    }
  }

  async function addPrerequisite() {
    if (!artistId || !prerequisiteTaskId) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/tasks/${t.id}/prerequisites`, { method: "POST", artistId, json: { prerequisiteTaskId } });
      setPrerequisiteTaskId("");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add prerequisite");
    } finally {
      setBusy(false);
    }
  }

  async function removePrerequisite(id: string) {
    if (!artistId) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/tasks/${t.id}/prerequisites/${id}`, { method: "DELETE", artistId });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove prerequisite");
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr id={`task-${t.id}`} className="scroll-mt-20 border-t border-[var(--border)] max-md:grid max-md:grid-flow-dense max-md:grid-cols-2 max-md:gap-3 max-md:py-4">
      <th scope="row" className="py-3 pr-4 text-left font-normal text-[var(--text-primary)] max-md:col-span-2 max-md:p-0 max-md:font-medium max-md:[overflow-wrap:anywhere]">{t.title}</th>
      <td className="py-3 pr-4 max-md:min-w-0 max-md:p-0">
        <PhoneLabel>Status</PhoneLabel>
        <select
          className="sb-select py-1.5 text-xs"
          aria-label={`Status for ${t.title}`}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace("_", " ")}
            </option>
          ))}
        </select>
      </td>
      <td className="py-3 pr-4 max-md:col-span-2 max-md:min-w-0 max-md:p-0">
        <PhoneLabel>Owner</PhoneLabel>
        <select className="sb-select py-1.5 text-xs" aria-label={`Owner for ${t.title}`} value={ownerValue} onChange={(e) => setOwnerValue(e.target.value)}>
          <option value="">Unassigned</option>
          {t.ownerLabel && !t.bandMemberId ? <option value={`legacy:${t.ownerLabel}`}>{t.ownerLabel} (legacy label)</option> : null}
          {members.map((member) => <option key={member.id} value={member.id} disabled={!member.active}>{member.name}{member.active ? "" : " (inactive)"}</option>)}
        </select>
      </td>
      <td className="py-3 pr-4 tabular-nums text-[var(--text-secondary)] max-md:min-w-0 max-md:p-0">
        <PhoneLabel>Due</PhoneLabel>
        <input className="sb-input md:min-w-36 py-1.5 text-xs" type="date" aria-label={`Due date for ${t.title}`} value={dueAt} disabled={status === "done"} onChange={(event) => setDueAt(event.target.value)} />
        {t.deferralCount ? <span className="mt-1 block text-[10px] text-amber-300">Deferred {t.deferralCount}×</span> : null}
      </td>
      <td className="py-3 pr-4 max-md:col-span-2 max-md:min-w-0 max-md:p-0">
        <PhoneLabel>Waiting on</PhoneLabel>
        <input className="sb-input md:min-w-40 py-1.5 text-xs" aria-label={`Waiting on for ${t.title}`} value={waitingOn} disabled={status === "done"} maxLength={240} onChange={(event) => setWaitingOn(event.target.value)} placeholder="Person or organization" />
      </td>
      <td className={`py-3 pr-4 max-md:col-span-2 max-md:p-0 ${status === "blocked" ? "" : "max-md:hidden"}`}>
        <PhoneLabel>What is holding it up</PhoneLabel>
        {status === "blocked" ? <input className="sb-input md:min-w-56 py-1.5 text-xs" aria-label={`Blocker for ${t.title}`} value={blockedReason} required maxLength={1000} onChange={(event) => setBlockedReason(event.target.value)} placeholder="What prevents the next step?" /> : <span className="text-[var(--text-muted)]">-</span>}
      </td>
      <td className={`py-3 pr-4 max-md:col-span-2 max-md:min-w-0 max-md:p-0 ${status === "done" && !t.prerequisites?.length ? "max-md:hidden" : ""}`}>
        <PhoneLabel>Finish first</PhoneLabel>
        <div className="space-y-2 md:min-w-64">
          {(t.prerequisites ?? []).map((dependency) => <div key={dependency.id} className="flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-xs"><Link2 className="h-3 w-3 shrink-0 text-[var(--accent)]" /><span className="min-w-0 flex-1 truncate">{dependency.prerequisiteTask.title}</span><Badge variant={dependency.prerequisiteTask.status === "done" ? "success" : "warning"}>{dependency.prerequisiteTask.status.replace("_", " ")}</Badge><button type="button" className="rounded p-0.5 hover:bg-[var(--surface-1)]" aria-label={`Remove prerequisite ${dependency.prerequisiteTask.title} from ${t.title}`} disabled={busy} onClick={() => void removePrerequisite(dependency.prerequisiteTaskId)}><X className="h-3.5 w-3.5" /></button></div>)}
          {status !== "done" ? <div className="flex gap-1"><select className="sb-select min-w-0 flex-1 py-1.5 text-xs" aria-label={`Prerequisite for ${t.title}`} value={prerequisiteTaskId} onChange={(event) => setPrerequisiteTaskId(event.target.value)}><option value="">Add prerequisite…</option>{allTasks.filter((candidate) => candidate.id !== t.id && !(t.prerequisites ?? []).some((dependency) => dependency.prerequisiteTaskId === candidate.id)).map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.title}{candidate.status === "done" ? " (done)" : ""}</option>)}</select><button type="button" className="sb-btn-ghost px-2 py-1.5 text-xs" disabled={busy || !prerequisiteTaskId} onClick={() => void addPrerequisite()}>Add</button></div> : null}
        </div>
      </td>
      <td className={`py-3 pr-4 text-[var(--text-muted)] max-md:col-span-2 max-md:p-0 ${t.opportunity ? "" : "max-md:hidden"}`}>
        <PhoneLabel>Booking</PhoneLabel>
        {t.opportunity?.title ?? "-"}
      </td>
      <td className="py-3 max-md:col-span-2 max-md:p-0">
        <button
          type="button"
          aria-label={`Save task: ${t.title}`}
          disabled={busy || !changed || (status === "blocked" && !blockedReason.trim())}
          onClick={() => void save()}
          className="sb-btn-secondary py-1.5 text-xs disabled:opacity-40 max-md:min-h-11 max-md:w-full"
        >
          Save
        </button>
        {error ? <p className="mt-1 text-[10px] text-red-300 max-md:text-xs md:max-w-40" role="alert">{error}</p> : null}
      </td>
    </tr>
  );
}
