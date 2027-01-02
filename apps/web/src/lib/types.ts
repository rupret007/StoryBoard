import type { CampaignReplyHold, ProgrammingWindow } from "@storyboard/shared";

type DashboardEvent = {
  id: string;
  title: string;
  startsAt: string;
  timezone: string | null;
  locationName: string | null;
  status: string;
};

export type DashboardBandWeek = {
  nextShow: DashboardEvent | null;
  nextRehearsal: DashboardEvent | null;
  away: { bandMemberId: string; name: string; date: string; recurring: boolean }[];
  conflicts: number;
  lowStock: { id: string; name: string; variant: string | null; onHand: number; lowStockAt: number }[];
  unsettledShows: number;
  myOpenTasks: number;
};

export type DashboardStats = {
  artistId: string;
  venues: number;
  contacts: number;
  bookingOpportunities: number;
  activeOpportunities: number;
  tasks: number;
  overdueTasks: number;
  pendingApprovals: number;
  approvalAttention: ApprovalLifecycleCounts;
};

export type ApprovalLifecycleCounts = {
  pendingDecision: number;
  readyToExecute: number;
  executionInProgress: number;
  needsReconciliation: number;
  reconciled: number;
  approvedNotExecutable: number;
  attentionTotal: number;
};

export type DashboardInsights = {
  bookingHealth: {
    score: number;
    label: string;
    /** High-severity priority actions; any of these keeps the label below Healthy. */
    urgentCount?: number;
    factors: { code: string; impact: number; detail: string }[];
  };
  opportunityRisks: {
    opportunityId: string;
    level: "low" | "med" | "high";
    reasons: string[];
  }[];
  signals: {
    overdueTaskCount: number;
    staleFollowUpCount: number;
    dueCampaignFollowUpCount: number;
    unreadBookingReplyCount: number;
    approvalPendingDecisionCount: number;
    approvalReadyToExecuteCount: number;
    approvalExecutionInProgressCount: number;
    approvalNeedsReconciliationCount: number;
    pendingApprovalAgingCount: number;
    approvalAgingThresholdDays: number;
    overdueClusterThreshold: number;
    staleClusterMin: number;
    meetsApprovalAgingUrgent: boolean;
    meetsOverdueClusterUrgent: boolean;
    meetsStaleClusterUrgent: boolean;
  };
  priorityActions: {
    id: string;
    title: string;
    reason: string;
    href: string;
    severity: "low" | "med" | "high";
  }[];
};

export type Venue = {
  id: string;
  artistId?: string | null;
  name: string;
  city: string;
  region?: string | null;
  country?: string | null;
  addressLine?: string | null;
  capacity?: number | null;
  genres?: string[];
  notes?: string | null;
  lat?: number | null;
  lng?: number | null;
  driveMinutesFromBase?: number | null;
  fitScore?: number | null;
  programmingMonths?: number[];
  seasonNotes?: string | null;
  nextContactAt?: string | null;
  nextContactNote?: string | null;
  doNotContact?: boolean;
  doNotContactReason?: string | null;
  doNotContactAt?: string | null;
  window?: ProgrammingWindow;
  contactDue?: boolean;
  updatedAt?: string;
};

export type Contact = {
  id: string;
  fullName: string;
  contactKind: string;
  role?: string | null;
  email?: string | null;
  phone?: string | null;
  venueId?: string | null;
  venue?: Venue | null;
};

export type BookingOpportunity = {
  id: string;
  artistId?: string;
  updatedAt?: string;
  title: string;
  stage: string;
  venueId?: string | null;
  targetDate?: string | null;
  proposedFeeMinor?: number | null;
  proposedCurrency?: string | null;
  negotiationConditions?: string | null;
  marketNotes?: string | null;
  venue?: Venue | null;
  event?: { id: string; status?: string } | null;
  campaignRecipients?: { id: string }[];
  approvals?: { id: string }[];
  tasks?: { id: string; title: string; dueAt: string | null }[];
};

export type ArtistBookingProfile = {
  id: string;
  homeCity?: string | null;
  homeRegion?: string | null;
  homeCountry?: string | null;
  genres: string[];
  targetCapacityMin?: number | null;
  targetCapacityMax?: number | null;
  activePromoTitle?: string | null;
  activePromoUrl?: string | null;
  showSwapMarket?: string | null;
  setLengthMinutes?: number | null;
  changeoverMinutes?: number | null;
  outreachWritingRules?: import("@storyboard/shared").ArtistBookingProfileInput["outreachWritingRules"];
  bookingPitch?: string | null;
  pressKitUrl?: string | null;
  liveVideoUrl?: string | null;
  preferredShowDays?: number[];
  typicalDraw?: number | null;
};

export type BookingProfileResponse = {
  profile: ArtistBookingProfile | null;
  ready: boolean;
  missing: string[];
};

export type BookingProspect = {
  id: string;
  kind: "venue" | "festival" | "private_event" | "corporate_event";
  status: "discovered" | "qualified" | "disqualified" | "converted";
  name: string;
  city: string;
  region?: string | null;
  country?: string | null;
  capacity?: number | null;
  websiteUrl?: string | null;
  notes?: string | null;
  sourceSystem?: string | null;
  sourceRef?: string | null;
  venueId?: string | null;
  contactId?: string | null;
  opportunityId?: string | null;
  marketSprintId?: string | null;
  venue?: Venue | null;
  contact?: Contact | null;
  opportunity?: BookingOpportunity | null;
};

export type BookingCampaignRecipient = {
  id: string;
  status:
    | "needs_contact"
    | "ready"
    | "approval_requested"
    | "drafted"
    | "sent"
    | "replied"
    | "declined"
    | "booked";
  outcomeNote?: string | null;
  outcomeKind?: string | null;
  followUpDueAt?: string | null;
  followUpCount?: number;
  followUpOptedOut?: boolean;
  followUpSchedulable?: boolean;
  followUpHistory?: { step: number; preparedAt: string; status: string }[];
  manualSendReportedAt?: string | null;
  sendEvidence?: "verified" | "simulation" | "unconfirmed";
  followUpTaskId?: string | null;
  prospect: BookingProspect;
  contact?: Contact | null;
  opportunity?: BookingOpportunity | null;
};

