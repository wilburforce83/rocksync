import { comparePath } from "./compare";
import { calculateCapacity } from "./capacity";
import type {
  CapacityResult,
  CapacitySnapshot,
  ComparisonResult,
  FileEvidence,
  ManagedEntry,
  PlanOperation,
  SelectionRule,
} from "../shared/types";
import { selectionLookup } from "./selection";

export interface PlannerInput {
  library: Map<string, FileEvidence>;
  device: Map<string, FileEvidence>;
  baseline: Map<string, FileEvidence>;
  managed: Set<string>;
  rules: SelectionRule[];
  playlistTracks?: ReadonlySet<string>;
  capacity?: CapacitySnapshot;
  importApproved?: Set<string>;
  removalApproved?: Set<string>;
  /** In an automatic check, leave existing managed pairs out of content comparison. */
  automatic?: ReadonlyMap<string, ManagedEntry>;
  /** Compare just the requested files, keeping possible path aliases in the collision check. */
  removalScope?: ReadonlySet<string>;
  /** Neither end of a deferred folder move is a new file or an import. */
  deferredFolders?: ReadonlySet<string>;
}

export interface PlanResult {
  comparisons: ComparisonResult[];
  operations: PlanOperation[];
  capacity?: CapacityResult;
  blocked: boolean;
  blockReasons: string[];
}

function collisionKey(relativePath: string): string {
  return relativePath.normalize("NFC").toLowerCase();
}

export function isDeferred(relativePath: string, folders?: ReadonlySet<string>) {
  if (!folders?.size) return false;
  const file = collisionKey(relativePath);
  for (let end = file.length; end > 0; end = file.lastIndexOf("/", end - 1)) {
    if (folders.has(file.slice(0, end))) return true;
  }
  return false;
}

export function buildPlan(input: PlannerInput): PlanResult {
  const paths = new Set([
    ...input.library.keys(),
    ...input.device.keys(),
    ...input.baseline.keys(),
  ]);
  const comparisons: ComparisonResult[] = [];
  const operations: PlanOperation[] = [];
  const blockReasons: string[] = [];
  const collisionGroups = new Map<string, string[]>();
  for (const relativePath of input.library.keys()) {
    const key = collisionKey(relativePath);
    collisionGroups.set(key, [...(collisionGroups.get(key) ?? []), relativePath]);
  }
  for (const relativePath of input.device.keys()) {
    const key = collisionKey(relativePath);
    if (!collisionGroups.get(key)?.includes(relativePath))
      collisionGroups.set(key, [...(collisionGroups.get(key) ?? []), relativePath]);
  }
  for (const relativePath of input.baseline.keys()) {
    const key = collisionKey(relativePath);
    if (!collisionGroups.get(key)?.includes(relativePath))
      collisionGroups.set(key, [...(collisionGroups.get(key) ?? []), relativePath]);
  }
  const scopeKeys = input.removalScope && new Set([...input.removalScope].map(collisionKey));
  for (const [key, relativePaths] of collisionGroups) {
    if (scopeKeys && !scopeKeys.has(key)) continue;
    const uniquePaths = [...new Set(relativePaths)];
    if (uniquePaths.length > 1) {
      blockReasons.push(
        `Potential case or Unicode filename collision: ${uniquePaths.sort().join(", ")}.`,
      );
    }
  }
  const isSelected = selectionLookup(input.rules);
  for (const relativePath of [...paths].sort()) {
    if (input.removalScope && !input.removalScope.has(relativePath)) continue;
    if (isDeferred(relativePath, input.deferredFolders)) continue;
    const selected =
      !input.removalScope &&
      (isSelected(relativePath) || !!input.playlistTracks?.has(relativePath));
    if (input.automatic) {
      const library = input.library.get(relativePath);
      const device = input.device.get(relativePath);
      const previous = input.automatic.get(relativePath);
      // Only brand new selected paths are candidates. An occupied path can
      // never be verified, adopted, overwritten or removed by this check.
      if (
        device ||
        previous ||
        input.managed.has(relativePath) ||
        input.baseline.has(relativePath)
      ) {
        if (!selected && !device && library) continue;
        if (
          !selected ||
          !library ||
          !device ||
          !previous ||
          library.status !== "complete" ||
          device.status !== "complete" ||
          previous.sourceSha256 !== previous.deviceSha256 ||
          previous.bytes !== device.bytes ||
          previous.bytes !== library.bytes ||
          (previous.sourceVersion && previous.sourceVersion !== library.version) ||
          (previous.deviceVersion && previous.deviceVersion !== device.version)
        ) {
          blockReasons.push(`Check “${relativePath}” in Review changes before copying new files.`);
        }
        continue;
      }
    }
    const comparison = comparePath(relativePath, {
      library: input.library.get(relativePath),
      device: input.device.get(relativePath),
      baseline: input.baseline.get(relativePath),
      selected,
      managed: input.managed.has(relativePath),
      importApproved: input.importApproved?.has(relativePath),
      removalApproved: input.removalApproved?.has(relativePath),
    });
    comparisons.push(comparison);
    const bytes = comparison.bytes;
    const id = `${comparison.status}:${relativePath}`;
    if (comparison.status === "add" || comparison.status === "restore") {
      operations.push({
        id,
        relativePath,
        direction: "outbound",
        action: comparison.status,
        reason: comparison.reason,
        bytes,
        requiresApproval: true,
      });
    } else if (comparison.status === "update") {
      operations.push({
        id,
        relativePath,
        direction: "outbound",
        action: "update",
        reason: comparison.reason,
        bytes,
        requiresApproval: true,
      });
    } else if (comparison.status === "adopt" && input.importApproved?.has(relativePath)) {
      operations.push({
        id,
        relativePath,
        direction: "device",
        action: "adopt",
        reason: comparison.reason,
        bytes,
        requiresApproval: true,
        approved: true,
      });
    } else if (comparison.status === "remove" && input.removalApproved?.has(relativePath)) {
      operations.push({
        id,
        relativePath,
        direction: "device",
        action: "remove",
        reason: comparison.reason,
        bytes,
        requiresApproval: true,
        approved: true,
      });
    } else if (comparison.status === "device-only" && input.importApproved?.has(relativePath)) {
      operations.push({
        id,
        relativePath,
        direction: "inbound",
        action: "import",
        reason: "Explicitly approved device-only import.",
        bytes,
        requiresApproval: true,
        approved: true,
      });
    }
    if (
      comparison.status === "unknown" ||
      comparison.status === "conflict" ||
      comparison.status === "collision" ||
      comparison.status === "library-missing"
    ) {
      blockReasons.push(`${relativePath}: ${comparison.reason}`);
    }
  }
  const capacity = input.capacity ? calculateCapacity(input.capacity, operations) : undefined;
  if (capacity && !capacity.fits) blockReasons.push(capacity.reason ?? "Capacity check failed.");
  return { comparisons, operations, capacity, blocked: blockReasons.length > 0, blockReasons };
}
