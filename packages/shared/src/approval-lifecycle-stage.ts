export type ApprovalLifecycleStage =
  | "pending_decision"
  | "approved_ready"
  | "execution_in_progress"
  | "execution_unknown"
  | "failed_needs_reconciliation"
  | "reconciled_external_effect"
  | "reconciled_no_external_effect"
  | "approved_not_executable";

