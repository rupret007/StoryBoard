import { operatorActionErrorMessage } from "@storyboard/shared";
import { showUndoToast } from "@/components/mobile/UndoToastProvider";
import { scopedApiFetch } from "@/lib/api";
import type { ManagerToday } from "./today-card";

export type TodayMarkChoice = "done" | "snooze1" | "snooze3" | "never";

export const TODAY_MARKS: Record<TodayMarkChoice, { action: "done" | "snooze" | "never"; days?: number; message: string }> = {
  done: { action: "done", message: "Marked done. It comes back if something new shows up." },
  snooze1: { action: "snooze", days: 1, message: "Snoozed for a day." },
  snooze3: { action: "snooze", days: 3, message: "Snoozed for 3 days." },
  never: { action: "never", message: "Won't suggest this again. Undo it under Hidden by you." }
};

export const TODAY_MARK_UNDO_HINT = "Undo within 5 seconds to keep it on Today.";

/** How long a mark cut off by a reload or full page load can still come back in this tab. */
export const TODAY_MARK_RESTORE_MS = 60 * 60_000;

const STORAGE_KEY = "storyboard:today-marks:v1";

export type TodayMark = {
  /** Who made the mark. Marks without one stay in memory and never outlive the page. */
  operatorId: string | null;
  artistId: string;
  key: string;
  /** The item title when it was marked. A changed title means the item changed, so the mark does not carry over. */
  title: string;
  choice: TodayMarkChoice;
  markedAt: number;
};

type PendingTodayMark = TodayMark & { saving: boolean };

export type TodayNotice = { markId: string; tone: "status" | "error"; text: string };

export type TodayMarksState = {
  /** Marks inside their Undo window or being saved, by `artistId:key`. Those items stay off Today. */
  pending: Readonly<Record<string, PendingTodayMark>>;
  /** Newest Today list returned by a saved change, by band. */
  lists: Readonly<Record<string, ManagerToday>>;
  notice: TodayNotice | null;
};

const empty: TodayMarksState = { pending: {}, lists: {}, notice: null };
let state = empty;
/** Marks a previous page left in this tab that have not been matched to a loaded Today list yet. */
let unclaimed: TodayMark[] | null = null;
const listeners = new Set<() => void>();

export const todayMarkId = (artistId: string, key: string) => `${artistId}:${key}`;

/** Newest list wins, so a late page refresh never brings back an item you just hid. */
export function newestTodayList(a: ManagerToday | null, b: ManagerToday | null) {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b.generatedAt) > Date.parse(a.generatedAt) ? b : a;
}

