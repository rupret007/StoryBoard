import type { Metadata } from "next";
import { BRAND_NAME } from "@storyboard/shared";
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
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">How we use it</h2>
            <p>
              We use your email only to contact you about {BRAND_NAME}. Waitlist data helps us understand what bands need so we can build a better product.
              We do not sell or share your information with third parties.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Analytics</h2>
            <p>
              Public pages use Cloudflare Web Analytics, which does not use cookies and does not track individual visitors.
              The signed-in app does not send page views to any analytics provider.
            </p>
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold text-[var(--text-primary)]">Your data</h2>
            <p>
              Band data stays in your workspace and is not shared with other bands. If you want your data removed,
              email us and we will delete it.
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
          </div>
        </div>
      </div>
    </main>
  );
}
