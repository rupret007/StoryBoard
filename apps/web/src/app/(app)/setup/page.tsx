import { SetupChecklist } from "@/components/first-run-checklist";
import { getSetupStatus } from "@/lib/setup-status";
import { APP_NAV_LABELS } from "@storyboard/shared";
import { PageHeader, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { SetupCsvImport } from "./setup-csv-import";

export default async function SetupPage() {
  const status = await getSetupStatus().catch(() => null);
  const canImport = status?.role === "owner" || status?.role === "member";

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        title="Get started"
        description="Set up your band and save your first pitch draft."
        actions={<Link href="/help/glossary" className="sb-btn-secondary min-h-11">{APP_NAV_LABELS["/help/glossary"]}</Link>}
      />
      {status ? <SetupChecklist status={status} /> : (
        <SurfaceCard>
          <p role="alert" className="text-sm text-[var(--text-secondary)]">
            Setup progress could not be loaded. Refresh this page to try again.
          </p>
        </SurfaceCard>
      )}
      {canImport && status ? <SetupCsvImport artistId={status.artistId} /> : null}
      <p className="text-sm text-[var(--text-secondary)]">
        You can explore fictional venues in the separate{" "}
        <a className="underline inline-flex min-h-11 items-center" href="https://github.com/rupret007/StoryBoard/blob/main/docs/demo-workspace.md">demo workspace</a>.
      </p>
    </div>
  );
}
