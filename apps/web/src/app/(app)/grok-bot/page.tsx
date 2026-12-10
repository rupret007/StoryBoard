import { PageHeader } from "@storyboard/ui";
import type { GrokBotSuggestion } from "@storyboard/shared";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { GrokBotHandoffs, type GrokBotHandoffList } from "./grok-bot-handoffs";

/** Grok Bot handoffs: suggestions, briefings, owner approval and results. In the app only. */
export default async function GrokBotPage() {
  let list: GrokBotHandoffList | null = null;
  let suggestions: GrokBotSuggestion[] = [];
  let artistId: string | null = null;
  try {
    const access = await serverBandAccess();
    artistId = access.artistId;
    const options = { cache: "no-store", artistId } as const;
    [list, suggestions] = await Promise.all([
      serverApiFetch<GrokBotHandoffList>("/grokbot/escalations", options),
      serverApiFetch<GrokBotSuggestion[]>("/grokbot/suggestions", options).catch(() => [])
    ]);
  } catch {
    list = null;
  }
  return (
    <div className="space-y-6">
      <PageHeader title="Grok Bot handoffs" description="Prepare call notes, research, and replies for band review. An owner approves each one first, and nothing is sent from here." />
      {!list || !artistId
        ? <p role="alert" className="text-sm text-amber-100">Handoffs could not be loaded. Refresh to try again.</p>
        : <GrokBotHandoffs key={artistId} artistId={artistId} initial={list} suggestions={suggestions} />}
    </div>
  );
}
