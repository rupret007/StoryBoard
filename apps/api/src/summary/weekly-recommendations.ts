import type { ApprovalAttention } from "../operational-intelligence/approval-attention";
import { plural } from "../operational-intelligence/plural";

export function weeklyRecommendations(counts: ApprovalAttention, overdueCount: number, activePipe: number) {
  const recommendations: string[] = [];
  if (counts.needsReconciliation > 0) {
    recommendations.push(
      `${counts.needsReconciliation} approval outcome(s) need reconciliation. Check the provider before preparing a replacement; never retry an uncertain outside write blindly.`
    );
  }
  if (counts.readyToExecute > 0) {
    recommendations.push(
      `${counts.readyToExecute} approved request(s) are ready for the separate execution step.`
    );
  }
  if (counts.pendingDecision > 0) {
    recommendations.push(
      `You have ${counts.pendingDecision} approval decision(s) waiting. Review them before any outbound work is authorized.`
    );
  }
  if (counts.approvedNotExecutable > 0) {
    recommendations.push(
      `${counts.approvedNotExecutable} approved request(s) have no executable BandDuder action. Review their status rather than assuming the work ran.`
    );
  }
  if (overdueCount > 0) {
    recommendations.push(
      `${plural(overdueCount, "task")} ${overdueCount === 1 ? "is" : "are"} past due - prioritize follow-ups.`
    );
  }
  if (activePipe < 3) {
    recommendations.push(
      "Active pipeline is thin - add targets or outreach for new opportunities."
    );
  }
  return recommendations;
}
