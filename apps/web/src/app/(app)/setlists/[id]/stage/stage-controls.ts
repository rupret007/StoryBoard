export const STAGE_TEXT_SCALE_KEY = "storyboard.stage.textScale";
export const STAGE_TEXT_SIZES = [20, 24, 30] as const;

export function clampStagePosition(position: number, count: number) {
  return Math.min(Math.max(position, 1), Math.max(count, 1));
}

export function positionFromHash(hash: string, count: number) {
  return clampStagePosition(/^#\d+$/.test(hash) ? Number(hash.slice(1)) : 1, count);
}

export function textScaleFromStorage(value: string | null) {
  return value === "0" ? 0 : value === "2" ? 2 : 1;
}

export function stepStageTextScale(scale: number, step: number) {
  return Math.min(Math.max(scale + step, 0), STAGE_TEXT_SIZES.length - 1);
}
