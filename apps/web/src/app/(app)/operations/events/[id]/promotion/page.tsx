import { ApiHttpError, serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { opsWorkspaceHref, type ShowPromotionWorkspace } from "@storyboard/shared";
import Link from "next/link";
import { PromotionKit } from "./promotion-kit";

export default async function ShowPromotionPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ step?: string }>;
}) {
  const { id } = await params;
  const { step } = await searchParams;
  const access = await serverBandAccess();
  const eventPath = `/operations/events/${encodeURIComponent(id)}`;
  const endpoint = `/events/${encodeURIComponent(id)}/promotion`;
  const result = await serverApiFetch<ShowPromotionWorkspace>(endpoint, { artistId: access.artistId, cache: "no-store" })
    .then((workspace) => ({ workspace, error: null }))
    .catch((cause: unknown) => ({
      workspace: null,
      error: cause instanceof ApiHttpError && cause.status === 404
        ? "Choose a confirmed show in this band to build a promotion plan."
        : cause instanceof ApiHttpError && cause.status === 422
        ? cause.message
        : "Promotion could not be loaded. Open the confirmed show in Band Operations and try again."
    }));
  return (
    <div data-promotion-preview className="mx-auto min-w-0 max-w-4xl space-y-4">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Promote this show</h1>
          <Link href={eventPath} className="inline-flex min-h-11 items-center text-sm underline">Back to show</Link>
        </div>
        {result.workspace && (
          <p className="wrap-anywhere text-sm text-[var(--text-secondary)]">
            {result.workspace.kit.title} · {result.workspace.kit.startLabel}
          </p>
        )}
      </header>
      {result.workspace ? (
        <PromotionKit key={`${access.artistId}:${id}:${result.workspace.revision}`}
          artistId={access.artistId} endpoint={endpoint} canManage={access.canManage} initial={result.workspace}
          activeStep={step} showHref={opsWorkspaceHref({ eventId: id, focus: "details" })} />
      ) : (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-amber-100">{result.error}</p>
          <Link href={opsWorkspaceHref({ eventId: id, focus: "details" })} className="inline-flex min-h-11 items-center underline">Check show details</Link>
        </div>
      )}
    </div>
  );
}
