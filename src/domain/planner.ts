import { comparePath } from "./compare";
import { matchesInventory } from "./inventory";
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
import { pathIdentity, selectionLookup } from "./selection";

export interface PlannerInput {
  library: Map<string, FileEvidence>;
  device: Map<string, FileEvidence>;
  baseline: Map<string, FileEvidence>;
  managed: Set<string>;
  /** Device-only paths the user explicitly chose to retain unmanaged. */
  unmanaged?: ReadonlySet<string>;
  rules: SelectionRule[];
  playlistTracks?: ReadonlySet<string>;
  capacity?: CapacitySnapshot;
  importApproved?: Set<string>;
  removalApproved?: Set<string>;
  /** In an automatic check, leave existing managed pairs out of content comparison. */
  automatic?: ReadonlyMap<string, ManagedEntry>;
  libraryKey?: string;
  /** Only previously managed, selected pairs with unchanged inventory details. */
  inventoryOnly?: ReadonlySet<string>;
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
  return pathIdentity(relativePath).toLowerCase();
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
  const comparisons: ComparisonResult[] = [];
  const operations: PlanOperation[] = [];
  const blockReasons: string[] = [];
  type Side = "library" | "device" | "baseline";
  type PathEvidence = { raw: string; evidence: FileEvidence };
  type LogicalPath = {
    identity: string;
    library?: PathEvidence;
    device?: PathEvidence;
    baseline?: PathEvidence;
  };
  const logical = new Map<string, LogicalPath>();
  const collisionGroups = new Map<string, Array<{ identity: string; raw: string; side: Side }>>();
  const addEvidence = (side: Side, files: Map<string, FileEvidence>) => {
    for (const [raw, evidence] of files) {
      const identity = pathIdentity(raw);
      const current = logical.get(identity) ?? { identity };
      const existing = current[side];
      if (existing && existing.raw !== raw) {
        blockReasons.push(`Potential case or Unicode filename collision: ${existing.raw}, ${raw}.`);
      } else {
        current[side] = { raw, evidence };
      }
      logical.set(identity, current);
      const key = collisionKey(raw);
      const group = collisionGroups.get(key) ?? [];
      if (!group.some((item) => item.identity === identity && item.side === side))
        group.push({ identity, raw, side });
      collisionGroups.set(key, group);
    }
  };
  addEvidence("library", input.library);
  addEvidence("device", input.device);
  addEvidence("baseline", input.baseline);
  const scopeIdentities = input.removalScope && new Set([...input.removalScope].map(pathIdentity));
  for (const entries of collisionGroups.values()) {
    if (scopeIdentities && !entries.some((entry) => scopeIdentities.has(entry.identity))) continue;
    const identities = new Set(entries.map((entry) => entry.identity));
    if (identities.size > 1) {
      blockReasons.push(
        `Potential case or Unicode filename collision: ${entries
          .map((entry) => entry.raw)
          .sort()
          .join(", ")}.`,
      );
    }
  }
  const managed = new Set([...input.managed].map(pathIdentity));
  const unmanaged = new Set([...(input.unmanaged ?? [])].map(pathIdentity));
  const automatic = input.automatic
    ? new Map(
        [...input.automatic].map(([relativePath, entry]) => [pathIdentity(relativePath), entry]),
      )
    : undefined;
  const playlistTracks = new Set([...(input.playlistTracks ?? [])].map(pathIdentity));
  const importApproved = new Set([...(input.importApproved ?? [])].map(pathIdentity));
  const removalApproved = new Set([...(input.removalApproved ?? [])].map(pathIdentity));
  const isSelected = selectionLookup(input.rules);
  for (const entry of [...logical.values()].sort((a, b) => a.identity.localeCompare(b.identity))) {
    if (scopeIdentities && !scopeIdentities.has(entry.identity)) continue;
    const relativePath =
      entry.library?.raw ?? entry.device?.raw ?? entry.baseline?.raw ?? entry.identity;
    if (isDeferred(relativePath, input.deferredFolders)) continue;
    const selected =
      !input.removalScope && (isSelected(relativePath) || playlistTracks.has(entry.identity));
    if (
      selected &&
      managed.has(entry.identity) &&
      entry.library &&
      entry.device &&
      entry.baseline &&
      input.inventoryOnly?.has(entry.identity)
    )
      continue;
    if (automatic) {
      const library = entry.library?.evidence;
      const device = entry.device?.evidence;
      const previous = automatic.get(entry.identity);
      // A path removed from both roots has no work for automatic sync. Keep
      // the managed record as history so a later reappearance is still
      // recognised, but do not turn an intentional external cleanup into a
      // blocking “check before copying” warning.
      if (!library && !device) continue;
      // Only brand new selected paths are candidates. An occupied path can
      // never be verified, adopted, overwritten or removed by this check.
      if (device || previous || managed.has(entry.identity) || entry.baseline) {
        // A user-approved unmanaged copy is intentionally outside the sync
        // set. Keep it in place without blocking every later automatic check.
        if (
          unmanaged.has(entry.identity) &&
          device &&
          !library &&
          !previous &&
          !managed.has(entry.identity)
        )
          continue;
        if (!selected && !device && library) continue;
        if (
          !selected ||
          !library ||
          !device ||
          !previous ||
          !matchesInventory(library, device, previous, input.libraryKey)
        ) {
          blockReasons.push(`Check “${relativePath}” in Review changes before copying new files.`);
        }
        continue;
      }
    }
    const comparison = comparePath(relativePath, {
      library: entry.library?.evidence,
      device: entry.device?.evidence,
      baseline: entry.baseline?.evidence,
      selected,
      managed: managed.has(entry.identity),
      importApproved: importApproved.has(entry.identity),
      removalApproved: removalApproved.has(entry.identity),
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
    } else if (comparison.status === "adopt" && importApproved.has(entry.identity)) {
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
    } else if (comparison.status === "remove" && removalApproved.has(entry.identity)) {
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
    } else if (
      comparison.status === "library-missing" &&
      managed.has(entry.identity) &&
      entry.device &&
      entry.baseline
    ) {
      const resolutionGroup = `missing-source:${entry.identity}`;
      const trustedHash = entry.baseline.evidence.sha256;
      operations.push({
        id: `remove-missing:${relativePath}`,
        relativePath,
        direction: "device",
        action: "remove",
        reason:
          "The library copy is missing. Remove this managed copy from the device to match the library.",
        bytes,
        requiresApproval: true,
        removeAndExclude: true,
        sourceMissing: true,
        resolutionGroup,
        sourceSha256: trustedHash,
        expectedDestinationSha256: trustedHash,
      });
      operations.push({
        id: `unmanage-missing:${relativePath}`,
        relativePath,
        direction: "device",
        action: "unmanage",
        reason: "The library copy is missing. Keep this device copy as an unmanaged file.",
        bytes,
        requiresApproval: true,
        sourceMissing: true,
        resolutionGroup,
      });
    } else if (comparison.status === "device-only" && importApproved.has(entry.identity)) {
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
      (comparison.status === "library-missing" &&
        !(managed.has(entry.identity) && entry.device && entry.baseline))
    ) {
      blockReasons.push(`${relativePath}: ${comparison.reason}`);
    }
  }
  const capacity = input.capacity ? calculateCapacity(input.capacity, operations) : undefined;
  if (capacity && !capacity.fits) blockReasons.push(capacity.reason ?? "Capacity check failed.");
  return { comparisons, operations, capacity, blocked: blockReasons.length > 0, blockReasons };
}
