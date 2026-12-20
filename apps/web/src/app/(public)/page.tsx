import { PricingSection } from "@/components/landing/pricing-section";
import type { Metadata } from "next";
import { BRAND_NAME, BRAND_TAGLINE } from "@/lib/public-brand";
import { LandingHeader } from "@/components/landing/landing-header";
import { LandingFooter } from "@/components/landing/landing-footer";
import { WaitlistInlineForm } from "@/components/landing/waitlist-inline-form";
import { FeatureStories, SecondaryFeatures } from "@/components/landing/feature-stories";
import { HowItWorks } from "@/components/landing/how-it-works";
import { FAQ } from "@/components/landing/faq";
import { ComingSoon } from "@/components/landing/coming-soon";
import { FounderNote } from "@/components/landing/founder-note";
import { AutomationDialShowcase } from "@/components/landing/automation-dial-showcase";
import { DuderAvatar } from "@/components/brand/DuderAvatar";

const HERO_DESCRIPTION =
  "BandDuder is the AI band manager where you set the automation dial. Duder drafts your pitches, posts, and replies. You decide what waits for a tap and what runs on its own, inside your band’s rules.";

export const metadata: Metadata = {
  title: `${BRAND_NAME} | ${BRAND_TAGLINE}`,
  description: `${BRAND_TAGLINE} ${HERO_DESCRIPTION}`
};

const dialPreview = [
  { channel: "Booking email replies", level: "Approve first", note: "3 replies ready for one tap" },
  { channel: "Social posts", level: "Auto within rules", note: "2 of 5 posted today" },
  { channel: "Social replies", level: "Approve first", note: "4 fan replies drafted" }
];

export default function LandingPage() {
  return (
    <div className="min-h-screen overflow-x-clip bg-[var(--canvas)]">
      <LandingHeader />

      {/* Hero */}
      <section className="mx-auto grid max-w-6xl gap-10 px-4 pb-12 pt-12 sm:px-6 sm:pt-16 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:items-center lg:pb-16 lg:pt-24">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[var(--accent)]">
            AI band manager for working bands
          </p>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-5xl lg:text-6xl">
            {BRAND_TAGLINE}
          </h1>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-[var(--text-secondary)] sm:text-lg">
            {HERO_DESCRIPTION}
          </p>
          <div className="max-w-md">
            <WaitlistInlineForm />
          </div>
          <p className="mt-4 max-w-xl text-sm font-medium text-[var(--text-primary)]">
            Starts in Approve first by default. Dial any channel up to Auto within rules when you&apos;re ready, or pause everything in one tap.
          </p>
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            Currently invite only. We&apos;re opening to more bands in small groups.
          </p>
        </div>

        <div className="min-w-0 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-1)] p-4 shadow-[var(--shadow-md)] sm:p-5" aria-label="Example automation dial">
          <div className="flex items-center gap-3">
            <DuderAvatar size="sm" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[var(--text-primary)]">Your automation dial</p>
              <p className="text-xs text-[var(--text-muted)]">Example band, Tuesday afternoon</p>
            </div>
          </div>
          <ul className="mt-4 space-y-2">
            {dialPreview.map((row) => (
              <li key={row.channel} className="rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-[var(--text-primary)]">{row.channel}</span>
                  <span
                    className={[
                      "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold",
                      row.level === "Auto within rules"
                        ? "border-cyan-500/25 bg-[var(--accent-muted)] text-[var(--accent)]"
                        : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-secondary)]"
                    ].join(" ")}
                  >
                    {row.level}
                  </span>
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)]">{row.note}</p>
              </li>
            ))}
          </ul>
          <p className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] px-3 py-2.5 text-xs text-[var(--text-secondary)]">
            <span>Money, contracts, disputes, and opt-outs always wait for you.</span>
          </p>
        </div>
      </section>

      {/* Meet Duder */}
      <section className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="flex items-start gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] px-5 py-6 sm:px-6">
          <DuderAvatar size="md" />
          <div className="min-w-0">
            <span className="sb-kicker">Meet Duder</span>
            <h2 className="mt-1 text-lg font-semibold text-[var(--text-primary)]">
              Your band&apos;s AI manager
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
              Duder reads your bookings, replies, and calendar, tells you what needs attention, and
              drafts pitches, counters, follow-ups, posts, and replies. Choose how Duder handles booking replies,
              social posts and comments. Every automatic action follows your rules, stays under your daily
              caps, and shows up in the activity log.
            </p>
          </div>
        </div>
      </section>

      <AutomationDialShowcase />
      <FeatureStories />
      <SecondaryFeatures />
      <FounderNote />
      <HowItWorks />
      <FAQ />
      <ComingSoon />
      <PricingSection />

      {/* Final CTA */}
      <section id="waitlist" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-16 text-center sm:px-6">
        <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-3xl">
          Get your band a Duder
        </h2>
        <p className="mt-3 text-sm text-[var(--text-secondary)]">
          Join the waitlist and be first in line when BandDuder opens to more bands.
        </p>
        <div className="mx-auto mt-6 max-w-md">
          <WaitlistInlineForm />
        </div>
      </section>

      <LandingFooter />
    </div>
  );
}
