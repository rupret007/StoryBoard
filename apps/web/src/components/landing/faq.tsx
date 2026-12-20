const faqs = [
  {
    q: "Does Duder send email for me?",
    a: "Duder prepares drafts. Nothing is sent or posted until a person approves it."
  },
  {
    q: "Who is BandDuder for?",
    a: "Any working band that books its own shows. Cover bands, original bands, tributes, duos. If you email venues and track follow-ups, BandDuder is built for you."
  },
  {
    q: "What will it cost?",
    a: "Pricing comes later. Early bands help shape it."
  },
  {
    q: "Is my band's data private?",
    a: "Yes. Each band is its own workspace. Band data is never shared with other bands or used outside your workspace."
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