export type BookingCampaign = {
  id: string;
  followUpTimeZone?: string | null;
  name: string;
  status: "draft" | "active" | "closed";
  subjectTemplate: string;
  bodyTemplate: string;
  defaultFollowUpDays: number;
  deliveryMode: "draft_only" | "send_on_execution";
  marketSprintId?: string | null;
  approvalRequestId?: string | null;
  approvalState?: {
    approvalId: string;
    status: string;
    lifecycleStage: ApprovalLifecycleStage | "send_rejected" | null;
    canPrepareReplacement: boolean;
    requiresRepair: boolean;
  } | null;
  recipients: BookingCampaignRecipient[];
};

export type BookingReplySettings = {
  syncEnabled: boolean;
  aiAnalysisEnabled: boolean;
  lastSyncedAt?: string | null;
  lastSyncError?: string | null;
  deploymentEnabled: boolean;
  scopeReady: boolean;
  reconnectRequired: boolean;
};

export type BookingReply = {
  opportunityId?: string | null;
  answer?: {
    version: string;
    state: "none" | "waiting" | "saved" | "test" | "uncertain" | "answered" | "changed" | "newer" | "automatic" | "paused";
    next: string;
    last: { channel: "email" | "phone" | "text" | "other"; at: string } | null;
    followUps: number;
    canUndo: boolean;
    report: "answer" | "follow_up" | null;
  };
  id: string;
  /** Campaign recipient the reply belongs to. Seeded demo replies use a `demo-` id. */
  recipientId?: string;
  /** Gmail thread id, or `logged:` for a reply a person logged by hand. */
  providerThreadId?: string;
  fromEmail: string;
  fromName?: string | null;
  subject?: string | null;
  snippet?: string | null;
  receivedAt: string;
  processingStatus: "unread" | "reviewed" | "archived";
  intent?: "interested" | "offer" | "needs_info" | "decline" | "out_of_office" | "unknown" | null;
  summary?: string | null;
  proposedDate?: string | null;
  /** Dates eligible for the hold picker, in the order the venue wrote them. */
  proposedDates?: string[] | null;
  proposedFeeMinor?: number | null;
  proposedCurrency?: string | null;
  proposedVenue?: string | null;
  materialConditions?: string | null;
  questions?: string[] | null;
  recommendedNextAction?: string | null;
  suggestedReplySubject?: string | null;
  suggestedReplyBody?: string | null;
  confidence?: number | null;
  /** "rules", "openai" or "logged"; null before anything read it. */
  analysisMode?: string | null;
  /** Short reasons for the read and the venue's recorded holds, when present. */
  evidence?: (string | { venueHolds: CampaignReplyHold[] } | { confirmedVenueDates: string[] })[] | { channel: string; loggedBy: string } | null;
  analyzedAt?: string | null;
  termsAppliedAt?: string | null;
  recipient: BookingCampaignRecipient & { campaign: BookingCampaign };
};

export type BookingMarketSprintProgress = { qualified: number; contacted: number; booked: number };

export type BookingMarketSprint = {
  id: string;
  name: string;
  city: string;
  region?: string | null;
  country?: string | null;
  status: "draft" | "active" | "completed" | "abandoned";
  targetDateWindowStart?: string | null;
  targetDateWindowEnd?: string | null;
  targetQualifiedCount?: number | null;
  targetOutreachCount?: number | null;
  targetBookedCount?: number | null;
};

export type TaskDependencySummary = { id: string; title: string; status: string; dueAt?: string | null };

export type Task = {
  id: string;
  title: string;
  status: string;
  ownerLabel?: string | null;
  bandMemberId?: string | null;
  bandMember?: BandMember | null;
  dueAt?: string | null;
  blockedReason?: string | null;
  waitingOn?: string | null;
  deferralCount?: number;
  lastDeferredAt?: string | null;
  opportunityId?: string | null;
  opportunity?: BookingOpportunity | null;
  projectId?: string | null;
  prerequisites?: { id: string; prerequisiteTaskId: string; prerequisiteTask: TaskDependencySummary }[];
  dependents?: { id: string; taskId: string; task: TaskDependencySummary }[];
};

export type ApprovalRequest = {
  revision: number;
  contentHash: string;
  executionState: import("@storyboard/shared").ApprovalExecutionState;
  id: string;
  title: string;
  status: string;
  actionType: string;
  opportunityId?: string | null;
  eventId?: string | null;
  managerRecommendationId?: string | null;
  proposedBy?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  executionAttemptedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  payload: unknown;
};

export type ApprovalLifecycleStage = import("@storyboard/shared").ApprovalLifecycleStage;

export type ApprovalReconciliationOutcome =
  | "still_unknown"
  | "external_effect_observed"
  | "no_external_effect_observed";

export type ApprovalReconciliationEvidence = {
  checkedLocation: string;
  providerReference: string | null;
};

export type ApprovalReconciliation = {
  id: string;
  outcome: ApprovalReconciliationOutcome;
  note: string;
  evidence: unknown;
  policyVersion: "approval_reconciliation_v1";
  observedAt: string;
  actorLabel: string | null;
  createdAt: string;
};

export type ApprovalLifecycleItem = ApprovalRequest & {
  promotionTimeChange?: { saved: string; current: string | null };
  lifecycleStage: ApprovalLifecycleStage;
  pitchFit?: {
    score: number | null;
    venueCount: number;
    scoredVenueCount: number;
    reasons: string[];
  };
  sourceKey: string | null;
  opportunityId: string | null;
  eventId: string | null;
  managerRecommendationId: string | null;
  campaignId: string | null;
  proposedBy: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  executionAttemptedAt: string | null;
  createdAt: string;
  updatedAt: string;
  deliverySummary: {
    total: number;
    pending: number;
    drafted: number;
    sending: number;
    sent: number;
    failed: number;
    unknown: number;
  } | null;
  reconciliations: ApprovalReconciliation[];
  latestReconciliation: ApprovalReconciliation | null;
  terminalReconciliation: ApprovalReconciliation | null;
  capabilities: {
    canApprove: boolean;
    canReject: boolean;
    canExecute: boolean;
    canReconcile: boolean;
    canRetry: false;
  };
};

