"use client";

import { Command } from "cmdk";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { apiFetch, scopedApiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";
import {
  OPEN_ASK_MANAGER_EVENT,
  OPEN_APPROVAL_PREVIEW_EVENT,
  OPEN_COMMAND_PALETTE_EVENT,
  buildPaletteItems,
  findPaletteItem,
  isPaletteShortcut,
  isStageRoute,
  scorePaletteEntry,
  type JumpShow,
  type JumpVenue,
  type PaletteGroup
} from "./command-palette-items";

const groups: PaletteGroup[] = ["Pages", "Bands", "Venues", "Shows"];

function readVenues(value: unknown): JumpVenue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): JumpVenue[] => {
    if (!row || typeof row !== "object") return [];
    const record = row as { id?: unknown; name?: unknown; city?: unknown };
    if (typeof record.id !== "string" || typeof record.name !== "string") return [];
    const city = typeof record.city === "string" ? record.city : null;
    return [{ id: record.id, name: record.name, ...(city ? { city } : {}) }];
  });
}

function readShows(value: unknown): JumpShow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): JumpShow[] => {
    if (!row || typeof row !== "object") return [];
    const record = row as { id?: unknown; title?: unknown; type?: unknown; venue?: { name?: unknown } | null };
    if (typeof record.id !== "string" || typeof record.title !== "string" || typeof record.type !== "string") return [];
    const venueName = typeof record.venue?.name === "string" ? record.venue.name : null;
    return [{
      id: record.id,
      title: record.title,
      type: record.type,
      ...(venueName ? { venueName } : {})
    }];
  });
}

export function CommandPalette({
  artistId,
  bands,
  currentArtistId,
  showTeamLink,
  canAsk
}: {
  artistId: string | null;
  bands: readonly { artistId: string; artistName: string }[];
  currentArtistId: string | null;
  showTeamLink: boolean;
  canAsk: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [venues, setVenues] = useState<JumpVenue[]>([]);
  const [shows, setShows] = useState<JumpShow[]>([]);
  const [loading, setLoading] = useState(false);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const stageBlocksPalette = () => isStageRoute(window.location.pathname) || document.querySelector("[data-stage-view]") != null;
    const onKey = (event: KeyboardEvent) => {
      if (!isPaletteShortcut(event)) return;
      if (stageBlocksPalette()) return;
      event.preventDefault();
      setOpen((current) => !current);
    };
    const onOpen = () => {
      if (stageBlocksPalette()) return;
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    if (isStageRoute(pathname) || document.querySelector("[data-stage-view]")) setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActionError(null);
      return;
    }
    if (!artistId) {
      setVenues([]);
      setShows([]);
      setRecordError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const fetchForBand = scopedApiFetch(artistId);
    setLoading(true);
    setRecordError(null);
    void Promise.all([
      fetchForBand<unknown>("/venues", { signal: controller.signal }),
      fetchForBand<unknown>("/events", { signal: controller.signal })
    ]).then(([venueRows, eventRows]) => {
      if (controller.signal.aborted) return;
      setVenues(readVenues(venueRows));
      setShows(readShows(eventRows));
      setLoading(false);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setVenues([]);
      setShows([]);
      setRecordError("Live venues and shows could not be loaded. Pages and bands are still available.");
      setLoading(false);
    });
    return () => controller.abort();
  }, [open, artistId]);

  const items = buildPaletteItems({ showTeamLink, bands, currentArtistId, venues, shows });

  async function choose(value: string) {
    const item = findPaletteItem(items, value);
    if (!item) return;
    setActionError(null);
    if (item.action === "preview") {
      setOpen(false);
      window.dispatchEvent(new Event(OPEN_APPROVAL_PREVIEW_EVENT));
      return;
    }
    try {
      if (item.action === "switch-band" && item.artistId) {
        await apiFetch("/auth/session/artist", { method: "POST", json: { artistId: item.artistId } });
        captureBandEvent("band_switched", { surface: "workspace", action: "switch" });
        router.refresh();
      }
      setOpen(false);
      router.push(item.href);
    } catch {
      setActionError("That jump could not be completed. Nothing was sent.");
    }
  }

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="Jump to"
      vimBindings={false}
      filter={scorePaletteEntry}
      overlayClassName="fixed inset-0 z-50 bg-black/65"
      contentClassName="fixed left-1/2 top-[10%] z-50 w-[min(32rem,calc(100vw-1.5rem))] max-h-[min(70dvh,32rem)] -translate-x-1/2 overflow-hidden rounded-[var(--radius-xl)] border border-[var(--border-strong)] bg-[var(--surface-1)] text-[var(--text-primary)] shadow-[var(--shadow-md)]"
    >
      <Command.Input
        autoFocus
        aria-label="Jump to"
        value={query}
        onValueChange={setQuery}
        maxLength={4000}
        placeholder={canAsk ? "Find a page, show or band, or ask Duder" : "Find a page, venue, show or band"}
        className="h-11 w-full min-w-0 border-b border-[var(--border)] bg-transparent px-4 text-sm text-[var(--text-primary)]"
      />
      {recordError ? <p role="status" className="px-4 pt-3 text-xs text-[var(--text-secondary)]">{recordError}</p> : null}
      {actionError ? <p role="alert" className="px-4 pt-3 text-xs text-rose-200">{actionError}</p> : null}
      <Command.List className="max-h-[min(50dvh,24rem)] overflow-x-hidden overflow-y-auto p-2" label="Jump results" data-testid="command-palette">
        {loading ? <Command.Loading label="Loading venues and shows">Loading venues and shows…</Command.Loading> : null}
        {!canAsk && <Command.Empty className="px-3 py-6 text-sm text-[var(--text-secondary)]">No matches.</Command.Empty>}
        {groups.map((group) => {
          const rows = items.filter((item) => item.group === group);
          if (rows.length === 0) return null;
          return (
            <Command.Group key={group} heading={group} className="text-[var(--text-primary)]">
              {rows.map((item) => (
                <Command.Item
                  key={item.id}
                  value={item.id}
                  keywords={[item.label, item.group, item.hint ?? "", ...item.keywords]}
                  onSelect={(selected) => void choose(selected)}
                  className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm text-[var(--text-primary)] aria-selected:bg-[var(--accent-muted)] aria-selected:text-[var(--accent)]"
                >
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.hint ? <span className="max-w-[40%] shrink-0 truncate text-xs text-[var(--text-muted)]">{item.hint}</span> : null}
                </Command.Item>
              ))}
            </Command.Group>
          );
        })}
        {canAsk && (
          <Command.Item
            value="ask-duder"
            data-testid="ask-duder-fallback"
            onSelect={() => {
              setOpen(false);
              window.dispatchEvent(new CustomEvent(OPEN_ASK_MANAGER_EVENT, { detail: query }));
            }}
            className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm font-semibold text-[var(--accent)] aria-selected:bg-[var(--accent-muted)]"
          >
            <span className="shrink-0">Ask Duder</span>
            <span className="truncate font-normal text-[var(--text-secondary)]">{query.trim()}</span>
          </Command.Item>
        )}
      </Command.List>
    </Command.Dialog>
  );
}
