export function viewerLineupStep(code: string | undefined, canManage: boolean) {
  if (canManage) return null;
  if (code === "lineup_all_inactive") return "Ask an owner or member to reactivate the people who play in this band.";
  if (code === "no_active_lineup") return "Ask an owner or member to add the people who play in this band.";
  return null;
}