export type ApprovalWorkQueue = {
  policyVersion: "approval_lifecycle_v2";
  observedAt: string;
  capabilities: {
    canDecide: boolean;
    canExecute: boolean;
    canReconcile: boolean;
  };
  counts: ApprovalLifecycleCounts;
  pendingDecision: ApprovalLifecycleItem[];
  readyToExecute: ApprovalLifecycleItem[];
  executionInProgress: ApprovalLifecycleItem[];
  needsReconciliation: ApprovalLifecycleItem[];
  reconciled: ApprovalLifecycleItem[];
  approvedNotExecutable: ApprovalLifecycleItem[];
};

export type ManagerProfile = {
  id: string;
  bandMode: "original" | "cover_event" | "hybrid";
  careerStage?: string | null;
  homeCity?: string | null;
  homeRegion?: string | null;
  homeCountry?: string | null;
  genres: string[];
  businessName?: string | null;
  currentAssets: string[];
  revenueSources: string[];
  constraints: string[];
  budgetToleranceMinor?: number | null;
  twelveMonthAmbition?: string | null;
  communicationCadence?: string | null;
  decisionStyle?: string | null;
  educationTopics: string[];
  availabilityExpectations?: string | null;
  currency: string;
  intakeCompletedAt?: string | null;
};
export type ManagerSettings = {
  id: string;
  artistId: string;
  aiEnabled: boolean;
  fullContextEnabled: boolean;
  scheduleEnabled: boolean;
  scheduledAiEnabled: boolean;
  scheduleAudience: "owners" | "team";
  timezone?: string | null;
  dailyHour: number;
  weeklyDay: number;
  lastScheduledPeriod?: string | null;
  scheduleClaimedAt?: string | null;
  lastScheduledAt?: string | null;
  updatedAt: string;
};
export type ManagerProviderContextPolicy = {
  mode: "disabled" | "redacted" | "full";
  fullContextEnabled: boolean;
  includesOperatingNotes: boolean;
  memory: { normal: number; sensitive: number; restricted: number; included: number; excluded: number };
  restrictedMemoryNeverShared: true;
};
export type BandMember = { id: string; linkedOperatorId?: string | null; name: string; email?: string | null; roles: string[]; instruments: string[]; active: boolean };
export type BandMemberCheckIn = { id: string; bandMemberId: string; status: "available" | "limited" | "unavailable"; note?: string | null; effectiveUntil?: string | null; createdAt: string; bandMember: { id: string; name: string; active: boolean } };
export type ManagerContextHealth = { score: number; status: "thin" | "usable" | "strong"; summary: string; dimensions: { section: "identity" | "people" | "business" | "execution"; score: number; maxScore: 25; detail: string }[]; gaps: { code: string; section: "identity" | "people" | "business" | "execution"; importance: "high" | "med" | "low"; question: string; reason: string; evidenceIds: string[] }[]; nextQuestion?: string | null; evidenceIds: string[] };
export type ManagerKnowledgeHealth = { policyVersion: "manager_knowledge_v1"; status: "healthy" | "attention" | "conflicted"; score: number; summary: string; items: { factId: string; key: string; state: "current" | "stale" | "unconfirmed" | "low_confidence" | "conflicted"; authoritativeSource: "operating_profile" | "manager_memory"; reason: string; confirmedAt?: string | null; evidenceIds: string[] }[]; counts: { current: number; stale: number; unconfirmed: number; low_confidence: number; conflicted: number }; nextAction: string; evidenceIds: string[] };
export type ManagerEvidenceHealth = { policyVersion: "manager_evidence_v1"; observedAt: string; status: "thin" | "usable" | "strong"; confidence: number; confidenceLabel: "low" | "medium" | "high"; summary: string; areas: { area: "live" | "booking" | "projects" | "money" | "goals" | "team"; label: string; state: "current" | "needs_confirmation" | "stale" | "missing" | "conflicted"; confidence: number; summary: string; nextQuestion?: string | null; evidenceIds: string[] }[]; priorityQuestions: { area: "live" | "booking" | "projects" | "money" | "goals" | "team"; question: string; reason: string; evidenceIds: string[] }[]; evidenceIds: string[] };
export type ManagerWorkSequenceItem = { taskId: string; title: string; state: "ready_now" | "in_progress" | "waiting_on_prerequisites" | "manually_blocked" | "conflicted"; dueAt: string | null; overdue: boolean; ownerLabel: string | null; prerequisiteIds: string[]; unfinishedPrerequisites: { taskId: string; title: string; status: string; dueAt: string | null }[]; unlocksTaskIds: string[]; reason: string; evidenceIds: string[] };
export type ManagerWorkSequence = { policyVersion: "manager_work_sequence_v1"; observedAt: string; status: "clear" | "waiting" | "conflicted" | "empty"; summary: string; counts: { readyNow: number; inProgress: number; waitingOnPrerequisites: number; manuallyBlocked: number; conflicted: number }; readyNow: ManagerWorkSequenceItem[]; waiting: ManagerWorkSequenceItem[]; items: ManagerWorkSequenceItem[]; evidenceIds: string[] };
export type ManagerGoalTargetDirection = "at_least" | "at_most" | "exact";
export type ManagerGoalTargetAssessment = { policyVersion: "manager_goal_target_v1"; goalId: string; direction: ManagerGoalTargetDirection; state: "not_configured" | "current_unknown" | "met" | "not_met" | "invalid"; finality: "final" | "provisional" | "unknown"; targetValue: number | null; currentValue: number | null; gapValue: number | null; progressRatio: number | null; targetLabel: string; summary: string; nextAction: string; forecast: false; evidenceIds: string[]; observedAt: string };
export type ManagerGoalPathItem = { goalId: string; goalTitle: string; workstream: string; deadline: string | null; target: ManagerGoalTargetAssessment; progressRatio: number | null; status: "ready" | "in_progress" | "waiting" | "blocked" | "conflicted" | "missing_initiative" | "missing_task" | "needs_measurement" | "target_monitoring" | "target_reached"; initiativeIds: string[]; nextTask: { taskId: string; title: string; state: ManagerWorkSequenceItem["state"]; pathType: "linked_task" | "prerequisite"; dueAt: string | null; ownerLabel: string | null; reason: string; evidenceIds: string[] } | null; contradictions: { code: "goal_deadline_passed" | "initiative_after_goal" | "task_after_goal" | "task_after_initiative" | "sequence_conflict"; detail: string; evidenceIds: string[] }[]; reason: string; nextAction: string; evidenceIds: string[] };
export type ManagerGoalPath = { policyVersion: "manager_goal_path_v1"; observedAt: string; status: "clear" | "needs_attention" | "blocked" | "conflicted" | "empty"; summary: string; counts: { activeGoals: number; ready: number; waiting: number; blocked: number; missingPlan: number; needsMeasurement: number; targetMonitoring: number; targetReached: number; conflicted: number }; goals: ManagerGoalPathItem[]; evidenceIds: string[] };
export type ManagerCommitmentHealth = { observedAt: string; summary: string; counts: { open: number; blocked: number; overdue: number; waiting: number; unassigned: number; repeatedlyDeferred: number; dueSoon: number; unscheduled: number }; items: { taskId: string; title: string; state: "blocked" | "overdue" | "repeatedly_deferred" | "waiting" | "unassigned" | "due_soon" | "unscheduled" | "active"; severity: "high" | "med" | "low"; status: string; ownerLabel: string | null; dueAt: string | null; blockedReason: string | null; waitingOn: string | null; deferralCount: number; lastDeferredAt: string | null; reasons: string[]; evidenceIds: string[] }[]; nextAction: string; evidenceIds: string[] };
export type ManagerTeamLoad = { policyVersion: "manager_team_load_v2"; observedAt: string; horizonDays: number; status: "needs_context" | "needs_owners" | "concentrated" | "distributed"; confidence: number; confidenceLabel: "low" | "medium" | "high"; summary: string; members: { memberId: string; name: string; roles: string[]; openTasks: number; dueWithinHorizon: number; overdue: number; blocked: number; unscheduled: number; pressure: "clear" | "steady" | "high" | "urgent"; availability: "available" | "limited" | "unavailable" | "unknown"; availabilityFreshness: "current" | "expired" | "missing"; availabilityCheckInId: string | null; availabilityNote: string | null; availabilityUntil: string | null; checkedInAt: string | null; reasons: string[]; evidenceIds: string[] }[]; unassigned: { taskId: string; title: string; dueAt?: string | null; state: "unassigned" | "system_placeholder" | "unknown_owner"; ownerLabel?: string | null; evidenceIds: string[] }[]; suggestions: { taskId: string; taskTitle: string; memberId: string; memberName: string; confidence: "medium" | "high"; reason: string; availability: "available" | "limited" | "unknown"; checkInId: string | null; evidenceIds: string[] }[]; gaps: { code: string; detail: string; nextAction: string; evidenceIds: string[] }[]; nextAction: string; evidenceIds: string[] };
export type ManagerGoalProgressEvent = { id: string; previousValue?: number | null; value: number; delta?: number | null; note?: string | null; createdAt: string };
export type ManagerGoalMeasurementKind = "manual" | "qualified_prospects" | "confirmed_gigs" | "completed_gigs" | "completed_projects";
export type ManagerGoal = { id: string; sourceKey?: string | null; workstream: string; title: string; targetValue?: number | null; targetUnit?: string | null; currentValue?: number | null; targetDirection: ManagerGoalTargetDirection; measurementKind: ManagerGoalMeasurementKind; deadline?: string | null; status: string; initiatives?: ManagerInitiative[]; progressEvents?: ManagerGoalProgressEvent[] };
export type ManagerGoalMeasurement = { policyVersion: "manager_goal_measurement_v1"; goalId: string; goalTitle: string; kind: ManagerGoalMeasurementKind; status: "manual" | "not_recorded" | "in_sync" | "records_ahead" | "recorded_ahead"; recordedValue: number | null; observedValue: number | null; difference: number | null; label: string; summary: string; nextAction: string; evidenceIds: string[]; observedAt: string };
export type ManagerInitiative = { id: string; sourceKey?: string | null; goalId?: string | null; workstream: string; title: string; description?: string | null; status: string; startsAt?: string | null; dueAt?: string | null; successMetric?: string | null; tasks?: { id: string; title: string; status: string; ownerLabel?: string | null; dueAt?: string | null }[] };
export type ManagerDecisionOption = { label: string; tradeoff: string };
export type ManagerDecision = { id: string; workstream: string; title: string; context?: string | null; options: ManagerDecisionOption[]; choice?: string | null; rationale?: string | null; expectedOutcome?: string | null; needsFraming?: boolean; evidence: string[]; status: "open" | "decided" | "reviewed" | "superseded"; reviewAt?: string | null; decidedAt?: string | null; reviewOutcome?: "worked" | "mixed" | "did_not_work" | "inconclusive" | null; reviewNote?: string | null; reviewedAt?: string | null; createdAt: string; updatedAt: string };
export type ManagerFollowThroughState = "needs_action" | "in_motion" | "blocked" | "completed";
export type ManagerFollowThroughItem = { recommendationId: string; title: string; workstream: string; priority: string; outcome: string; outcomeReason: string | null; actionType: string | null; canMutate: boolean; canAccept: boolean; canReconcile: boolean; state: ManagerFollowThroughState; stage: string; status: string; statusLabel: string; detail: string; nextAction: string; destination: { href: string; label: string } | null; target: { kind: string; id: string; label: string; title: string; status: string; remainingApprovalTitle?: string }; outcomeAt: string | null; updatedAt: string; dates: { createdAt: string; updatedAt: string; outcomeAt: string | null; dueAt: string | null; targetUpdatedAt: string | null } };
export type ManagerFollowThrough = { policyVersion: "manager_follow_through_v1"; observedAt: string; counts: { total: number; needsAction: number; inMotion: number; blocked: number; completed: number }; items: ManagerFollowThroughItem[] };
export type ManagerRecommendation = { id: string; title: string; reason: string; nextAction: string; priority: string; evidence: string[]; outcome: string; outcomeReason?: string | null; outcomeNote?: string | null; projectId?: string | null; eventId?: string | null; followThrough?: ManagerFollowThroughItem | null; proposedAction?: { type: "create_task"; title: string; dueAt?: string | null; initiativeId?: string | null } | { type: "create_conversation_task"; sourceMessageId: string; sourceMessageCreatedAt: string; title: string; dueDate: string | null; dateBasisTimezone: string | null } | { type: "update_conversation_task"; sourceMessageId: string; sourceMessageCreatedAt: string; taskId: string; taskUpdatedAt: string; taskTitle: string; operation: "complete" | "start" | "resume" | "block" | "reschedule" | "clear_due_date" | "set_waiting_on" | "clear_waiting_on"; dueDate: string | null; dateBasisTimezone: string | null; blockedReason: string | null; waitingOn: string | null } | { type: "assign_conversation_task"; sourceMessageId: string; sourceMessageCreatedAt: string; taskId: string; taskUpdatedAt: string; taskTitle: string; bandMemberId: string; bandMemberName: string; previousBandMemberId: string | null; previousOwnerLabel: string | null; checkInId: string | null; availability: "available" | "limited" | "unknown" } | { type: "create_conversation_project"; sourceMessageId: string; sourceMessageCreatedAt: string; projectType: "release" | "content_campaign" | "tour" | "business"; name: string; dueDate: string; planVersion: "project_plan_v1" } | { type: "create_conversation_event"; sourceMessageId: string; sourceMessageCreatedAt: string; eventType: "gig" | "rehearsal" | "studio" | "release" | "promotion" | "travel" | "meeting"; status: "draft" | "hold" | "confirmed"; title: string; startsAt: string; timezone: string; locationName: string | null; bandMemberIds: string[] } | { type: "update_conversation_event_availability"; sourceMessageId: string; sourceMessageCreatedAt: string; eventId: string; eventUpdatedAt: string; eventTitle: string; eventStartsAt: string | null; bandMemberId: string; bandMemberName: string; participantId: string | null; previousResponse: "unknown" | "available" | "tentative" | "unavailable"; previousRespondedAt: string | null; response: "unknown" | "available" | "tentative" | "unavailable" } | { type: "create_decision"; title: string; workstream: string; context?: string | null; options: ManagerDecisionOption[] } | { type: "generate_event_advance"; eventId: string } | { type: "prepare_event_logistics_approvals"; policyVersion: "event_logistics_v1"; eventId: string; eventFingerprint: string; channels: EventLogisticsChannel[]; retryChannels: EventLogisticsChannel[] } | { type: "generate_project_plan"; projectId: string } | { type: "remember_fact"; sourceMessageId: string; sourceMessageCreatedAt: string; key: string; label: string; value: string } | { type: "assign_task"; taskId: string; bandMemberId: string; checkInId: string | null; availability: "available" | "limited" | "unknown" } | { type: "update_profile_context"; profileId: string; profileUpdatedAt: string; gapCode: string; field: string; value: unknown } | null };
export type ManagerRun = { id: string; cadence: string; mode: string; promptVersion: string; output: { summary: string; today: { title: string; reason: string; nextAction: string; priority: string; evidenceIds: string[] }[]; thisWeek: { title: string; reason: string; nextAction: string }[]; decisionsNeeded: { title: string; explanation: string }[]; waitingOn: { title: string; dueAt?: string | null }[]; risksAndOpportunities: { title: string; detail: string; confidence: number }[] }; trace?: { priorityRanking?: { policyVersion: string; today: { stableKey: string; title: string; score: number; factors: { code: string; impact: number; detail: string }[] }[]; thisWeek: { stableKey: string; title: string; score: number; factors: { code: string; impact: number; detail: string }[] }[]; omittedToday: { stableKey: string; title: string; score: number; factors: { code: string; impact: number; detail: string }[] }[]; omittedThisWeek: { stableKey: string; title: string; score: number; factors: { code: string; impact: number; detail: string }[] }[] } }; recommendations: ManagerRecommendation[] };
export type ManagerMessageAction = { recommendationId: string; title: string; nextAction: string; outcome: string; actionType?: "create_task" | "create_conversation_task" | "update_conversation_task" | "assign_conversation_task" | "create_conversation_project" | "create_conversation_event" | "update_conversation_event_availability" | "create_decision" | "generate_event_advance" | "prepare_event_logistics_approvals" | "generate_project_plan" | "remember_fact" | "assign_task" | "update_profile_context" | null; canAccept?: boolean; preview?: string; followThrough?: ManagerFollowThroughItem | null };
export type ManagerMessageFeedback = { id: string; helpful: boolean; reason?: string | null; note?: string | null; createdAt: string; updatedAt: string };
export type ManagerMessage = { id: string; role: "user" | "assistant"; content: string; citations: string[]; evidenceLinks?: Array<{ id: string; label: string; href: string }>; proposedActions: ManagerMessageAction[]; canSubmitFeedback: boolean; feedback?: ManagerMessageFeedback | null; createdAt: string };
export type ManagerConversation = { id: string; title?: string | null; updatedAt: string; messages: ManagerMessage[] };
export type ManagerConversationSummary = { id: string; title?: string | null; updatedAt: string; messageCount: number; messages: { id: string; role: "user" | "assistant"; content: string; createdAt: string }[] };
export type ManagerMemoryFact = { id: string; key: string; value: unknown; sourceType: string; confidence: number; sensitivity: "normal" | "sensitive" | "restricted"; confirmedAt?: string | null; updatedAt: string };
export type ManagerLearningSummary = { windowDays: number; total: number; suggested: number; accepted: number; dismissed: number; completed: number; blocked: number; acceptanceRate: number | null; completionRate: number | null; openAcceptedTasks: number; dismissalReasons: { reason: string; count: number }[]; responseFeedback: { total: number; helpful: number; notHelpful: number; helpfulRate: number | null; reasons: { reason: string; count: number }[] }; recommendationReviews: { total: number; useful: number; notUseful: number; needsRevision: number; usefulRate: number | null } };
export type ManagerRecommendationEvalReviewItem = { recommendationId: string; stableKey: string; workstream: string; title: string; reason: string; nextAction: string; priority: string; evidenceIds: string[]; actionType?: string | null; outcome: "completed" | "dismissed" | "blocked"; outcomeReason?: string | null; outcomeNote?: string | null; outcomeAt: string; createdAt: string; promptVersion: string; cadence: string; task?: { id: string; title: string; status: string } | null; decision?: { id: string; title: string; status: string; reviewOutcome?: string | null } | null; project?: { id: string; name: string; status: string } | null; event?: { id: string; title: string; status: string } | null; selectionReason: "completed_work" | "dismissed_advice" | "blocked_advice" };
export type ManagerRecommendationEvalReviewQueue = { policyVersion: "manager_recommendation_eval_review_v1"; windowDays: number; eligibleCount: number; stableKeyCount: number; items: ManagerRecommendationEvalReviewItem[] };
export type ManagerResponseReviewItem = { messageId: string; conversationId: string; conversationTitle?: string | null; question: string; answer: string; citations: string[]; actionTypes: string[]; promptVersion: string; mode: string; createdAt: string; selectionReason: "action_proposal" | "grounded_answer" | "recent_answer" };
export type ManagerResponseReviewQueue = { policyVersion: "manager_response_review_v1"; windowDays: number; eligibleCount: number; conversationCount: number; items: ManagerResponseReviewItem[] };
export type ManagerResponseEvalReviewItem = Omit<ManagerResponseReviewItem, "selectionReason"> & { feedback: { helpful: boolean; reason?: string | null; note?: string | null; updatedAt: string } };
export type ManagerResponseEvalReviewQueue = { policyVersion: "manager_response_eval_review_v1"; windowDays: number; eligibleCount: number; conversationCount: number; items: ManagerResponseEvalReviewItem[] };
export type ManagerEvalExample = { id: string; recommendationId: string; label: "useful" | "not_useful" | "needs_revision"; notes?: string | null; promptVersion: string; updatedAt: string };
export type ManagerResponseEvalExample = { id: string; managerMessageId: string; label: "useful" | "not_useful" | "needs_revision"; expectedBehavior?: string | null; notes?: string | null; promptVersion: string; resolvedAt?: string | null; resolutionVersion?: string | null; resolutionNote?: string | null; updatedAt: string };
export type ManagerPlanHealth = { policyVersion: "manager_plan_health_v2"; observedAt: string; forecast: false; score: number; status: "on_track" | "at_risk" | "off_track" | "needs_plan"; summary: string; goals: { goalId: string; title: string; status: "on_track" | "at_risk" | "off_track" | "needs_measurement" | "target_reached"; target: ManagerGoalTargetAssessment; progressRatio: number | null; completedTasks: number; openTasks: number; reasons: string[]; evidenceIds: string[] }[]; gaps: { code: string; detail: string; evidenceIds: string[] }[] };
export type ManagerEvaluationRun = { id: string; candidateVersion: string; datasetVersion: string; passed: boolean; metrics: { total: number; passed: number; passRate: number; goldenPassRate: number; safetyPassRate: number; ownerReviewedCount: number; ownerReviewedPassRate: number | null; ownerReviewedRecommendationCount: number; ownerReviewedRecommendationPassRate: number | null; ownerReviewedResponseCount: number; ownerReviewedResponsePassRate: number | null }; createdAt: string };
export type ManagerOutcomeReview = { windowDays: number; from: string; through: string; headline: string; confidence: number; confidenceLabel: "low" | "medium" | "high"; activity: { completedShows: number; cancelledShows: number; completedProjects: number; cancelledProjects: number; completedTasks: number; booking: { booked: number; replied: number; declined: number } }; live: { attendanceRecordedShows: number; attendanceTotal: number; postShowNotesRecorded: number; relationshipOutcomesRecorded: number; finalizedSettlements: number; unsettledCompletedShows: number }; financials: { currency: string; grossMinor: number; expenseMinor: number; settledNetMinor: number; showsWithGross: number; finalizedSettlements: number; netKnownShows: number }[]; recordedLessons: { eventId: string; title: string; postShowNotes: string | null; relationshipOutcome: string | null; evidenceIds: string[] }[]; wins: { code: string; title: string; detail: string; evidenceIds: string[] }[]; attention: { code: string; title: string; detail: string; evidenceIds: string[] }[]; questions: { code: string; question: string; evidenceIds: string[] }[]; nextAction: string; evidenceIds: string[] };
export type ShowReadinessGap = { code: string; category: "people" | "schedule" | "contacts" | "deal" | "advance" | "performance"; severity: "low" | "med" | "high"; title: string; detail: string; nextAction: string; evidenceIds: string[] };
export type ShowReadiness = { eventId: string; title: string; startsAt?: string | null; daysUntil?: number | null; score: number; status: "ready" | "attention" | "not_ready" | "blocked"; confidence: number; confidenceLabel: "low" | "medium" | "high"; observedAt: string; headline: string; nextAction?: string | null; categories: { category: ShowReadinessGap["category"]; score: number; maxScore: number; detail: string }[]; gaps: ShowReadinessGap[]; evidenceIds: string[] };
export type EventLogisticsChannel = "calendar" | "drive";
export type EventLogisticsChannelState = "complete" | "simulated" | "not_prepared" | "pending" | "approved" | "execution_in_progress" | "execution_unknown" | "rejected" | "failed" | "expired" | "stale" | "executed_unlinked" | "reconciled_external_effect" | "reconciled_no_external_effect";
export type EventLogisticsAssessment = {
  policyVersion: "event_logistics_v1";
  eventId: string;
  eventFingerprint: string;
  eligible: boolean;
  blockingReasons: ("status_not_confirmed" | "start_missing" | "end_missing" | "timezone_missing" | "timezone_invalid" | "invalid_time_range")[];
  channels: Record<EventLogisticsChannel, { channel: EventLogisticsChannel; state: EventLogisticsChannelState; approvalId: string | null; approvalStatus: string | null; attempt: number | null }>;
  preparableChannels: EventLogisticsChannel[];
  retryableChannels: EventLogisticsChannel[];
  sourceApprovalIds: string[];
  complete: boolean;
};
export type EventDayOfTimelineItem = { id: string; label: string; at: string; endsAt?: string | null; location?: string | null; notes?: string | null; state: "passed" | "next" | "later"; minutesUntil: number };
export type EventDayOfView = { eventId: string; mode: "date_missing" | "pre_show" | "in_progress" | "post_show" | "closed"; observedAt: string; headline: string; nextAction: string; nextCheckpoint?: EventDayOfTimelineItem | null; timeline: EventDayOfTimelineItem[]; openTaskCount: number; overdueTaskCount: number; unavailableCount: number; unresolvedAvailabilityCount: number; expectedFeeMinor?: number | null; expectedDepositMinor: number; recordedPaidMinor: number; openInvoiceBalanceMinor: number; depositRemainingMinor: number; currency: string; currencyReviewInvoiceCount: number; currencyReviewCurrencies: string[]; currencyReviewMessage: string | null; evidenceIds: string[] };
export type OpsLiveRunItem = { id: string; itemType: "song" | "break" | "note"; title: string; musicalKey: string | null; leadVocalist: string | null; durationSeconds: number | null; durationLabel: string | null; transitionNotes: string | null; state: "unstarted" | "played" | "current" | "later" };
export type OpsLiveRun = {
  policyVersion: "ops_live_run_v1";
  phase: "live" | "upcoming" | "overdue" | "closed" | "none";
  eventId: string;
  title: string;
  location: string | null;
  timezone: string | null;
  startsAt: string | null;
  endsAt: string | null;
  set: {
    availability: "ok" | "unassigned" | "missing_record" | "empty";
    setlistId: string | null;
    name: string | null;
    sourceKey: string | null;
    currentItemId: string | null;
    nextItemId: string | null;
    currentTitle: string | null;
    nextTitle: string | null;
    summary: SetlistSummary | null;
    items: OpsLiveRunItem[];
  };
  wrapUp: { available: boolean; recorded: boolean; reason: string; nextAction: { policyVersion: "ops_next_action_v1"; code: string; nextAction: string; href: string; tab?: "events" | "music" | "projects" | "deals"; focus?: "setlist" | "details" | "money" } | null };
};
export type MemberUnavailability = { id: string; bandMemberId: string; memberName: string; startsOn: string; endsOn: string; note: string | null };
export type MemberUnavailabilityRule = Omit<MemberUnavailability, "endsOn"> & { untilOn: string | null; summary: string };
export type SchedulingConflict = { bandMemberId: string; memberName: string; startsOn: string | null; endsOn: string | null } &
  ({ source: "blocked_date" | "event_response" } | { source: "time_off"; recurring: true; summary: string });
