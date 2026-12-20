"use client";

import { Badge } from "@storyboard/ui";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";
import { forgetShow, saveShow, showPath } from "@/lib/offline-show";
import {
  clearCachedStageSetlist, readCachedStageSetlist, stageLoadFailure, writeCachedStageSetlist
} from "@/lib/stage-setlist-cache";
import type { ShowDayModel } from "@/app/(app)/show-day/show-day-client";

export function OfflineStatus({ kind, saved }: { kind: "setlist" | "packet"; saved: boolean }) {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  if (!offline && !saved) return null;
  return (
    <span role="status" className="stage-noprint print:hidden">
      <Badge variant={offline ? "warning" : "success"}>
        {offline ? (saved ? `Offline — showing saved ${kind}` : "Offline — keep this page open") : "Saved for offline"}
      </Badge>
    </span>
  );
}

export function ForgetPacket() {
  useEffect(() => forgetShow(showPath()), []);
  return null;
}

export function PacketStatus({ model, artistId, scope }: { model: ShowDayModel; artistId: string; scope: string }) {
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const path = showPath();
    const stage = model.stageHref;
    async function prepare() {
      const packet = await saveShow(scope, path, { kind: "packet", model });
      if (!active || !packet) return;
      if (stage) {
        const id = decodeURIComponent(stage.split("/")[2]!);
        try {
          const setlist = await scopedApiFetch(artistId)(stage, { cache: "no-store", signal: controller.signal });
          if (!active || !writeCachedStageSetlist(artistId, id, setlist)) return;
          const copy = readCachedStageSetlist(artistId, id);
          if (!copy || !await saveShow(scope, stage, { kind: "stage", setlist: copy })) return;
        } catch (error) {
          if (stageLoadFailure(error) === "deny") {
            clearCachedStageSetlist(artistId, id);
            forgetShow(stage);
          }
          return;
        }
      }
      if (active) setSaved(true);
    }
    void prepare();
    return () => {
      active = false;
      controller.abort();
    };
  }, [model, artistId, scope]);
  return <OfflineStatus kind="packet" saved={saved} />;
}
