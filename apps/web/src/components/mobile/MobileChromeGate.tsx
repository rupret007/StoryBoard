"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { isStageRoute } from "./command-palette-items";

function stageViewPresent() {
  return typeof document !== "undefined" && document.querySelector("[data-stage-view]") != null;
}

/** Hides jump and approval chrome on Stage Mode so those dialogs cannot portal over the set. */
export function MobileChromeGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [stageView, setStageView] = useState(false);
  useEffect(() => {
    const sync = () => setStageView(document.querySelector("[data-stage-view]") != null);
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname]);
  if (isStageRoute(pathname) || stageView || stageViewPresent()) return null;
  return <div data-app-chrome className="contents">{children}</div>;
}
