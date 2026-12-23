import Link from "next/link";
import { ControlledAutomationLink } from "@/components/controlled-automation-card";
import { serverApiFetch } from "@/lib/api-server";
import type { BandMember, BandMemberCheckIn, ManagerCommitmentHealth, ManagerContextHealth, ManagerConversation, ManagerConversationSummary, ManagerDecision, ManagerEvalExample, ManagerEvaluationRun, ManagerEvidenceHealth, ManagerFollowThrough, ManagerGoal, ManagerGoalMeasurement, ManagerGoalPath, ManagerKnowledgeHealth, ManagerLearningSummary, ManagerMemoryFact, ManagerOutcomeReview, ManagerPlanHealth, ManagerProfile, ManagerProviderContextPolicy, ManagerRecommendationEvalReviewQueue, ManagerResponseEvalExample, ManagerResponseEvalReviewQueue, ManagerResponseReviewQueue, ManagerRun, ManagerSettings, ManagerTeamLoad, ManagerWorkSequence } from "@/lib/types";
import { AskStoryBoardPanel } from "../manager/ask-storyboard-panel";
import { MarketPitchDeskCard } from "../manager/market-pitch-desk-card";
import { SocialStatusLinkCard } from "../manager/social-status-card";
import { ManagerClient } from "../manager/manager-client";
import { MemberAccounts, type MemberAccount } from "../manager/member-accounts";