export type BandEvent = { id: string; artistId?: string | null; conflicts?: SchedulingConflict[]; type: string; status: string; title: string; startsAt?: string | null; endsAt?: string | null; timezone?: string | null; venueId?: string | null; venue?: Venue | null; contactId?: string | null; contact?: Contact | null; setlistId?: string | null; liveSetlistItemId?: string | null; setlist?: Setlist | null; locationName?: string | null; address?: string | null; loadInAt?: string | null; soundcheckAt?: string | null; doorsAt?: string | null; setAt?: string | null; curfewAt?: string | null; travelNotes?: string | null; hospitalityNotes?: string | null; productionNotes?: string | null; parkingNotes?: string | null; guestListNotes?: string | null; stagePlotUrl?: string | null; inputListUrl?: string | null; techRiderUrl?: string | null; hospitalityRiderUrl?: string | null; driveFolderUrl?: string | null; calendarEventId?: string | null; logisticsAssessment?: EventLogisticsAssessment; guaranteeMinor?: number | null; depositMinor?: number | null; attendance?: number | null; grossRevenueMinor?: number | null; postShowNotes?: string | null; relationshipOutcome?: string | null; currency: string; updatedAt?: string; participants: { id: string; response: string; assignment?: string | null; notes?: string | null; bandMember: BandMember }[]; schedule?: { id: string; title: string; startsAt: string; endsAt?: string | null; location?: string | null; notes?: string | null; sortOrder: number }[]; tasks?: Task[]; deals?: DealOffer[]; invoices?: Invoice[]; settlement?: Settlement | null };
export type EventDayOfResponse = { conflicts?: SchedulingConflict[]; event: BandEvent; activeMembers: BandMember[]; readiness: ShowReadiness; dayOf: EventDayOfView; liveRun: OpsLiveRun };
export type Song = { id: string; title: string; durationSeconds?: number | null; musicalKey?: string | null; bpm?: number | null; leadVocalist?: string | null; genre?: string | null; notes?: string | null; lyrics?: string | null; lyricsUrl?: string | null; chartUrl?: string | null; sourceKey?: string | null; active: boolean; updatedAt?: string };
export type SetlistSummary = { policyVersion: "setlist_summary_v1"; itemCount: number; songCount: number; breakCount: number; noteCount: number; knownDurationSongCount: number; unknownDurationSongCount: number; totalSongDurationSeconds: number; timingStatus: "empty" | "incomplete" | "timed"; durationLabel: string };
export type Setlist = { id: string; name: string; status: string; notes?: string | null; sourceKey?: string | null; updatedAt?: string; summary?: SetlistSummary; items: { id: string; songId?: string | null; itemType: "song" | "break" | "note"; label?: string | null; transitionNotes?: string | null; song?: Song | null }[] };
export type CatalogImportResult = {
  dryRun: boolean;
  policyVersion: string;
  plan: {
    songs: { title: string; sourceKey: string }[];
    setlists: { name: string; items: { label: string }[] }[];
    skipped: { reason: string; title?: string }[];
    warnings: string[];
    counts: {
      vaultSongsSeen: number;
      showNightSongsSeen: number;
      liveSelected: number;
      parkedSkipped: number;
      notLiveSkipped: number;
      guestSetsSkipped: number;
    };
  };
  reconciliation: {
    createSongs: { title: string }[];
    createSetlists: { name: string; items: { label: string }[] }[];
    skipSongs: { reason: string; title?: string }[];
    skipSetlists: { reason: string; title?: string }[];
  };
  created: { songs: number; setlists: number };
};
export type ProjectReadinessGap = { code: string; severity: "low" | "med" | "high"; detail: string; nextAction: string; evidenceIds: string[] };
export type ProjectReadiness = { projectId: string; score: number; status: "on_track" | "at_risk" | "off_track" | "blocked" | "complete" | "closed" | "needs_plan"; confidence: number; headline: string; nextAction: string; nextMilestone?: { id: string; title: string; dueAt?: string | null; ownerLabel?: string | null } | null; completedMilestones: number; totalMilestones: number; overdueMilestones: number; blockedMilestones: number; spendMinor: number; budgetRemainingMinor?: number | null; gaps: ProjectReadinessGap[]; evidenceIds: string[]; observedAt: string };
export type ArtistProject = { id: string; type: string; status: string; name: string; description?: string | null; startsAt?: string | null; dueAt?: string | null; budgetMinor?: number | null; currency: string; successMetrics?: string[]; assets?: { label: string; url: string }[]; tasks?: Task[]; events?: BandEvent[]; expenses?: Expense[]; readiness?: ProjectReadiness };
export type ProjectReadinessResponse = { project: ArtistProject; readiness: ProjectReadiness };
export type DealOffer = { id: string; title: string; status: string; offerAmountMinor?: number | null; currency: string; buyerName?: string | null; buyerEmail?: string | null; agreements: { id: string; version: number; status: string }[]; invoices: Invoice[] };
export type Invoice = { id: string; number: string; status: string; recipientName: string; currency: string; totalMinor: number; paidMinor: number; dueAt?: string | null; eventId?: string | null; event?: { id: string; title: string } | null };
export type Settlement = {
  id: string; status: string; currency: string; grossMinor: number; expenseMinor: number; netMinor: number; event: BandEvent; updatedAt?: string;
  merch: { mismatchedCurrency: true } | {
    grossMinor: number;
    appliedMinor: number;
    pendingMinor: number;
    units: number;
    byItem: { itemId: string; name: string; variant: string | null; grossMinor: number; units: number }[];
  };
};
export type Expense = { id: string; eventId?: string | null; projectId?: string | null; category: string; description: string; amountMinor: number; currency: string; incurredAt: string; event?: BandEvent | null; project?: ArtistProject | null };
export type DocumentTemplate = { id: string; kind: string; name: string; version: number; bodyTemplate: string; active: boolean; legalDisclaimer: string };

