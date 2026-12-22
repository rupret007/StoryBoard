import { SocialPublishingNotice } from "@/components/landing/social-publishing-notice";
import type { Metadata } from "next";
import { BRAND_NAME } from "@/lib/public-brand";
import { BandDuderLogo } from "@/components/brand/BandDuderLogo";

export const metadata: Metadata = {
  title: "Terms"
};

export default function TermsPage() {
  return (
    <main className="min-h-screen bg-[var(--canvas)] px-4 py-12 sm:px-6">
      <div className="mx-auto max-w-2xl">
        <a href="/">
          <BandDuderLogo className="mb-8 h-8 w-auto" />
        </a>
        <h1 className="text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
          Terms
        </h1>
        <div className="mt-8 space-y-6 text-sm leading-relaxed text-[var(--text-secondary)]">
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">The service</h2>
            <p>
              {BRAND_NAME} is band-operations software. Each band has its own workspace.
              Features that are still in planning are not part of the service until they ship.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Accounts and bands</h2>
            <p>
              You need an invited or approved account to sign in. Owners manage membership, exports, and deletion for their band.
              You are responsible for the records you save and for the people you invite.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Drafts and approvals</h2>
            <p>
              Pitches, counters, advance mail and settlement notes require human approval before delivery.
              {BRAND_NAME} does not auto-send those items.
              The separate booking agent can simulate pitches and replies without individual approval.
              Simulations send no email. If enabled, the agent can create, confirm or release holds in your band calendar.
              Its own kill switch stops the agent. Pausing the post and reply channels alone does not stop updates to existing holds.
            </p>
            <SocialPublishingNotice />
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Money records</h2>
            <p>
              {BRAND_NAME} can store invoices, payments, settlements, and related notes that a band records.
              It does not move money.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Acceptable use</h2>
            <p>
              Do not use {BRAND_NAME} to access another band's workspace, to send mail or posts without approval, or to store unlawful content.
              We may suspend access that puts other bands or the service at risk.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Availability</h2>
            <p>
              The service is provided as available. Adapters stay in mock mode until they are configured.
              We do not promise uninterrupted access or that every planned feature is already built.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Contact</h2>
            <p>
              Questions about these terms? Reach out to the {BRAND_NAME} team.
              See also the <a className="underline" href="/privacy">privacy page</a>.
            </p>
          </section>
        </div>
        <div className="mt-12 border-t border-[var(--border)] pt-6">
          <div className="flex gap-4 text-sm text-[var(--text-muted)]">
            <a href="/" className="hover:text-[var(--text-primary)]">Home</a>
            <a href="/login" className="hover:text-[var(--text-primary)]">Sign in</a>
            <a href="/privacy" className="hover:text-[var(--text-primary)]">Privacy</a>
          </div>
        </div>
      </div>
    </main>
  );
}
