const steps = [
  {
    number: "1",
    title: "Join the waitlist",
    body: "Tell us your email and, if you like, a little about your band."
  },
  {
    number: "2",
    title: "Get your invite",
    body: "We open BandDuder to waitlist bands in small groups."
  },
  {
    number: "3",
    title: "Set up your band",
    body: "Sign in with Google, add your band, and invite your bandmates."
  }
];

export function HowItWorks() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
      <span className="sb-kicker">How it works</span>
      <h2 className="mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
        Three steps to get started
      </h2>
      <div className="mt-10 grid gap-6 sm:grid-cols-3">
        {steps.map((s) => (
          <div key={s.number} className="flex gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--accent)] text-sm font-semibold text-[var(--accent)]">
              {s.number}
            </div>
            <div>
              <h3 className="font-semibold text-[var(--text-primary)]">{s.title}</h3>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">{s.body}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
