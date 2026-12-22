const faqs = [
  {
    q: "Can BandDuder post and reply to emails and social comments for us automatically?",
    a: "Booking email and social comment replies are simulated. They do not reach venues or fans automatically. Eligible social posts can publish through a connected account when live publishing is enabled for both the service and your band. Approve first is the default. If the band owner enables Auto within rules, eligible posts can publish without another approval. Check each account in Social for the result."
  },
  {
    q: "Who is BandDuder for?",
    a: "Any working band that books its own shows. Cover bands, original bands, tributes, duos. If you email venues and track follow ups, BandDuder is built for you."
  },
  {
    q: "What will it cost?",
    a: "The waitlist beta is free. At launch, choose Free or pay for Pro once per band."
  },
  {
    q: "Is my band's data private?",
    a: "Each band has its own workspace. Check the selected band, who has access and which accounts are connected before sharing anything."
  }
];

export function FAQ() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
      <span className="sb-kicker">FAQ</span>
      <h2 className="mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
        Common questions
      </h2>
      <dl className="mt-8 space-y-6">
        {faqs.map((f) => (
          <div key={f.q} className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] px-6 py-5">
            <dt className="font-semibold text-[var(--text-primary)]">{f.q}</dt>
            <dd className="mt-2 text-sm text-[var(--text-secondary)]">{f.a}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
