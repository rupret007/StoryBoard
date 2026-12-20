import { SurfaceCard } from "@storyboard/ui";
import type { HomeAutomationSummary, HomeScorecard } from "@storyboard/shared";
import { AskStoryBoardPanel } from "../manager/ask-storyboard-panel";
import { AutomationSummary } from "./home-automation-summary";
import { HomeQuickActions } from "./home-quick-actions";
import { Scorecard } from "./home-scorecard";

type Props = {
  artistId: string;
  artistName: string;
  canManage: boolean;
  isOwner: boolean;
  scorecard: HomeScorecard | null;
  automation: HomeAutomationSummary | null;
};

export function HomeHub({ artistId, artistName, canManage, isOwner, scorecard, automation }: Props) {
  return (
    <div data-testid="home-hub" className="min-w-0 space-y-3 wrap-anywhere">
      <header className="flex flex-wrap items-baseline gap-x-3">
        <h1 className="text-xl font-semibold">Home</h1>
        <p className="text-sm text-[var(--text-secondary)]">{artistName}</p>
      </header>
      {canManage && (
        <SurfaceCard padding="none">
          <AskStoryBoardPanel key={artistId} artistId={artistId} variant="home" />
        </SurfaceCard>
      )}
      <HomeQuickActions key={artistId} canManage={canManage} isOwner={isOwner} />
      <Scorecard data={scorecard?.artistId === artistId ? scorecard : null} />
      <AutomationSummary data={automation?.artistId === artistId ? automation : null} isOwner={isOwner} />
    </div>
  );
}
