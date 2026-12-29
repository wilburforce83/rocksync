import { publishPlaylist, type CatalogueGrant } from "./playlist";
import { checkDependencies, sameStorage } from "../music/rockbox";
import { promises as fs } from "node:fs";
import path from "node:path";
import { readDeviceMarker } from "../devices/registration";
import { readCapacity } from "../filesystem/space";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { assertContained } from "../filesystem/path-guard";
import { fileVersion } from "../filesystem/version";
import type {
  CopyPhase,
  CopyCheckpoint,
  DeviceProfile,
  PairDetails,
  PlanOperation,
  SyncPlan,
  SyncProgress,
} from "../shared/types";
import { TransferMeter } from "./transfer-meter";
import { verifyPlanHash } from "../domain/plan";
import type { JournalStore } from "./journal";
import { pendingJournalEntry } from "./journal";
import {
  copyVerifiedFile,
  copyVerifiedFileBetween,
  updateVerifiedFile,
  parkManaged,
  removeVerifiedCopy,
  removeVerifiedOrphanCopy,
  assertVacant,
} from "./copy";

const activeProfiles = new Set<string>();

export interface ExecutePlanContext {
  catalogue?: CatalogueGrant;
  plan: SyncPlan;
  profile: DeviceProfile;
  incomingDirectory?: string;
  reserveBytes: bigint;
  journal: JournalStore;
  ownsCopy?: (relativePath: string, hash: string) => boolean;
  signal?: AbortSignal;
  stopRequested?: () => boolean;
  assertCurrentDevice?: () => Promise<void>;
  onTransfer?: (progress: SyncProgress) => void;
  faultInjector?: {
    beforeCommit?: (operation: PlanOperation) => void | Promise<void>;
    afterFilesystemCommitBeforeJournal?: (operation: PlanOperation) => void | Promise<void>;
  };
  onProgress?: (progress: {
    completed: number;
    total: number;
    relativePath: string;
    bytes: bigint;
    sha256?: string;
  }) => void;
}

export interface ExecutePlanResult {
  state: "completed" | "paused" | "cancelled" | "failed";
  completedOperations: number;
  verifiedBytes: bigint;
  error?: string;
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("Sync cancelled.");
}

async function assertDeviceIdentity(context: ExecutePlanContext): Promise<void> {
  await context.assertCurrentDevice?.();
  await assertNoLinkComponents(context.plan.deviceMusicRoot, context.plan.deviceMusicRoot, false);
  const marker = await readDeviceMarker(context.plan.deviceMusicRoot);
  if (!marker || marker.markerId !== context.profile.markerId)
    throw new Error("Device marker is missing or does not match the selected profile.");
}

async function assertCapacity(
  destinationRoot: string,
  requiredBytes: bigint,
  reserveBytes: bigint,
  copies = 2n,
): Promise<void> {
  const capacity = await readCapacity(destinationRoot);
  const allocationUnit =
    capacity.allocationUnitBytes && capacity.allocationUnitBytes > 0n
      ? capacity.allocationUnitBytes
      : 1n;
  const allocated =
    requiredBytes === 0n
      ? 0n
      : ((requiredBytes + allocationUnit - 1n) / allocationUnit) * allocationUnit;
  if (!capacity.measured || capacity.freeBytes < copies * allocated + reserveBytes)
    throw new Error("Current device free space is below the required transfer and safety reserve.");
}

