import { BAND_ASSET_MAX_BYTES, sniffBandAsset } from "@storyboard/shared";

export const assetFileError = "Files must be PDF, PNG, JPEG, or WebP and under 10 MB.";

export async function validateAssetFile(file: File) {
  const extension = file.name.toLowerCase().match(/\.([a-z]+)$/)?.[1];
  const expected = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
  if (!extension || !Object.hasOwn(expected, extension) || file.size === 0 || file.size > BAND_ASSET_MAX_BYTES) return assetFileError;
  const sniffed = sniffBandAsset(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  if (!sniffed || sniffed !== expected[extension as keyof typeof expected]) return assetFileError;
  if (file.type && file.type !== "application/octet-stream" && file.type !== sniffed) return assetFileError;
  return null;
}
