import type { BAND_ASSET_KINDS } from "@storyboard/shared";

export const assetKindLabels = {
  stage_plot: "Stage plot", input_list: "Input list", logo: "Logo", rider: "Rider", photo: "Photo", other: "Other"
};

export type AssetKind = (typeof BAND_ASSET_KINDS)[number];
export type BandFile = {
  id: string; kind: AssetKind; title: string; mimeType: string; byteSize: number; createdAt: string;
};

export function assetDownloadUrl(artistId: string, id: string, inline = false) {
  const query = new URLSearchParams({ artistId, ...(inline ? { inline: "1" } : {}) });
  return `/assets/${encodeURIComponent(id)}/download?${query}`;
}
