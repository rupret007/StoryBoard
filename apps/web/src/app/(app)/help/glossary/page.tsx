import { APP_NAV_LABELS } from "@storyboard/shared";
import { PageHeader } from "@storyboard/ui";

const terms = [
  ["Pitch", "A message asking a venue or promoter to book your band. It usually introduces your band and explains why you’d be a good fit."],
  ["Campaign", "A group of pitches with a shared goal, like finding a few shows for a tour. It helps you keep track of who you plan to contact and when to follow up."],
  ["Approvals", "A place to review requests such as creating email drafts or calendar holds. After you approve, a member or owner still chooses when BandDuder carries the work out."],
  ["Draft-only delivery", "When an approved batch is executed in this mode, BandDuder creates Gmail drafts. You decide whether and when to send them from Gmail."],
  ["Lead / prospect", "A venue, promoter, or event that might be a fit for your band. Save it while you decide whether to pitch it."],
  ["Market sprint", `A short stretch of booking work focused on one city or area. Use ${APP_NAV_LABELS["/market-sprints"]} to track research, pitches, and follow-ups for that area.`],
  ["Duder", "Your AI band manager inside BandDuder. Duder recommends, drafts, and waits for approval. Duder does not send, post, or pay on its own."],
  ["Manager", "The workspace where Duder helps your band set goals, plan work, and decide what to do next."],
  ["Setup checklist", "The list in Get started that shows what your band needs to do before preparing its first batch of pitches."],
  ["Band profile", "The details BandDuder uses to help with booking, such as where your band is based, what you play, and links to your music."],
  ["Venue vs. contact", "A venue is a place you could play. A contact is a person you can reach, such as the booker for that venue."],
  ["Press kit / EPK", "An electronic press kit is a shareable collection of your band’s bio, photos, music, and live video for bookers or press."],
  ["Weekly loop", "A weekly habit of reviewing what happened, checking bookings that need a follow-up, and choosing what to do next."]
] as const;

export default function GlossaryPage() {
  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title={APP_NAV_LABELS["/help/glossary"]} description="Common BandDuder terms in plain language." />
      <dl className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface-1)] px-4 sm:px-6">
        {terms.map(([term, definition]) => (
          <div key={term} className="space-y-1 py-4">
            <dt className="font-semibold">{term}</dt>
            <dd className="text-sm leading-relaxed text-[var(--text-secondary)]">{definition}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
