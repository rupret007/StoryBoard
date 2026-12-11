"use client";

import { wakeLockLabel, type WakeLockStatus } from "./use-wake-lock";
import { stageTapStyle } from "./show-packet";

export function WakeLockPill({ status, onRequest }: { status: WakeLockStatus; onRequest: () => void }) {
  if (status === "idle") {
    return (
      <button
        type="button"
        className="inline-flex min-h-11 min-w-11 max-w-full items-center justify-center rounded-full border border-[#22d3ee] px-3 text-left text-sm font-semibold"
        style={stageTapStyle}
        data-testid="wake-lock-status"
        onClick={onRequest}
      >
        {wakeLockLabel("idle")}
      </button>
    );
  }

  return (
    <p
      className="inline-flex min-h-11 min-w-11 max-w-full flex-wrap items-center gap-2 rounded-full border border-[#22d3ee] px-3 text-sm font-semibold [overflow-wrap:anywhere]"
      style={stageTapStyle}
      data-testid="wake-lock-status"
    >
      {status === "active" ? (
        <>
          <span>Screen awake</span>
          <span>{wakeLockLabel("active")}</span>
        </>
      ) : (
        <>
          <span>{wakeLockLabel("unsupported")}</span>
          <span className="font-normal">Keep your screen on in phone settings.</span>
        </>
      )}
    </p>
  );
}