export default async function ManagerPage() {
  let profile: ManagerProfile | null = null; let profileLoadError = false; let members: BandMember[] = []; let memberCheckIns: BandMemberCheckIn[] = []; let goals: ManagerGoal[] = []; let goalMeasurements: ManagerGoalMeasurement[] = []; let decisions: ManagerDecision[] = []; let brief: ManagerRun | null = null; let memory: ManagerMemoryFact[] = []; let learning: ManagerLearningSummary | null = null; let followThrough: ManagerFollowThrough | null = null; let recommendationEvalReview: ManagerRecommendationEvalReviewQueue | null = null; let responseReview: ManagerResponseReviewQueue | null = null; let responseEvalReview: ManagerResponseEvalReviewQueue | null = null; let planHealth: ManagerPlanHealth | null = null; let contextHealth: ManagerContextHealth | null = null; let knowledgeHealth: ManagerKnowledgeHealth | null = null; let evidenceHealth: ManagerEvidenceHealth | null = null; let goalPath: ManagerGoalPath | null = null; let workSequence: ManagerWorkSequence | null = null; let commitmentHealth: ManagerCommitmentHealth | null = null; let teamLoad: ManagerTeamLoad | null = null; let outcomeReview: ManagerOutcomeReview | null = null; let conversations: ManagerConversationSummary[] = []; let conversation: ManagerConversation | null = null; let evalExamples: ManagerEvalExample[] | null = null; let responseEvalExamples: ManagerResponseEvalExample[] | null = null; let latestEvaluation: ManagerEvaluationRun | null = null; let settings: ManagerSettings | null = null; let providerContextPolicy: ManagerProviderContextPolicy | null = null; let artistName: string | undefined; let activeArtistId: string | null = null; let isOwner = false; let canManage = false;
  try { profile = await serverApiFetch<ManagerProfile | null>("/manager/profile", { cache: "no-store" }); } catch { profileLoadError = true; }
  const preferredBriefCadence = profile?.communicationCadence === "weekly" ? "weekly" : "daily";
  let commandCenterLoadError = false;
  const commandCenter = await Promise.allSettled([
    serverApiFetch<BandMember[]>("/manager/members", { cache: "no-store" }),
    serverApiFetch<BandMemberCheckIn[]>("/manager/member-check-ins", { cache: "no-store" }),
    serverApiFetch<ManagerGoal[]>("/manager/goals", { cache: "no-store" }),
    serverApiFetch<ManagerGoalMeasurement[]>("/manager/goal-measurements", { cache: "no-store" }),
    serverApiFetch<ManagerDecision[]>("/manager/decisions", { cache: "no-store" }),
    serverApiFetch<ManagerRun | null>(`/manager/brief?cadence=${preferredBriefCadence}`, { cache: "no-store" }),
    serverApiFetch<ManagerMemoryFact[]>("/manager/memory", { cache: "no-store" }),
    serverApiFetch<ManagerLearningSummary>("/manager/learning", { cache: "no-store" }),
    serverApiFetch<ManagerPlanHealth>("/manager/plan-health", { cache: "no-store" }),
    serverApiFetch<ManagerContextHealth>("/manager/context-health", { cache: "no-store" }),
    serverApiFetch<ManagerKnowledgeHealth>("/manager/knowledge-health", { cache: "no-store" }),
    serverApiFetch<ManagerEvidenceHealth>("/manager/evidence-health", { cache: "no-store" }),
    serverApiFetch<ManagerGoalPath>("/manager/goal-paths", { cache: "no-store" }),
    serverApiFetch<ManagerWorkSequence>("/manager/work-sequence", { cache: "no-store" }),
    serverApiFetch<ManagerCommitmentHealth>("/manager/commitment-health", { cache: "no-store" }),
    serverApiFetch<ManagerTeamLoad>("/manager/team-load", { cache: "no-store" }),
    serverApiFetch<ManagerOutcomeReview>("/manager/outcome-review?days=90", { cache: "no-store" })
  ]);
  if (commandCenter.some((result) => result.status === "rejected")) commandCenterLoadError = true;
  if (commandCenter[0]?.status === "fulfilled") members = commandCenter[0].value;
  if (commandCenter[1]?.status === "fulfilled") memberCheckIns = commandCenter[1].value;
  if (commandCenter[2]?.status === "fulfilled") goals = commandCenter[2].value;
  if (commandCenter[3]?.status === "fulfilled") goalMeasurements = commandCenter[3].value;
  if (commandCenter[4]?.status === "fulfilled") decisions = commandCenter[4].value;
  if (commandCenter[5]?.status === "fulfilled") brief = commandCenter[5].value;
  if (commandCenter[6]?.status === "fulfilled") memory = commandCenter[6].value;
  if (commandCenter[7]?.status === "fulfilled") learning = commandCenter[7].value;
  if (commandCenter[8]?.status === "fulfilled") planHealth = commandCenter[8].value;
  if (commandCenter[9]?.status === "fulfilled") contextHealth = commandCenter[9].value;
  if (commandCenter[10]?.status === "fulfilled") knowledgeHealth = commandCenter[10].value;
  if (commandCenter[11]?.status === "fulfilled") evidenceHealth = commandCenter[11].value;
  if (commandCenter[12]?.status === "fulfilled") goalPath = commandCenter[12].value;
  if (commandCenter[13]?.status === "fulfilled") workSequence = commandCenter[13].value;
  if (commandCenter[14]?.status === "fulfilled") commitmentHealth = commandCenter[14].value;
  if (commandCenter[15]?.status === "fulfilled") teamLoad = commandCenter[15].value;
  if (commandCenter[16]?.status === "fulfilled") outcomeReview = commandCenter[16].value;
  try { conversations = await serverApiFetch<ManagerConversationSummary[]>("/manager/conversations?limit=10", { cache: "no-store" }); if (conversations[0]) conversation = await serverApiFetch<ManagerConversation>(`/manager/conversations/${conversations[0].id}`, { cache: "no-store" }); } catch { /* a new conversation can still start */ }
  try { followThrough = await serverApiFetch<ManagerFollowThrough>("/manager/follow-through", { cache: "no-store" }); } catch { /* the rest of Manager remains usable while follow-through is unavailable */ }
  try { responseReview = await serverApiFetch<ManagerResponseReviewQueue>("/manager/response-review?limit=3", { cache: "no-store" }); } catch { /* viewers cannot submit answer reviews */ }
  try { settings = await serverApiFetch<ManagerSettings>("/manager/settings", { cache: "no-store" }); } catch { /* cadence controls can stay unavailable */ }
  try { const me = await serverApiFetch<{ currentArtistId: string | null; memberships: { artistId: string; artistName: string; role: string }[] }>("/auth/me", { cache: "no-store" }); activeArtistId = me.currentArtistId && me.memberships.some((membership) => membership.artistId === me.currentArtistId) ? me.currentArtistId : me.memberships[0]?.artistId ?? null; const activeMembership = me.memberships.find((membership) => membership.artistId === activeArtistId); artistName = activeMembership?.artistName; isOwner = activeMembership?.role === "owner"; canManage = activeMembership?.role === "owner" || activeMembership?.role === "member"; } catch { /* server guard still enforces role-protected writes */ }
  if (!canManage) responseReview = null;
  try { [evalExamples, responseEvalExamples, recommendationEvalReview, responseEvalReview, latestEvaluation] = await Promise.all([serverApiFetch<ManagerEvalExample[]>("/manager/eval-examples", { cache: "no-store" }), serverApiFetch<ManagerResponseEvalExample[]>("/manager/response-eval-examples", { cache: "no-store" }), serverApiFetch<ManagerRecommendationEvalReviewQueue>("/manager/recommendation-eval-review?limit=3", { cache: "no-store" }), serverApiFetch<ManagerResponseEvalReviewQueue>("/manager/response-eval-review?limit=3", { cache: "no-store" }), serverApiFetch<ManagerEvaluationRun | null>("/manager/evaluations/latest", { cache: "no-store" })]); } catch { /* non-owners do not manage evaluations */ }
  try { providerContextPolicy = await serverApiFetch<ManagerProviderContextPolicy>("/manager/provider-context-policy", { cache: "no-store" }); } catch { /* non-owners do not manage provider policy */ }
  let accountMembers: BandMember[] = []; let accounts: MemberAccount[] = []; let accountsLoadError = false;
  if (isOwner && activeArtistId) {
    try {
      [accountMembers, accounts] = await Promise.all([
        serverApiFetch<BandMember[]>("/manager/members", { cache: "no-store", artistId: activeArtistId }),
        serverApiFetch<MemberAccount[]>(`/memberships?artistId=${encodeURIComponent(activeArtistId)}`, { cache: "no-store", artistId: activeArtistId })
      ]);
    } catch { accountsLoadError = true; }
  }
  return <div className="space-y-8">
    {canManage && activeArtistId ? <AskStoryBoardPanel key={"ask-" + activeArtistId} artistId={activeArtistId} artistName={artistName ?? "Selected band"} savedChat={!profileLoadError} /> : null}
    <header className="flex flex-wrap items-center justify-between gap-3">
      {canManage && activeArtistId ? <h2 className="text-lg font-semibold">Duder tools</h2> : <h1 className="text-xl font-semibold">Duder tools</h1>}
      <div className="flex flex-wrap gap-2">
        <ControlledAutomationLink />
        <Link className="sb-btn-secondary inline-flex min-h-11 items-center" href="/duder/routines">Routines</Link>
      </div>
    </header>
    {activeArtistId ? <SocialStatusLinkCard key={`${activeArtistId}-social`} artistId={activeArtistId} /> : null}{activeArtistId ? <MarketPitchDeskCard key={activeArtistId} artistId={activeArtistId} /> : null}<ManagerClient activeArtistId={activeArtistId} initialProfile={profile} profileLoadError={profileLoadError} commandCenterLoadError={commandCenterLoadError} initialMembers={members} initialMemberCheckIns={memberCheckIns} initialGoals={goals} initialGoalMeasurements={goalMeasurements} initialDecisions={decisions} initialBrief={brief} initialConversations={conversations} initialConversation={conversation} initialMemory={memory} initialLearning={learning} initialFollowThrough={followThrough} initialRecommendationEvalReview={recommendationEvalReview} initialResponseReview={responseReview} initialResponseEvalReview={responseEvalReview} initialPlanHealth={planHealth} initialContextHealth={contextHealth} initialKnowledgeHealth={knowledgeHealth} initialEvidenceHealth={evidenceHealth} initialGoalPath={goalPath} initialWorkSequence={workSequence} initialCommitmentHealth={commitmentHealth} initialTeamLoad={teamLoad} initialOutcomeReview={outcomeReview} initialEvalExamples={evalExamples} initialResponseEvalExamples={responseEvalExamples} initialEvaluation={latestEvaluation} initialSettings={settings} initialProviderContextPolicy={providerContextPolicy} isOwner={isOwner} canManage={canManage} />{isOwner && activeArtistId ? <MemberAccounts artistId={activeArtistId} members={accountMembers} accounts={accounts} loadError={accountsLoadError} /> : null}</div>;
}
