import type { PlanOperation, SyncPlan } from "../shared/types";
import type { TriState } from "../domain/selection";

export function initialReviewSelection(plan: SyncPlan, imports: ReadonlyMap<string, TriState>) {
  const selected = new Set<string>();
  if (!plan.blocked) {
    for (const op of plan.operations) {
      if (op.unavailable) continue;
      if (
        (op.action === "add" && op.direction === "outbound") ||
        (op.action === "remove" && op.direction === "device" && !op.sourceMissing) ||
        (op.action === "import" && imports.get(op.relativePath) === "checked")
      )
        selected.add(op.id);
    }
  }
  return selected;
}

// Every branch belongs to exactly one action. Keep the original operation IDs
// so a folder toggle always includes its collapsed descendants and nothing else.
export function groupReview(operations: PlanOperation[]) {
  const groups = new Map<PlanOperation["action"], PlanOperation[]>();
  for (const op of operations) {
    const group = groups.get(op.action);
    if (group) group.push(op);
    else groups.set(op.action, [op]);
  }
  return groups;
}

export function reviewLevel(operations: PlanOperation[], prefix: string) {
  const folders = new Map<string, PlanOperation[]>();
  const files: PlanOperation[] = [];
  for (const op of operations) {
    const slash = op.relativePath.indexOf("/", prefix.length);
    if (slash < 0) files.push(op);
    else {
      const path = op.relativePath.slice(0, slash + 1);
      const folder = folders.get(path);
      if (folder) folder.push(op);
      else folders.set(path, [op]);
    }
  }
  return { folders, files };
}

export function reviewTotals(operations: PlanOperation[], selected: ReadonlySet<string>) {
  let available = 0,
    count = 0,
    bytes = 0n,
    selectedBytes = 0n;
  for (const op of operations) {
    if (op.unavailable) continue;
    available++;
    bytes += op.bytes;
    if (selected.has(op.id)) {
      count++;
      selectedBytes += op.bytes;
    }
  }
  return { available, count, bytes, selectedBytes };
}

export function setReviewSelection(
  current: ReadonlySet<string>,
  operations: PlanOperation[],
  include: boolean,
  allOperations: PlanOperation[] = operations,
) {
  const next = new Set(current);
  if (!include) {
    for (const op of operations) next.delete(op.id);
    return next;
  }
  const groups = new Set(
    operations
      .filter((op) => !op.unavailable && op.resolutionGroup)
      .map((op) => op.resolutionGroup!),
  );
  for (const op of allOperations)
    if (op.resolutionGroup && groups.has(op.resolutionGroup)) next.delete(op.id);
  const chosen = new Set<string>();
  for (const op of operations) {
    if (op.unavailable) continue;
    if (op.resolutionGroup) {
      if (chosen.has(op.resolutionGroup)) continue;
      chosen.add(op.resolutionGroup);
    }
    next.add(op.id);
  }
  return next;
}
