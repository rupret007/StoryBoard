import { BOOKING_SETUP_HREF, type SetupStatus, type SetupStepId } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";

/** Setup steps the booking agent actually depends on; the rest of the checklist is not required for it. */
const AGENT_STEPS: SetupStepId[] = ["booking_profile", "venues", "templates"];

/**
 * Shown above the agent controls while the band still lacks what the agent needs,
 * so a brand-new band sees what to set up first instead of only a kill switch.
 */
export function AgentSetupGuide({ status }: { status: SetupStatus | null }) {
  const missing = status?.steps.filter((step) => AGENT_STEPS.includes(step.id) && !step.done) ?? [];
  if (!missing.length) return null;
  return <div data-testid="agent-setup-guide"><SurfaceCard className="space-y-3">
    <h2 className="text-lg font-semibold">Set up these first</h2>
    <p>The booking agent drafts pitches for the venues you save and asks for your approval. Nothing is sent. It has little to work with until:</p>
    <ul className="list-disc space-y-1 pl-5">
      {missing.map((step) => <li key={step.id}>
        <Link href={step.href} className="underline inline-flex min-h-11 items-center">{step.title}</Link> - {step.detail}
      </li>)}
    </ul>
    <p><Link href={BOOKING_SETUP_HREF} className="underline inline-flex min-h-11 items-center">See all Get started steps</Link></p>
  </SurfaceCard></div>;
}