async function executeOperation(
  context: ExecutePlanContext,
  operation: PlanOperation,
  onActivity: (phase: CopyPhase, bytes: bigint) => void,
): Promise<PairDetails & { bytes: bigint; sha256?: string }> {
  checkCancelled(context.signal);
  await assertDeviceIdentity(context);
  const assertCurrentDevice = async () => {
    await assertDeviceIdentity(context);
    if (operation.playlistDependency && operation.direction === "outbound") {
      if (!context.catalogue) throw new Error("The authorised catalogue is unavailable.");
      await sameStorage(
        context.catalogue.mount,
        context.profile.authorisedMusicPath + "/" + operation.relativePath,
        true,
      );
    }
  };
  const beforeCommit = async () => {
    await context.faultInjector?.beforeCommit?.(operation);
    checkCancelled(context.signal);
    await assertCurrentDevice();
  };
  if (!operation.approved && operation.requiresApproval)
    throw new Error(`Operation ${operation.relativePath} has not been approved.`);
  if (operation.unavailable) throw new Error(operation.unavailable);
  if (operation.action === "unmanage") {
    if (operation.direction !== "device" || !operation.sourceMissing)
      throw new Error("Only a reviewed missing-library copy can be kept unmanaged.");
    const devicePath = resolveAuthorisedPath(context.plan.deviceMusicRoot, operation.relativePath);
    await assertNoLinkComponents(context.plan.deviceMusicRoot, devicePath, false);
    try {
      const stat = await fs.lstat(devicePath);
      if (!stat.isFile() || stat.isSymbolicLink())
        throw new Error("The unmanaged copy is not a regular file.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await beforeCommit();
    return { bytes: 0n };
  }
  if (
    operation.method === "direct" &&
    (operation.action !== "add" || operation.direction !== "outbound")
  )
    throw new Error("Direct creation is only available for new outbound files.");
  const copies = operation.method && operation.method !== "staged" ? 1n : 2n;
  const checkpoints = {
    method: operation.method,
    sourceModifiedAtMs: operation.sourceModifiedAtMs,
    sourceChangedAtMs: operation.sourceChangedAtMs,
    expectedBytes: operation.method ? operation.bytes : undefined,
    onCheckpoint: (copy: CopyCheckpoint) =>
      context.journal.update(context.plan.id, operation.id, { copy }),
  };
  if (operation.playlist) {
    await assertCapacity(
      context.plan.deviceMusicRoot,
      operation.bytes,
      context.reserveBytes,
      copies,
    );
    return publishPlaylist(
      context.plan,
      operation,
      context.profile.authorisedMusicPath,
      context.catalogue,
      {
        ...checkpoints,
        onActivity,
        signal: context.signal,
        beforeCommit,
        assertCurrentDevice,
        beforeFallback: () =>
          assertCapacity(context.plan.deviceMusicRoot, operation.bytes, context.reserveBytes, 1n),
        onTemporaryPath: (tempPath) =>
          context.journal.update(context.plan.id, operation.id, { tempPath }),
        onBackupPath: (backupPath) =>
          context.journal.update(context.plan.id, operation.id, { backupPath }),
      },
    );
  }
  if (operation.direction === "outbound") {
    if (operation.playlistDependency) await assertCurrentDevice();
    const sourceRoot = context.plan.libraryRoot;
    const destinationRoot = context.plan.deviceMusicRoot;
    const sourcePath = resolveAuthorisedPath(sourceRoot, operation.relativePath);
    const sourceStat = await fs.lstat(sourcePath);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink())
      throw new Error("Outbound source is not a regular file.");
    const required = BigInt(sourceStat.size);
    const copyOptions = {
      ...checkpoints,
      beforeFallback: () => assertCapacity(destinationRoot, required, context.reserveBytes, 1n),
      onActivity,
      signal: context.signal,
      expectedSourceSha256: operation.sourceSha256,
      onTemporaryPath: (temporaryPath: string) =>
        context.journal.update(context.plan.id, operation.id, { tempPath: temporaryPath }),
      onBackupPath: (backupPath: string) =>
        context.journal.update(context.plan.id, operation.id, { backupPath }),
      beforeCommit,
      assertCurrentDevice,
    };
    await assertCapacity(destinationRoot, required, context.reserveBytes, copies);
    if (operation.action === "update") {
      if (!operation.expectedDestinationSha256)
        throw new Error("Update is missing its managed destination precondition.");
      const recoveryDirectory = path.join(destinationRoot, ".rocksync-recovery", context.plan.id);
      const result = await updateVerifiedFile(
        sourceRoot,
        destinationRoot,
        operation.relativePath,
        operation.expectedDestinationSha256,
        recoveryDirectory,
        copyOptions,
      );
      return result;
    }
    const result = await copyVerifiedFile(
      sourceRoot,
      destinationRoot,
      operation.relativePath,
      copyOptions,
    );
    return result;
  }
  if (operation.direction === "inbound") {
    if (!context.incomingDirectory) throw new Error("Incoming destination is not configured.");
    assertContained(context.plan.libraryRoot, context.incomingDirectory);
    const safeLabel = `device-${context.profile.label.replace(/[^A-Za-z0-9._-]/g, "_") || "unnamed"}`;
    const incomingRelative = path.posix.join("Incoming", safeLabel, operation.relativePath);
    const sourcePath = resolveAuthorisedPath(context.plan.deviceMusicRoot, operation.relativePath);
    const sourceStat = await fs.lstat(sourcePath);
    const masterCapacity = await readCapacity(context.incomingDirectory);
    await assertCapacity(
      context.incomingDirectory,
      BigInt(sourceStat.size),
      masterCapacity.reserveBytes,
      copies,
    );
    const result = await copyVerifiedFileBetween(
      context.plan.deviceMusicRoot,
      operation.relativePath,
      context.incomingDirectory,
      incomingRelative,
      {
        ...checkpoints,
        beforeFallback: () =>
          assertCapacity(
            context.incomingDirectory!,
            BigInt(sourceStat.size),
            masterCapacity.reserveBytes,
            1n,
          ),
        onActivity,
        signal: context.signal,
        expectedSourceSha256: operation.sourceSha256,
        onTemporaryPath: (temporaryPath: string) =>
          context.journal.update(context.plan.id, operation.id, { tempPath: temporaryPath }),
        beforeCommit,
        assertCurrentDevice,
      },
    );
    return result;
  }
  if (operation.action === "remove") {
    const devicePath = resolveAuthorisedPath(context.plan.deviceMusicRoot, operation.relativePath);
    await assertNoLinkComponents(context.plan.deviceMusicRoot, devicePath, false);
    const stat = await fs.lstat(devicePath);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new Error("Managed removal target is not a regular file.");
    if (!operation.expectedDestinationSha256)
      throw new Error("Removal is missing its managed content precondition.");
    if (operation.removeAndExclude) {
      const hash = operation.expectedDestinationSha256;
      if (
        operation.direction !== "device" ||
        !operation.requiresApproval ||
        !operation.approved ||
        operation.sourceSha256 !== hash ||
        !context.ownsCopy?.(operation.relativePath, hash)
      )
        throw new Error("Removal needs a verified managed copy and explicit approval.");
      if (operation.sourceMissing)
        await removeVerifiedOrphanCopy(
          context.plan.deviceMusicRoot,
          operation.relativePath,
          operation.bytes,
          hash,
          {
            signal: context.signal,
            onActivity,
            beforeCommit,
            ownsCopy: () => context.ownsCopy!(operation.relativePath, hash),
          },
        );
      else
        await removeVerifiedCopy(
          context.plan.libraryRoot,
          context.plan.deviceMusicRoot,
          operation.relativePath,
          operation.bytes,
          hash,
          {
            signal: context.signal,
            onActivity,
            beforeCommit,
            ownsCopy: () => context.ownsCopy!(operation.relativePath, hash),
          },
        );
      return { bytes: operation.bytes };
    }
    const recoveryDirectory = path.join(
      context.plan.deviceMusicRoot,
      ".rocksync-recovery",
      context.plan.id,
      "removed",
    );
    await parkManaged(
      context.plan.deviceMusicRoot,
      operation.relativePath,
      operation.expectedDestinationSha256,
      recoveryDirectory,
      {
        signal: context.signal,
        onActivity,
        assertCurrentDevice,
        onBackupPath: (backupPath) =>
          context.journal.update(context.plan.id, operation.id, { backupPath }),
      },
    );
    await beforeCommit();
    await assertVacant(devicePath);
    return { bytes: BigInt(stat.size) };
  }
  if (operation.action === "adopt") {
    if (!operation.sourceSha256 || operation.sourceSha256 !== operation.expectedDestinationSha256)
      throw new Error("Adoption needs matching reviewed hashes.");
    const { sha256File } = await import("../filesystem/scan");
    const details: PairDetails = {};
    for (const root of [context.plan.libraryRoot, context.plan.deviceMusicRoot]) {
      const file = resolveAuthorisedPath(root, operation.relativePath);
      await assertNoLinkComponents(root, file, false);
      const stat = await fs.lstat(file);
      const version = fileVersion(stat);
      const digest = await sha256File(file, context.signal, {
        relativePath: operation.relativePath,
        kind: "file",
        status: "complete",
        bytes: operation.bytes,
        modifiedAtMs: stat.mtimeMs,
        changedAtMs: stat.ctimeMs,
        version,
      });
      if (digest !== operation.sourceSha256) throw new Error("Adoption contents changed.");
      if (root === context.plan.libraryRoot) {
        details.sourceVersion = version;
        details.sourceModifiedAtMs = stat.mtimeMs;
      } else {
        details.deviceVersion = version;
        details.deviceModifiedAtMs = stat.mtimeMs;
      }
    }
    await assertCurrentDevice();
    return { bytes: operation.bytes, sha256: operation.sourceSha256, ...details };
  }
  throw new Error(`Unsupported sync operation: ${operation.action}`);
}

export async function executePlan(context: ExecutePlanContext): Promise<ExecutePlanResult> {
  const { plan } = context;
  if (context.profile.id !== plan.profileId)
    throw new Error("The execution profile does not match the reviewed plan.");
  if (activeProfiles.has(plan.profileId))
    throw new Error("This device profile already has an active sync job.");
  if (plan.blocked) throw new Error(`The plan is blocked: ${plan.blockReasons.join(" ")}`);
  if (!verifyPlanHash(plan)) throw new Error("The reviewed plan has been altered.");
  activeProfiles.add(plan.profileId);
  let completedOperations = 0;
  let verifiedBytes = 0n;
  const meter = context.onTransfer && new TransferMeter(plan, context.onTransfer);
  try {
    checkDependencies(plan.operations.filter((op) => op.approved));
    const total = plan.operations.filter((op) => !op.requiresApproval || op.approved).length;
    for (const operation of plan.operations) {
      if (context.signal?.aborted)
        return { state: "cancelled", completedOperations, verifiedBytes };
      if (completedOperations < total && context.stopRequested?.())
        return { state: "paused", completedOperations, verifiedBytes };
      await context.journal.append(pendingJournalEntry(plan.id, operation));
      if (operation.requiresApproval && operation.approved !== true) {
        await context.journal.update(plan.id, operation.id, {
          state: "skipped",
          message: "Operation was not approved in the reviewed plan.",
        });
        continue;
      }
      await context.journal.update(plan.id, operation.id, { state: "copying" });
      try {
        meter?.report(operation, "preparing");
        const result = await executeOperation(context, operation, (phase, bytes) =>
          meter?.report(operation, phase, bytes),
        );
        await context.faultInjector?.afterFilesystemCommitBeforeJournal?.(operation);
        if (context.journal.commit)
          await context.journal.commit(plan.id, plan.profileId, operation, result);
        else
          await context.journal.update(plan.id, operation.id, {
            state: "committed",
            tempPath: undefined,
          });
        context.onProgress?.({
          completed: completedOperations + 1,
          total,
          relativePath: operation.relativePath,
          bytes: result.bytes,
          sha256: result.sha256,
        });
        if (operation.direction !== "device") verifiedBytes += result.bytes;
        completedOperations += 1;
        meter?.report(operation, "committed", result.bytes, result.sha256);
      } catch (error) {
        const cancelled = error instanceof Error && error.message === "Sync cancelled.";
        await context.journal.update(plan.id, operation.id, {
          state: cancelled ? "cancelled" : "failed",
          message: error instanceof Error ? error.message : "Sync operation failed.",
        });
        return {
          state: cancelled ? "cancelled" : "failed",
          completedOperations,
          verifiedBytes,
          error: error instanceof Error ? error.message : "Sync operation failed.",
        };
      }
    }
    return { state: "completed", completedOperations, verifiedBytes };
  } finally {
    meter?.flush();
    activeProfiles.delete(plan.profileId);
  }
}
