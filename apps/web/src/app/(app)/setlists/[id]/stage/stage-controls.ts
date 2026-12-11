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

const STAGE_FIELD = "input, textarea, select, [contenteditable]";
const STAGE_FIELD_KEYS = new Set([" ", "ArrowLeft", "ArrowRight", "PageDown", "PageUp"]);

type StageKeyTarget = { closest?: (selector: string) => unknown } | null | undefined;

/** Space and arrows stay with the field. Buttons still keep native Space. */
export function stageTransportStep(event: {
  key: string;
  defaultPrevented?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  target?: StageKeyTarget;
}): -1 | 0 | 1 {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0;
  const closest = event.target?.closest;
  const inField = typeof closest === "function" && closest.call(event.target, STAGE_FIELD);
  if (inField && STAGE_FIELD_KEYS.has(event.key)) return 0;
  if (event.key === " " && typeof closest === "function" && closest.call(event.target, "button, a")) return 0;
  if (event.key === "ArrowLeft") return -1;
  if (event.key === "ArrowRight" || event.key === " " || event.key === "PageDown") return 1;
  return 0;
}
