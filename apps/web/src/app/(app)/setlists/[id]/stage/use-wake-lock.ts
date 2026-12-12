"use client";

import { useEffect, useRef, useState } from "react";

export type WakeLockStatus = "active" | "idle" | "unsupported";

export type WakeLockSentinelLike = {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: "release", listener: () => void, options?: { once?: boolean }) => void;
};

export type WakeLockRequest = (type: "screen") => Promise<WakeLockSentinelLike>;

export type WakeLockHandle = {
  status: WakeLockStatus;
  label: string;
  request: () => void;
};

export function wakeLockLabel(status: WakeLockStatus) {
  if (status === "active") return "Wake Lock Active";
  if (status === "unsupported") return "Unsupported";
  return "Tap to keep awake";
}

export function readWakeLockRequest(source: { wakeLock?: { request?: WakeLockRequest } } | null | undefined): WakeLockRequest | null {
  const request = source?.wakeLock?.request;
  if (typeof request !== "function") return null;
  return (type) => request(type);
}

/**
 * Holds a screen wake lock while stage mode is open.
 * The browser drops the lock when the tab is hidden; becoming visible requests it again.
 * iOS Safari can restore Stage Mode from the back-forward cache after a lyric doc
 * without a visibility change, so pageshow requests the lock again.
 * A failed or released lock stays idle until the player taps to retry. Nothing is sent.
 */
export function useWakeLock(enabled = true): WakeLockHandle {
  const [status, setStatus] = useState<WakeLockStatus>("idle");
  const requestRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled) {
      setStatus("idle");
      requestRef.current = null;
      return;
    }
    const requestLock = readWakeLockRequest(typeof navigator === "undefined" ? null : navigator);
    if (!requestLock) {
      setStatus("unsupported");
      requestRef.current = null;
      return;
    }
    const requestScreen: WakeLockRequest = requestLock;

    let active = true;
    let pending = false;
    let lock: WakeLockSentinelLike | null = null;

    async function acquire() {
      if (!active || pending || (lock && !lock.released) || document.visibilityState !== "visible") return;
      pending = true;
      try {
        const sentinel = await requestScreen("screen");
        if (!active || document.visibilityState !== "visible") {
          await sentinel.release().catch(() => undefined);
          if (active) setStatus("idle");
          return;
        }
        lock = sentinel;
        setStatus(sentinel.released ? "idle" : "active");
        sentinel.addEventListener("release", () => {
          if (!active || lock !== sentinel) return;
          lock = null;
          setStatus("idle");
        }, { once: true });
      } catch {
        if (active) setStatus("idle");
      } finally {
        pending = false;
      }
    }

    function onVisibility() {
      if (!active) return;
      if (document.visibilityState !== "visible") {
        lock = null;
        setStatus("idle");
        return;
      }
      void acquire();
    }

    function onPageShow(event: Event) {
      if (!active) return;
      const persisted = Boolean((event as { persisted?: boolean }).persisted);
      const visible = document.visibilityState === "visible";
      const released = !lock || lock.released;
      if (!persisted && !(visible && released)) return;
      if (persisted && lock && !lock.released) void lock.release().catch(() => undefined);
      if (persisted) lock = null;
      void acquire();
    }

    requestRef.current = () => { void acquire(); };
    void acquire();
    document.addEventListener("visibilitychange", onVisibility);
    if (typeof window !== "undefined") window.addEventListener("pageshow", onPageShow);
    return () => {
      active = false;
      requestRef.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
      if (typeof window !== "undefined") window.removeEventListener("pageshow", onPageShow);
      if (lock && !lock.released) void lock.release().catch(() => undefined);
    };
  }, [enabled]);

  return {
    status,
    label: wakeLockLabel(status),
    request() { requestRef.current?.(); }
  };
}
