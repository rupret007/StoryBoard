import { PressKitReview } from "@/components/first-run-checklist";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { buildMusicGroup, type Epk } from "@storyboard/shared";
import { JsonLdExport } from "@/components/json-ld-export";
import { PageHeader } from "@storyboard/ui";
import Link from "next/link";
import { EpkActions } from "./epk-actions";
import "./epk-print.css";

export default async function PressKitPage({ searchParams }: {
  searchParams?: Promise<{ from?: string | string[] }>;
} = {}) {
  const firstRun = (await searchParams)?.from === "first-run";
  const access = await serverBandAccess().catch(() => null);
  const epk = access
    ? await serverApiFetch<Epk>("/epk", { cache: "no-store", artistId: access.artistId }).catch(() => null)
    : null;

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        eyebrow="Private preview"
        title="Press kit"
        actions={<Link href="/band" className="sb-btn-secondary">Band profile</Link>}
      />
      {epk ? <PressKit key={access?.artistId} epk={epk} reviewScope={firstRun && access?.isOwner ? { artistId: access.artistId, operatorId: access.operatorId } : undefined} /> : (
        <p role="alert" className="text-sm text-[var(--text-secondary)]">
          Your press kit could not be loaded. Reload this page to try again.
        </p>
      )}
    </div>
  );
}

function PressKit({ epk, reviewScope }: { epk: Epk; reviewScope: { operatorId: string; artistId: string } | undefined }) {
  const { bandName, bookingPitch, genres, homeMarket, capacityRange, members, links, completeness } = epk;
  const media = [
    { label: "Press kit", url: links.pressKitUrl },
    { label: "Live video", url: links.liveVideoUrl }
  ].filter(({ url }) => url !== null);
  const details = [
    { label: "Home market", value: homeMarket },
    { label: "Genres", value: genres.join(", ") },
    { label: "Target venue capacity", value: capacityRange && `${capacityRange.min}–${capacityRange.max}` }
  ].filter(({ value }) => value);
  const hasDetails = Boolean(bookingPitch || details.length || members.length || media.length);

  return (
    <>
      {hasDetails ? <EpkActions epk={epk} /> : (
        <p className="text-sm">Start by writing a short introduction on your <Link href="/band#booking-intro" className="underline">band profile</Link>.</p>
      )}
      <article className="epk-sheet space-y-6 rounded-2xl border border-[var(--border)] bg-[var(--surface-1)] p-6 [overflow-wrap:anywhere] sm:p-9" aria-labelledby="epk-band">
        <div className="space-y-3">
          <h2 id="epk-band" className="text-3xl font-semibold tracking-tight sm:text-5xl">{bandName}</h2>
          {bookingPitch ? <p className="whitespace-pre-line text-lg leading-relaxed">{bookingPitch}</p> : null}
        </div>
        {details.length ? (
          <dl className="grid gap-4 border-t border-[var(--border)] pt-5 sm:grid-cols-3">
            {details.map(({ label, value }) => (
              <div key={label}>
                <dt className="text-sm font-semibold text-[var(--text-secondary)]">{label}</dt>
                <dd className="mt-1">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {members.length ? (
          <section className="space-y-2">
            <h3 className="font-semibold">Lineup</h3>
            <ul className="space-y-1">
              {members.map(({ name, roles }, index) => (
                <li key={`${name}-${index}`}>
                  {name}{roles.length ? ` — ${roles.join(", ")}` : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {media.length ? (
          <section className="space-y-2">
            <h3 className="font-semibold">Media links</h3>
            <ul className="space-y-2">
              {media.map(({ label, url }) => (
                <li key={label}>
                  <span className="mr-2 font-medium">{label}</span>
                  <a href={url ?? undefined} aria-label={`${label}: ${url}`} className="text-[var(--accent)] underline underline-offset-4">{url}</a>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </article>
      <JsonLdExport data={buildMusicGroup({ name: bandName, genres })} />
      {reviewScope && bookingPitch ? <PressKitReview scope={reviewScope} /> : null}
      {completeness.length ? (
        <section className="space-y-2" aria-labelledby="epk-completeness">
          <h2 id="epk-completeness" className="text-lg font-semibold">
            {hasDetails ? "Complete your press kit" : "Add details to build your press kit"}
          </h2>
          <ul className="space-y-2 text-sm">
            {completeness.map(({ section, hint, href }) => (
              <li key={section}><Link href={href} className="text-[var(--accent)] underline underline-offset-4 inline-flex min-h-11 items-center">{hint}</Link></li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
