import { SocialPublishingNotice } from "@/components/landing/social-publishing-notice";
import type { Metadata } from "next";
import { BRAND_NAME } from "@/lib/public-brand";
import { BandDuderLogo } from "@/components/brand/BandDuderLogo";

export const metadata: Metadata = {
  title: "Privacy"
};

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-[var(--canvas)] px-4 py-12 sm:px-6">
      <div className="mx-auto max-w-2xl">
        <a href="/">
          <BandDuderLogo className="mb-8 h-8 w-auto" />
        </a>
        <h1 className="text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
          Privacy
        </h1>
        <div className="mt-8 space-y-6 text-sm leading-relaxed text-[var(--text-secondary)]">
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">What we collect</h2>
            <p>
              When you join the {BRAND_NAME} waitlist, we collect your email address and optional details about your band.
              When you sign in, we store your Google account email and name to manage your session.
              If you use a band workspace, we store the records that band saves, such as venues, contacts, songs, shows, money records, drafts, and membership details.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">How we use it</h2>
            <p>
              We use waitlist details to contact you about {BRAND_NAME} and to understand what bands need.
              Signed-in workspace data is used to run that band's tools. Each band is a separate workspace.
              We do not sell personal information.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Connected services</h2>
            <p>
              If an owner connects Google, social accounts, or Telegram, {BRAND_NAME} stores the tokens needed for the permissions that owner granted.
              Those connections stay on that band. Connecting an account alone does not authorize automatic posting.
            </p>
            <SocialPublishingNotice />
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Analytics</h2>
            <p>
              Public pages can use Cloudflare Web Analytics, which does not use cookies and does not track individual visitors.
              Optional error reporting and product analytics stay off until a key is set.
              The signed-in app does not send page views unless those optional tools are configured.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Your data</h2>
            <p>
              Band data stays in that workspace and is not shared with other bands.
              An owner can download a ZIP of CSV files for that band's records. Secret tokens and encrypted credentials are redacted from the export.
              An owner can request band deletion. Deletion waits 14 days, and the owner can cancel during that grace period.
              After the grace period, stored credentials for that band are revoked and the band's workspace records are deleted.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Contact</h2>
            <p>
              Questions about privacy? Reach out to the {BRAND_NAME} team.
            </p>
          </section>
        </div>
        <div className="mt-12 border-t border-[var(--border)] pt-6">
          <div className="flex gap-4 text-sm text-[var(--text-muted)]">
            <a href="/" className="hover:text-[var(--text-primary)]">Home</a>
            <a href="/login" className="hover:text-[var(--text-primary)]">Sign in</a>
            <a href="/terms" className="hover:text-[var(--text-primary)]">Terms</a>
          </div>
        </div>
      </div>
    </main>
  );
}
