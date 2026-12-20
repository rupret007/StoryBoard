import type { Metadata } from "next";
import { BRAND_NAME, BRAND_TAGLINE, BRAND_DESCRIPTION } from "@storyboard/shared";
import { LandingHeader } from "@/components/landing/landing-header";
import { LandingFooter } from "@/components/landing/landing-footer";
import { WaitlistInlineForm } from "@/components/landing/waitlist-inline-form";
import { FeatureStories, SecondaryFeatures } from "@/components/landing/feature-stories";
import { HowItWorks } from "@/components/landing/how-it-works";
import { FAQ } from "@/components/landing/faq";
import { ComingSoon } from "@/components/landing/coming-soon";
import { FounderNote } from "@/components/landing/founder-note";
import { DuderAvatar } from "@/components/brand/DuderAvatar";

export const metadata: Metadata = {
  title: `${BRAND_NAME} — ${BRAND_TAGLINE}`,
  description: `${BRAND_TAGLINE} ${BRAND_DESCRIPTION}`
};

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-[var(--canvas)]">
      <LandingHeader />

      {/* Hero */}
      <section className="mx-auto max-w-6xl px-4 pb-16 pt-16 sm:px-6 lg:pt-24">
        <div className="max-w-2xl">
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[var(--accent)]">
            AI band management for working bands
          </p>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-5xl">
            {BRAND_TAGLINE}
          </h1>
          <p className="mt-4 text-base leading-relaxed text-[var(--text-secondary)] sm:text-lg">
            BandDuder keeps your bookings, follow-ups, show days, setlists, and social posts in
            one place, and Duder drafts the next move for you to approve.
          </p>
          <WaitlistInlineForm />
          <p className="mt-4 text-xs text-[var(--text-muted)]">
            Currently invite only. We&apos;re opening to more bands in small groups.
          </p>
          <p className="mt-2 text-xs font-medium text-[var(--text-secondary)]">
            Nothing is sent or posted until a person approves it.
          </p>
        </div>
      </section>

      {/* Meet Duder */}
      <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <div className="flex items-start gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] px-6 py-6">
          <DuderAvatar size="md" />
          <div>
            <span className="sb-kicker">Meet Duder</span>
            <h2 className="mt-1 text-lg font-semibold text-[var(--text-primary)]">
              Your band&apos;s AI manager
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
              Duder looks at your band&apos;s bookings, replies, and calendar, tells you what needs
              attention, and drafts pitches, counters, follow-ups, and posts. You read it, change
              it, and decide. Nothing is sent or posted until a person approves it.
            </p>
          </div>
        </div>
      </section>

      <FeatureStories />
      <SecondaryFeatures />
      <FounderNote />
      <HowItWorks />
      <FAQ />
      <ComingSoon />

      {/* Final CTA */}
      <section className="mx-auto max-w-6xl px-4 py-16 text-center sm:px-6">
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
