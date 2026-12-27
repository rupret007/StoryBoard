export type OperationsAccessState = "manage" | "read_only" | "unavailable";

export function lineupStepForAccess(code: string | undefined, accessState: OperationsAccessState) {
  if (code !== "lineup_all_inactive" && code !== "no_active_lineup") return null;
  if (accessState === "manage") return null;
  if (accessState === "unavailable") return "Refresh to check your access to this band.";
  return code === "lineup_all_inactive"
    ? "Ask an Admin or Manager to reactivate the people who play in this band."
    : "Ask an Admin or Manager to add the people who play in this band.";
}
