"use client";

import { createContext, useContext, type ReactNode } from "react";

// The header can outlive an individual page during navigation. This only
// describes what the operator sees. The API still authorizes every request.
const VisibleBand = createContext<string | null>(null);

export function VisibleBandProvider({ artistId, children }: { artistId: string | null; children: ReactNode }) {
  return <VisibleBand.Provider value={artistId}>{children}</VisibleBand.Provider>;
}

export function useVisibleBand() {
  return useContext(VisibleBand);
}
