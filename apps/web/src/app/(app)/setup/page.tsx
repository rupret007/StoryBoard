import { SetupChecklist, SetupChoices } from "@/components/first-run-checklist";
import { getSetupStatus } from "@/lib/setup-status";
import { APP_NAV_LABELS } from "@storyboard/shared";
import { PageHeader, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { SetupCsvImport } from "./setup-csv-import";

export default async function SetupPage({ searchParams }: {
  searchParams?: Promise<{ goal?: string | string[] }>;
} = {}) {
  const booking = (await searchParams)?.goal === "dates";
  const status = await getSetupStatus().catch(() => null);
  const canImport = status?.role === "owner" || status?.role === "member";

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        title="Get started"
        description={booking ? "The steps to your first pitch draft for venues." : "Pick one. You can do the others any time."}
        actions={<>
          {booking ? <Link href="/setup" className="sb-btn-secondary min-h-11">Choose something else</Link> : null}
          <Link href="/help/glossary" className="sb-btn-secondary min-h-11">{APP_NAV_LABELS["/help/glossary"]}</Link>
        </>}
      />
      {status ? booking ? <SetupChecklist status={status} /> : <SetupChoices status={status} /> : (
        <SurfaceCard>
          <p role="alert" className="text-sm text-[var(--text-secondary)]">
            Setup progress could not be loaded. Refresh this page to try again.
          </p>
        </SurfaceCard>
      )}
      {canImport ? (
        <SurfaceCard>
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">Already have a bio or a show list?</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Paste it and we find your band facts, people, venues and shows. You check them before anything is saved.
          </p>
          <Link href="/setup/paste" className="sb-btn-secondary mt-3 min-h-11">Paste your text</Link>
        </SurfaceCard>
      ) : null}
      {canImport && status ? <SetupCsvImport artistId={status.artistId} /> : null}
      <p className="text-sm text-[var(--text-secondary)]">
        You can explore fictional venues in the separate{" "}
        <a className="underline inline-flex min-h-11 items-center" href="https://github.com/rupret007/StoryBoard/blob/main/docs/demo-workspace.md">demo workspace</a>.
      </p>
    </div>
  );
}
