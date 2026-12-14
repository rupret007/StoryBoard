"use client";

import { useEffect } from "react";
import { identifyUser } from "@/lib/observability/analytics";

/** Ties analytics to the internal user id, and marks demo and dev-login activity. */
export function AnalyticsIdentity({ userId, isDemo }: { userId: string; isDemo: boolean }) {
  useEffect(() => {
    identifyUser(userId, isDemo);
  }, [userId, isDemo]);
  return null;
}
