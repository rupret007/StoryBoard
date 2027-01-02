import { SurfaceCard } from "@storyboard/ui";
import type { CommentAlerts, HomeAutomationSummary, HomeScorecard } from "@storyboard/shared";
import { AskStoryBoardPanel } from "../manager/ask-storyboard-panel";
import { AutomationSummary } from "./home-automation-summary";
import { HomeQuickActions } from "./home-quick-actions";
import { CommentAlert } from "./comment-alert";
import { Scorecard } from "./home-scorecard";

type Props = {
  artistId: string;
  artistName?: string;
  operatorId?: string;
  showShortcutsFirst?: boolean;
  canManage: boolean;
  isOwner: boolean;
  commentAlerts?: CommentAlerts | null;
  scorecard: HomeScorecard | null;
  automation: HomeAutomationSummary | null;
};

export function HomeHub({ artistId, artistName, showShortcutsFirst, canManage, isOwner, commentAlerts, scorecard, automation }: Props) {
  const actions = <HomeQuickActions key={artistId} canManage={canManage} isOwner={isOwner} />;
  return (
    <div data-testid="home-hub" className="min-w-0 space-y-3 wrap-anywhere">
      {isOwner && canManage ? (
        <CommentAlert
          key={artistId}
          artistId={artistId}
          {...(artistName ? { artistName } : {})}
          initial={commentAlerts?.artistId === artistId ? commentAlerts : null}
        />
      ) : null}
      <div className="space-y-3">
        {showShortcutsFirst ? actions : null}
        {canManage ? <Scorecard data={scorecard?.artistId === artistId ? scorecard : null} /> : null}
        {!showShortcutsFirst ? actions : null}
      </div>
      {canManage && (
        <SurfaceCard padding="none">
          <AskStoryBoardPanel key={artistId} artistId={artistId} variant="home" />
        </SurfaceCard>
      )}
      {canManage ? <AutomationSummary data={automation?.artistId === artistId ? automation : null} isOwner={isOwner} /> : null}
    </div>
  );
}
