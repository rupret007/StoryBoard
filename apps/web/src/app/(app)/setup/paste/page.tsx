import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { SetupImportCurrent } from "@storyboard/shared";
import { PageHeader, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { PasteSetupClient } from "./paste-setup-client";

export default async function PasteSetupPage() {
  const access = await serverBandAccess().catch(() => null);
  const current = access?.canManage
    ? await serverApiFetch<SetupImportCurrent>("/setup-import", { cache: "no-store", artistId: access.artistId }).catch(() => null)
    : null;

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        title="Paste what you have"
        description="Paste a bio, a show list, or both. You check every fact before it is saved."
        actions={<Link href="/setup" className="sb-btn-secondary min-h-11">Back to Get started</Link>}
      />
      {access && current ? (
        <PasteSetupClient key={access.artistId} artistId={access.artistId} bandName={access.artistName} saved={current} />
      ) : (
        <SurfaceCard>
          {access?.accessState === "read_only"
            ? <p className="text-sm text-[var(--text-secondary)]">You have read-only access. Ask a band owner to change your role if you want to do this work.</p>
            : <p role="alert" className="text-sm text-[var(--text-secondary)]">Your band details could not be loaded. Refresh this page to try again.</p>}
        </SurfaceCard>
      )}
    </div>
  );
}
