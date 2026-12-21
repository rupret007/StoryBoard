import { PageHeader } from "@storyboard/ui";
import { serverBandAccess } from "@/lib/api-server";
import { RoutinePreview } from "./routine-preview";

export default async function RoutinesPage() {
  let artistId: string | null = null;
  let canManage = false;
  let loadError = false;
  try {
    const access = await serverBandAccess();
    artistId = access.artistId;
    canManage = access.canManage;
  } catch {
    loadError = true;
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Routines"
        description="Test a routine. Nothing is scheduled or sent."
      />
      {loadError || !artistId ? (
        <p role="alert" className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4 text-sm text-[var(--text-primary)]">
          Could not load routines. A missing list is not an empty band.
        </p>
      ) : (
        <RoutinePreview key={artistId} artistId={artistId} canManage={canManage} />
      )}
    </div>
  );
}
