import Link from "next/link";
import { PageHeader } from "@storyboard/ui";
import type { ShowInvoiceDraft } from "@storyboard/shared";
import { ApiHttpError, serverApiFetch } from "@/lib/api-server";
import { InvoiceView } from "./invoice-view";

export default async function InvoiceDraftPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ kind?: string }>;
}) {
  const { id } = await params;
  const kind = (await searchParams).kind === "deposit_request" ? "deposit_request" : "invoice";
  const me = await serverApiFetch<{ currentArtistId: string | null; memberships: { artistId: string }[] }>("/auth/me", { cache: "no-store" });
  const artistId = me.currentArtistId && me.memberships.some((membership) => membership.artistId === me.currentArtistId)
    ? me.currentArtistId
    : me.memberships[0]?.artistId ?? null;
  if (!artistId) throw new Error("Show band access could not be verified");
  const result = await serverApiFetch<ShowInvoiceDraft>(`/show-money/${encodeURIComponent(id)}/invoice-draft?kind=${kind}`, { cache: "no-store", artistId })
    .then((draft) => ({ draft, error: null }))
    .catch((failure: unknown) => ({
      draft: null,
      error: failure instanceof ApiHttpError && failure.status === 400 ? failure.message : "This draft could not be loaded. Reload to try again."
    }));
  const show = `/operations/events/${encodeURIComponent(id)}`;
  return (
    <div className="space-y-4">
      <div className="no-print space-y-2">
        <PageHeader title={kind === "invoice" ? "Invoice draft" : "Deposit request draft"} description="Review, copy or print this draft. Nothing is sent. BandDuder records money and does not move money." />
        <div className="flex flex-wrap gap-x-4">
          <Link className="inline-flex min-h-11 items-center text-sm underline" href={`${show}#money`}>Back to show money</Link>
          <Link className="inline-flex min-h-11 items-center text-sm underline" href={kind === "invoice" ? `${show}/invoice?kind=deposit_request` : `${show}/invoice`}>
            {kind === "invoice" ? "Switch to deposit request" : "Switch to invoice"}
          </Link>
        </div>
      </div>
      {result.draft ? <InvoiceView draft={result.draft} /> : <p role="alert" className="text-sm text-[var(--text-secondary)]">{result.error}</p>}
    </div>
  );
}
