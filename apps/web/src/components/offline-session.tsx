"use client";

import { useLayoutEffect } from "react";
import { setOfflineScope } from "@/lib/offline-show";

export function OfflineSession({ scope }: { scope: string | null }) {
  useLayoutEffect(() => setOfflineScope(scope), [scope]);
  return null;
}
