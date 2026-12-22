import { PLAN_TIERS } from "@/lib/plan-tiers";
import { Check } from "lucide-react";

export function PricingSection() {
  return (
    <section id="pricing" aria-labelledby="pricing-title" className="mx-auto max-w-6xl scroll-mt-16 bg-[var(--canvas)] px-4 py-12 sm:px-6">
      <h2 id="pricing-title" className="text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-3xl">
        Simple pricing at launch
      </h2>
      <div className="mt-8 grid gap-5 md:grid-cols-2">
        {(["FREE", "PRO"] as const).map((tier) => {
          const { name, monthlyPriceCents, tagline, highlights, limits } = PLAN_TIERS[tier];
          const pro = tier === "PRO";
          return (
            <article key={tier} className={`rounded-xl border bg-[var(--surface-1)] p-6 ${pro ? "border-[var(--accent)]" : "border-[var(--border)]"}`}>
              <h3 className="text-lg font-semibold text-[var(--accent)]">{name}</h3>
              <p className="mt-2 text-sm text-[var(--text-secondary)]">
                <strong className="text-4xl font-semibold tracking-tight text-[var(--text-primary)]">${monthlyPriceCents / 100}</strong>
                {" "}per month{pro && " per band"}
              </p>
              <p className="mt-3 text-[var(--text-primary)]">{tagline}</p>
              <ul className="mt-5 space-y-3 border-t border-[var(--border)] pt-5 text-sm leading-relaxed text-[var(--text-secondary)]">
                {[...highlights, `${limits.managerCalls.monthly} Duder AI calls and ${limits.captionCalls.monthly} caption calls per month`].map((item) => (
                  <li key={item} className="flex gap-3">
                    <Check aria-hidden className="mt-1 size-4 shrink-0 text-[var(--accent)]" />
                    {item}
                  </li>
                ))}
              </ul>
            </article>
          );
        })}
      </div>
      <div className="mt-6 space-y-2 text-sm text-[var(--text-secondary)]">
        <p>Daily and token limits also apply. No extra usage charges.</p>
        <p>Pro does not guarantee publishing access. The band owner must turn on Auto within rules for automatic posting. Posts need a connected account with live publishing enabled for your band. Booking email and social comment replies are simulated.</p>
        <p className="font-medium text-[var(--text-primary)]">Waitlist beta is free while we onboard early bands. Billing opens at launch.</p>
        <a className="inline-flex min-h-11 items-center font-semibold text-[var(--accent)] hover:underline" href="#waitlist">Join the waitlist</a>
      </div>
    </section>
  );
}
