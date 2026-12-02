export const BAND_ASSET_MAX_BYTES = 10 * 1024 * 1024;
export const BAND_ASSET_KINDS = ["stage_plot", "input_list", "logo", "rider", "photo", "other"] as const;
export const BAND_ASSET_MIME_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;

export function sniffBandAsset(bytes: Uint8Array) {
  const matches = (signature: number[], offset = 0) => signature.every((byte, i) => bytes[offset + i] === byte);
  if (matches([0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (matches([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (matches([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (matches([0x52, 0x49, 0x46, 0x46]) && matches([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return undefined;
}
