import { Mail, Calculator, Smartphone, Share2 } from "lucide-react";
import type { ReactNode } from "react";

type Story = {
  icon: ReactNode;
  title: string;
  body: string;
  screenshotSlot?: string;
};

const stories: Story[] = [
  {
    icon: <Mail className="h-6 w-6 text-[var(--accent)]" />,
    title: "Find and pitch the right rooms",
    body: "Track leads and follow-ups. Draft a pitch for the city you want to play. Try a simulated booking reply before contacting a venue yourself.",
    screenshotSlot: "booking"
  },
  {
    icon: <Calculator className="h-6 w-6 text-[var(--accent)]" />,
    title: "Know what an offer is worth",
    body: "Floor, target, and stretch counters that never go below the band's approved minimum. Take-home per member, so you know before you say yes.",
    screenshotSlot: "offer"
  },
  {
    icon: <Smartphone className="h-6 w-6 text-[var(--accent)]" />,
    title: "Run show day from your phone",
    body: "Run of show, advance details, and Stage Mode with wake lock and inline lyrics. One-page printable show packet for the venue."
  },
  {
    icon: <Share2 className="h-6 w-6 text-[var(--accent)]" />,
    title: "Draft and plan social posts",
    body: "Prepare captions for each channel. Preview comment replies without publishing them. Set daily caps and quiet hours for eligible posts on connected accounts."
  }
];

export function FeatureStories() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
      <span className="sb-kicker">What BandDuder does</span>
      <h2 className="mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-3xl">
        From the first pitch to show day
      </h2>
      <div className="mt-12 grid gap-8 sm:grid-cols-2">
        {stories.map((story) => (
          <div key={story.title} className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-6">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--accent-muted)]">
              {story.icon}
            </div>
            <h3 className="text-lg font-semibold text-[var(--text-primary)]">{story.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">{story.body}</p>
            {story.screenshotSlot && (
              <div className="mt-4 overflow-hidden rounded-lg border border-[var(--border)]">
                <img
                  src={`/landing/${story.screenshotSlot}-desktop.png`}
                  alt={`${story.title} screenshot`}
                  width={1440}
                  height={900}
                  className="hidden h-auto w-full sm:block"
                  loading="lazy"
                />
                <img
                  src={`/landing/${story.screenshotSlot}-mobile.png`}
                  alt={`${story.title} on mobile`}
                  width={390}
                  height={844}
                  className="h-auto w-full sm:hidden"
                  loading="lazy"
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

const secondaryFeatures = [
  "Band calendar and per-member feed",
  "Setlists, song library, and rehearsals",
  "Social posts with daily caps and one-tap pause",
  "Profit by show from what your band recorded",
  "Press kit and band files",
  "Roles for bandmates: owner, member, viewer"
];

export function SecondaryFeatures() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <h2 className="text-lg font-semibold text-[var(--text-primary)]">And the rest of your band&apos;s business</h2>
      <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {secondaryFeatures.map((f) => (
          <li key={f} className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
            <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
            {f}
          </li>
        ))}
      </ul>
    </section>
  );
}
