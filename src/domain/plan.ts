import { createHash } from "node:crypto";
import type { CapacityResult, FileEvidence, PlanOperation, SyncPlan } from "../shared/types";

export interface PlanInput {
  id: string;
  profileId: string;
  libraryRoot: string;
  deviceMusicRoot: string;
  libraryScanGeneration: string;
  deviceScanGeneration: string;
  operations: PlanOperation[];
  blocked: boolean;
  blockReasons: string[];
  capacity?: CapacityResult;
  libraryEvidenceHash?: string;
  deviceEvidenceHash?: string;
}

export function hashEvidence(files: ReadonlyMap<string, FileEvidence>): string {
  const hash = createHash("sha256");
  for (const [relativePath, evidence] of [...files.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    hash.update(
      `${relativePath}\0${evidence.bytes.toString()}\0${evidence.modifiedAtMs}\0${evidence.changedAtMs ?? ""}\0${evidence.version ?? ""}\0${evidence.status}\0${evidence.sha256 ?? ""}\n`,
    );
  }
  return hash.digest("hex");
}

function stablePlanPayload(input: PlanInput): string {
  return JSON.stringify({
    id: input.id,
    profileId: input.profileId,
    libraryRoot: input.libraryRoot,
    deviceMusicRoot: input.deviceMusicRoot,
    libraryScanGeneration: input.libraryScanGeneration,
    deviceScanGeneration: input.deviceScanGeneration,
    operations: input.operations.map((operation) => ({
      ...operation,
      bytes: operation.bytes.toString(),
    })),
    blocked: input.blocked,
    blockReasons: input.blockReasons,
    capacity: input.capacity && {
      additionsBytes: input.capacity.additionsBytes.toString(),
      releasesBytes: input.capacity.releasesBytes.toString(),
      projectedFreeBytes: input.capacity.projectedFreeBytes.toString(),
      peakFreeBytes: input.capacity.peakFreeBytes.toString(),
      fits: input.capacity.fits,
      reason: input.capacity.reason,
      totalBytes: input.capacity.totalBytes?.toString(),
      freeBytes: input.capacity.freeBytes?.toString(),
      reserveBytes: input.capacity.reserveBytes?.toString(),
      existingManagedBytes: input.capacity.existingManagedBytes?.toString(),
      unmanagedMusicBytes: input.capacity.unmanagedMusicBytes?.toString(),
      otherBytes: input.capacity.otherBytes?.toString(),
      incomingBytes: input.capacity.incomingBytes?.toString(),
      masterFreeBytes: input.capacity.masterFreeBytes?.toString(),
      masterProjectedFreeBytes: input.capacity.masterProjectedFreeBytes?.toString(),
      masterFits: input.capacity.masterFits,
      temporaryBytes: input.capacity.temporaryBytes?.toString(),
      rollbackBytes: input.capacity.rollbackBytes?.toString(),
      allocationUnitBytes: input.capacity.allocationUnitBytes?.toString(),
      allocationEstimated: input.capacity.allocationEstimated,
    },
    libraryEvidenceHash: input.libraryEvidenceHash,
    deviceEvidenceHash: input.deviceEvidenceHash,
  });
}

export function createImmutablePlan(input: PlanInput): SyncPlan {
  const payload = stablePlanPayload(input);
  return {
    id: input.id,
    profileId: input.profileId,
    libraryRoot: input.libraryRoot,
    deviceMusicRoot: input.deviceMusicRoot,
    libraryScanGeneration: input.libraryScanGeneration,
    deviceScanGeneration: input.deviceScanGeneration,
    createdAtMs: Date.now(),
    operations: input.operations.map((operation) => ({ ...operation })),
    blocked: input.blocked,
    blockReasons: [...input.blockReasons],
    capacity: input.capacity && { ...input.capacity },
    libraryEvidenceHash: input.libraryEvidenceHash,
    deviceEvidenceHash: input.deviceEvidenceHash,
    immutableHash: createHash("sha256").update(payload).digest("hex"),
  };
}

export interface CurrentPlanEvidence {
  profileId: string;
  libraryRoot: string;
  deviceMusicRoot: string;
  libraryScanGeneration: string;
  deviceScanGeneration: string;
}

export function getStalePlanReasons(plan: SyncPlan, current: CurrentPlanEvidence): string[] {
  const reasons: string[] = [];
  if (plan.profileId !== current.profileId) reasons.push("The device profile changed.");
  if (plan.libraryRoot !== current.libraryRoot) reasons.push("The library root changed.");
  if (plan.deviceMusicRoot !== current.deviceMusicRoot)
    reasons.push("The authorised device music root changed.");
  if (plan.libraryScanGeneration !== current.libraryScanGeneration)
    reasons.push("The library scan is no longer current.");
  if (plan.deviceScanGeneration !== current.deviceScanGeneration)
    reasons.push("The device scan is no longer current.");
  return reasons;
}

export function verifyPlanHash(plan: SyncPlan): boolean {
  const rebuilt = createImmutablePlan({
    id: plan.id,
    profileId: plan.profileId,
    libraryRoot: plan.libraryRoot,
    deviceMusicRoot: plan.deviceMusicRoot,
    libraryScanGeneration: plan.libraryScanGeneration,
    deviceScanGeneration: plan.deviceScanGeneration,
    operations: plan.operations,
    blocked: plan.blocked,
    blockReasons: plan.blockReasons,
    capacity: plan.capacity,
    libraryEvidenceHash: plan.libraryEvidenceHash,
    deviceEvidenceHash: plan.deviceEvidenceHash,
  });
  return rebuilt.immutableHash === plan.immutableHash;
}