export function subscribeTodayMarks(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const todayMarksSnapshot = () => state;
export const todayMarksServerSnapshot = () => empty;

function without<T>(record: Readonly<Record<string, T>>, id: string): Record<string, T> {
  const next = { ...record };
  delete next[id];
  return next;
}

function sessionStore(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function isStoredMark(value: unknown): value is TodayMark {
  if (!value || typeof value !== "object") return false;
  const mark = value as Record<string, unknown>;
  return typeof mark.operatorId === "string" && typeof mark.artistId === "string" && typeof mark.key === "string" &&
    typeof mark.title === "string" && typeof mark.markedAt === "number" && Number.isFinite(mark.markedAt) &&
    typeof mark.choice === "string" && Object.hasOwn(TODAY_MARKS, mark.choice);
}

function readStored(now: number): TodayMark[] {
  try {
    const parsed: unknown = JSON.parse(sessionStore()?.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStoredMark).filter((mark) => now >= mark.markedAt && now - mark.markedAt < TODAY_MARK_RESTORE_MS);
  } catch {
    return [];
  }
}

function claimStored(now = Date.now()) {
  if (unclaimed === null) unclaimed = readStored(now);
  return unclaimed;
}

function persist() {
  const store = sessionStore();
  if (!store) return;
  const waiting: TodayMark[] = Object.values(state.pending)
    .filter((mark) => !mark.saving && mark.operatorId)
    .map((mark) => ({
      operatorId: mark.operatorId, artistId: mark.artistId, key: mark.key,
      title: mark.title, choice: mark.choice, markedAt: mark.markedAt
    }));
  const live = new Set(waiting.map((mark) => todayMarkId(mark.artistId, mark.key)));
  const kept = claimStored().filter((mark) => !live.has(todayMarkId(mark.artistId, mark.key)));
  try {
    if (waiting.length || kept.length) store.setItem(STORAGE_KEY, JSON.stringify([...waiting, ...kept]));
    else store.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be full or blocked. The mark still waits in this page.
  }
}

function update(next: TodayMarksState) {
  state = next;
  persist();
  Array.from(listeners).forEach((listener) => listener());
}

/**
 * Drop Today marks from this tab. Titles and operator ids live in sessionStorage
 * so a reload can restore an Undo window; sign-out must not leave them behind.
 * Call this only after logout succeeds, so a failed sign-out keeps the marks.
 */
export function clearStoredTodayMarks() {
  unclaimed = [];
  update(empty);
}

function release(id: string) {
  if (!state.pending[id]) return;
  update({ ...state, pending: without(state.pending, id), notice: state.notice?.markId === id ? null : state.notice });
}

async function save(id: string) {
  const mark = state.pending[id];
  if (!mark || mark.saving) return;
  update({ ...state, pending: { ...state.pending, [id]: { ...mark, saving: true } } });
  const picked = TODAY_MARKS[mark.choice];
  try {
    const list = await scopedApiFetch(mark.artistId)<ManagerToday>("/manager/today/feedback", {
      method: "POST",
      json: { key: mark.key, action: picked.action, ...(picked.days ? { days: picked.days } : {}) }
    });
    const lists = list?.artistId === mark.artistId
      ? { ...state.lists, [mark.artistId]: newestTodayList(state.lists[mark.artistId] ?? null, list)! }
      : state.lists;
    update({ ...state, pending: without(state.pending, id), lists });
  } catch (cause) {
    update({
      ...state,
      pending: without(state.pending, id),
      notice: {
        markId: id,
        tone: "error",
        text: operatorActionErrorMessage(cause, "Could not check whether your change was saved. Refresh Today before trying again.", [
          ["That item is no longer on Today. Refresh Today.", "That item is no longer on Today. Refresh the page to see the latest list."],
          ["Failed sends and replies always show on Today. Snooze it instead.", "Choose Snooze to hide a reply or failed send for a few days."]
        ])
      }
    });
  }
}

function hold(mark: TodayMark) {
  const id = todayMarkId(mark.artistId, mark.key);
  const picked = TODAY_MARKS[mark.choice];
  update({
    ...state,
    pending: { ...state.pending, [id]: { ...mark, saving: false } },
    notice: { markId: id, tone: "status", text: picked.message }
  });
  showUndoToast({
    message: picked.message,
    description: TODAY_MARK_UNDO_HINT,
    onUndo: () => release(id),
    onCommit: () => void save(id)
  });
}

/**
 * Hide an item now and save the mark after its Undo window. The mark lives
 * outside the card, so leaving Today or opening Stage Mode neither drops nor
 * rushes it, and a card mounted later still keeps the item hidden.
 */
export function markTodayItem(mark: Omit<TodayMark, "markedAt">, now = Date.now()) {
  if (!Object.hasOwn(TODAY_MARKS, mark.choice)) return;
  if (state.pending[todayMarkId(mark.artistId, mark.key)]) return;
  claimStored(now);
  hold({ ...mark, markedAt: now });
}

/** Keep the newest list from a saved Today change for any card that mounts later. */
export function rememberTodayList(artistId: string, list: ManagerToday) {
  if (list?.artistId !== artistId) return;
  update({ ...state, lists: { ...state.lists, [artistId]: newestTodayList(state.lists[artistId] ?? null, list)! } });
}

export function clearTodayNotice() {
  if (state.notice) update({ ...state, notice: null });
}

/** When Today closes, drop the notice of a finished mark so coming back later shows no old news. */
export function clearSettledTodayNotice() {
  if (state.notice && !state.pending[state.notice.markId]) update({ ...state, notice: null });
}

/**
 * Bring back marks whose Undo window a reload or full page load cut off. A mark
 * returns, with a fresh Undo window, only for the same person, within an hour,
 * while the same item with the same title is still on Today. Marks for a band
 * that has not loaded wait. Anything else is dropped without being saved.
 */
export function adoptStoredTodayMarks(input: {
  operatorId: string | null;
  /** Title of each markable item on screen, by `artistId:key`. */
  listed: ReadonlyMap<string, string>;
  loadedBands: ReadonlySet<string>;
}, now = Date.now()) {
  if (!input.operatorId) return;
  const stored = claimStored(now);
  if (!stored.length) return;
  const waiting: TodayMark[] = [];
  const adopt: TodayMark[] = [];
  for (const mark of stored) {
    const id = todayMarkId(mark.artistId, mark.key);
    if (state.pending[id] || mark.operatorId !== input.operatorId) continue;
    if (!input.loadedBands.has(mark.artistId)) waiting.push(mark);
    else if (input.listed.get(id) === mark.title) adopt.push(mark);
  }
  unclaimed = waiting;
  if (!adopt.length) {
    persist();
    return;
  }
  for (const mark of adopt) hold(mark);
}