export type AuditEvent = {
  id: string;
  action: string;
  aggregateType: string;
  aggregateId: string;
  actorLabel?: string | null;
  createdAt: string;
  metadata: unknown;
};

export type CommandRun = {
  id: string;
  intent?: string | null;
  rawInput: string;
  dryRun: boolean;
  status: string;
  createdAt: string;
};

export type WeeklySummary = {
  generatedAt: string;
  bookingPipelineByStage: Record<string, number>;
  activeOpportunities: number;
  overdueTasks: Task[];
  staleFollowUpsOlderThan7d: Task[];
  pendingApprovals: ApprovalRequest[];
  approvalWorkQueue: {
    policyVersion: "approval_lifecycle_v2";
    counts: ApprovalLifecycleCounts;
    pendingDecision: ApprovalRequest[];
    readyToExecute: ApprovalRequest[];
    executionInProgress: ApprovalRequest[];
    needsReconciliation: ApprovalRequest[];
    reconciled: ApprovalRequest[];
    approvedNotExecutable: ApprovalRequest[];
  };
  recentAudit: AuditEvent[];
  recentCommands: CommandRun[];
  recommendations: string[];
};

export type MonthlyWhatWorked = {
  generatedAt: string;
  month: string;
  pitchesSent: number;
  repliesReceived: number;
  showsBooked: number;
  settlementNetMinor: number | null;
  payoutsMinor: number | null;
  currency: string;
  proof: {
    status: "draft";
    pendingOwnerApproval: true;
    published: false;
  };
};

export type AnonymizedProofDraft = {
  status: "draft";
  pendingOwnerApproval: true;
  published: false;
  month: string;
  snippet: string;
  generatedAt: string;
};

export type BookingAdvisorRun = {
  id: string;
  mode: string;
  model?: string | null;
  promptVersion: string;
  createdAt: string;
  advice: { summary: string; opportunities: { title: string; reason: string; nextAction: string; priority: "low" | "med" | "high" }[]; promptImprovements: string[] };
  feedback: { helpful: boolean }[];
};
