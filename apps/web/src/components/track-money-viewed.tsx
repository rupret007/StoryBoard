"use client";

import { useEffect } from "react";
import { track } from "@/lib/observability/analytics";

export function TrackMoneyViewed({ bandId }: { bandId: string }) {
  useEffect(() => {
    track("money_page_viewed", { band_id: bandId });
  }, [bandId]);
  return null;
}
