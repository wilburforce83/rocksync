import type { SyncPlan } from "../shared/types";

export function isSafeAutomaticAddPlan(plan: SyncPlan): boolean {
  return (
    !plan.blocked &&
    plan.operations.length > 0 &&
    plan.operations.every(
      (operation) =>
        operation.direction === "outbound" &&
        operation.action === "add" &&
        operation.requiresApproval &&
        operation.sourceSha256 !== undefined,
    )
  );
}
