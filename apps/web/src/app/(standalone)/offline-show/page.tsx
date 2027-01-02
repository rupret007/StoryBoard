"use client";

import { useEffect, useState } from "react";
import { ReportProblem } from "@/components/report-problem";
import { appVersion } from "@/lib/app-version";
import { readOfflineShow } from "@/lib/offline-show";
import { StageClient } from "@/app/(app)/setlists/[id]/stage/stage-client";
import { ShowDayClient } from "@/app/(app)/show-day/show-day-client";

// This document contains no account or band data. Only a failed navigation
// to an exact show or setlist URL can resolve a saved snapshot.
export default function OfflineShow() {
  const [saved, setSaved] = useState<Awaited<ReturnType<typeof readOfflineShow>>>();
  useEffect(() => {
    void readOfflineShow().then(setSaved).catch(() => setSaved(null));
  }, []);
  const reportProblem = <div className="print:hidden"><ReportProblem version={appVersion} /></div>;
  if (!saved) return (
    <main className="space-y-4 p-5">
      <p role="status">{saved === undefined ? "Opening saved copy…" : "No current copy on this device. Connect and open this page to save it for offline use."}</p>
      {saved === null && <button className="sb-btn-secondary" onClick={() => location.reload()}>Retry</button>}
      {reportProblem}
    </main>
  );
  if (saved.kind === "stage") {
    const { artistId, setlistId } = saved.setlist;
    return <StageClient artistId={artistId} id={setlistId} saved={saved.setlist} scope={saved.scope} reportProblem={reportProblem} />;
  }
  return (
    <main id="main" className="mx-auto max-w-6xl px-4 py-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <p role="status" className="text-sm text-[var(--warning)]">Offline — showing saved packet · {new Date(saved.savedAt).toLocaleString()}</p>
        <button className="sb-btn-secondary" onClick={() => location.reload()}>Refresh</button>
      </div>
      <ShowDayClient model={saved.model} />
      {reportProblem}
    </main>
  );
}
