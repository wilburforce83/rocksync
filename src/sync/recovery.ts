import { promises as fs } from "node:fs";
import path from "node:path";
import { describeVolume } from "./io";
import { fileIdentity, copyVerifiedFileBetween } from "./copy";
import type { JournalEntry, JournalStore } from "./journal";
import { readCapacity } from "../filesystem/space";
import { sha256File } from "../filesystem/scan";
import { assertContained } from "../filesystem/path-guard";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import type {
  RecoveryDetail,
  RecoveryFileStatus,
  RecoveryJob,
  RecoveryProgress,
  RecoveryRestoreSummary,
} from "../shared/types";

export interface RecoveryContext {
  catalogue?: import("./playlist").CatalogueGrant;
  job: RecoveryJob;
  deviceRoot: string;
  recoveryRoot: string;
  libraryRoot?: string;
  reserveBytes: bigint;
  journal: JournalStore;
  assertCurrentDevice?: () => Promise<void>;
}

export interface CleanupRecoveryBatchResult {
  cleaned: number;
  errors: Array<{ operationId: string; message: string }>;
}

export interface RecoveryInspectionOptions {
  verifyContent?: boolean;
}

function pendingPublication(entry: RecoveryJob["operations"][number]) {
  return (
    !!entry.copy &&
    !["committed", "restored", "cleaned", "skipped"].includes(entry.state) &&
    (entry.copy.method === "direct" ||
      entry.copy.step === "publishing" ||
      entry.copy.step === "verified")
  );
}

// Opening recovery must work even when the volume has stopped responding.
// The journal is a record of past work, never evidence of current file contents.
export function describeRecoveryJob(job: RecoveryJob): RecoveryDetail {
  return {
    job,
    files: job.operations.map((operation) => ({
      jobId: job.jobId,
      operationId: operation.operationId,
      relativePath: operation.relativePath,
      state: operation.state,
      backupPath: operation.backupPath,
      temporaryPath: operation.tempPath,
      backupBytes: 0n,
      backupVerified: false,
      destinationState: "unavailable",
      needsReview: pendingPublication(operation),
      message: pendingPublication(operation)
        ? "An unfinished file may still exist. Keep it for inspection or move it aside before retrying."
        : operation.message,
    })),
  };
}

async function statRegular(filePath: string): Promise<import("node:fs").Stats | undefined> {
  try {
    const stat = await fs.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new Error("Recovery expected a regular file. Nothing was removed.");
    return stat;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function backupInfo(
  entry: JournalEntry,
  recoveryRoot: string,
  verifyContent = true,
): Promise<{ path?: string; bytes: bigint; sha256?: string; verified: boolean }> {
  if (!entry.backupPath) return { bytes: 0n, verified: false };
  const backupPath = path.resolve(entry.backupPath);
  assertContained(recoveryRoot, backupPath);
  await assertNoLinkComponents(recoveryRoot, backupPath);
  const stat = await statRegular(backupPath);
  if (!stat) return { bytes: 0n, verified: false };
  if (!verifyContent) return { path: backupPath, bytes: BigInt(stat.size), verified: false };
  const sha256 = await sha256File(backupPath);
  return {
    path: backupPath,
    bytes: BigInt(stat.size),
    sha256,
    verified: Boolean(entry.expectedSha256 && sha256 === entry.expectedSha256),
  };
}

async function destinationState(
  entry: JournalEntry,
  deviceRoot: string,
  verifyContent = true,
): Promise<RecoveryFileStatus["destinationState"]> {
  const destinationPath = resolveAuthorisedPath(deviceRoot, entry.relativePath);
  await assertNoLinkComponents(deviceRoot, destinationPath);
  const stat = await statRegular(destinationPath);
  if (!stat) return "missing";
  if (!entry.expectedSha256) return "unavailable";
  if (!verifyContent) return "unavailable";
  return (await sha256File(destinationPath)) === entry.expectedSha256
    ? "matches-backup"
    : "different";
}

export async function inspectRecoveryOperation(
  entry: JournalEntry,
  deviceRoot: string,
  recoveryRoot: string,
  options: RecoveryInspectionOptions = {},
): Promise<RecoveryFileStatus> {
  const verifyContent = options.verifyContent ?? true;
  const backup = await backupInfo(entry, recoveryRoot, verifyContent);
  let temporaryPath: string | undefined;
  if (entry.tempPath && entry.state !== "committed") {
    const candidate = path.resolve(entry.tempPath);
    assertContained(deviceRoot, candidate);
    if (path.basename(candidate).startsWith(".rocksync-tmp-") && (await statRegular(candidate)))
      temporaryPath = candidate;
  }
  return {
    jobId: entry.jobId,
    operationId: entry.operationId,
    relativePath: entry.relativePath,
    state: entry.state,
    backupPath: backup.path,
    temporaryPath,
    backupBytes: backup.bytes,
    backupSha256: backup.sha256,
    backupVerified: backup.verified,
    destinationState: await destinationState(entry, deviceRoot, verifyContent),
    message: entry.message,
  };
}

export async function inspectRecoveryJob(
  job: RecoveryJob,
  deviceRoot: string,
  recoveryRoot: string,
  options: RecoveryInspectionOptions = {},
): Promise<RecoveryDetail> {
  const files: RecoveryFileStatus[] = [];
  for (const operation of job.operations) {
    files.push(
      await inspectRecoveryOperation(
        { ...operation, state: operation.state as JournalEntry["state"] },
        deviceRoot,
        recoveryRoot,
        options,
      ),
    );
  }
  return {
    job: { ...job, storageBytes: files.reduce((total, file) => total + file.backupBytes, 0n) },
    files,
  };
}

async function assertRecoveryDevice(context: RecoveryContext): Promise<void> {
  await context.assertCurrentDevice?.();
  await assertNoLinkComponents(context.deviceRoot, context.deviceRoot, false);
  await assertNoLinkComponents(context.deviceRoot, context.recoveryRoot, true);
}

// Only expected conflicts are local to one file. A device, I/O or journal
// failure stops the batch, leaving the untouched entries available for retry.
class BackupConflict extends Error {}

async function scopedRecovery(
  context: RecoveryContext,
  entry: JournalEntry,
): Promise<RecoveryContext> {
  if (!entry.operationId.startsWith("catalogue:")) return context;
  const grant = context.catalogue;
  if (!grant || entry.relativePath.includes("/") || !entry.relativePath.endsWith(".m3u8"))
    throw new Error("Reconnect the approved playlist catalogue.");
  await context.assertCurrentDevice?.();
  const deviceRoot = await grant.check();
  const recoveryRoot = path.join(deviceRoot, ".rocksync-recovery", context.job.jobId);
  const scoped = {
    ...context,
    deviceRoot,
    recoveryRoot,
    assertCurrentDevice: async () => {
      await context.assertCurrentDevice?.();
      await grant.check();
    },
  };
  await assertRecoveryDevice(scoped);
  return scoped;
}
async function restoreRecoveryEntry(context: RecoveryContext, entry: JournalEntry) {
  context = await scopedRecovery(context, entry);
  await assertRecoveryDevice(context);
  if (!entry.backupPath || entry.state === "cleaned" || entry.state === "restored")
    throw new Error("This record has no pending backup to restore.");
  const backup = await backupInfo(entry, context.recoveryRoot);
  if (!backup.path || !backup.verified || !entry.expectedSha256)
    throw new BackupConflict("The recovery backup is missing or failed verification.");
  const destinationPath = resolveAuthorisedPath(context.deviceRoot, entry.relativePath);
  const state = await destinationState(entry, context.deviceRoot);
  if (state === "different")
    throw new BackupConflict(
      "The current destination differs from the verified backup. Both files were kept.",
    );
  if (state === "missing") {
    const { exclusive } = await describeVolume(context.deviceRoot);
    async function checkSpace(copies: bigint) {
      const capacity = await readCapacity(context.deviceRoot);
      const unit = capacity.allocationUnitBytes || 1n;
      const allocated = ((backup.bytes + unit - 1n) / unit) * unit;
      if (!capacity.measured || capacity.freeBytes < copies * allocated + context.reserveBytes)
        throw new Error(
          "The device does not have enough verified free space to restore this backup.",
        );
    }
    await checkSpace(exclusive ? 1n : 2n);
    const backupRelative = path
      .relative(context.recoveryRoot, backup.path)
      .split(path.sep)
      .join("/");
    await copyVerifiedFileBetween(
      context.recoveryRoot,
      backupRelative,
      context.deviceRoot,
      entry.relativePath,
      {
        method: exclusive ? "rename" : "staged",
        beforeFallback: () => checkSpace(1n),
        expectedSourceSha256: entry.expectedSha256,
        beforeCommit: () => assertRecoveryDevice(context),
        assertCurrentDevice: () => assertRecoveryDevice(context),
      },
    );
  } else if (state !== "matches-backup") {
    throw new Error("The current destination cannot be safely compared with the recovery backup.");
  }
  await assertRecoveryDevice(context);
  await fs.lstat(destinationPath);
  await context.journal.update(context.job.jobId, entry.operationId, {
    state: "restored",
    message: "Verified recovery backup restored after explicit approval.",
  });
}

export async function restoreRecoveryOperation(context: RecoveryContext, operationId: string) {
  const entry = (await context.journal.list(context.job.jobId)).find(
    (item) => item.operationId === operationId,
  );
  if (!entry) throw new Error("The recovery operation no longer exists.");
  await restoreRecoveryEntry(context, entry);
}

export async function restoreRecoveryOperations(
  context: RecoveryContext,
  operationIds: string[],
  onProgress?: (progress: RecoveryProgress) => void,
  signal?: AbortSignal,
): Promise<RecoveryRestoreSummary> {
  const jobId = context.job.jobId;
  const entries = (await context.journal.list(jobId)).filter(
    (entry) => entry.backupPath && entry.state !== "restored" && entry.state !== "cleaned",
  );
  const approved = new Set(operationIds);
  if (
    !entries.length ||
    entries.length !== approved.size ||
    operationIds.length !== approved.size ||
    entries.some((entry) => !approved.has(entry.operationId) || entry.jobId !== jobId)
  )
    throw new Error("The backup list changed. Reopen the interrupted sync to review it.");

  const result: RecoveryRestoreSummary = { restored: 0, skipped: [] };
  for (const [index, entry] of entries.entries()) {
    if (signal?.aborted) {
      result.stopped = "Restore stopped. You can continue later.";
      break;
    }
    onProgress?.({
      jobId,
      current: index + 1,
      total: entries.length,
      relativePath: entry.relativePath,
    });
    try {
      await restoreRecoveryEntry(context, entry);
      result.restored++;
    } catch (error) {
      if (error instanceof BackupConflict) {
        result.skipped.push({ operationId: entry.operationId, message: error.message });
      } else {
        result.stopped = error instanceof Error ? error.message : "Could not restore this backup.";
        break;
      }
    }
  }
  return result;
}

export async function cleanupRecoveryOperation(
  context: RecoveryContext,
  operationId: string,
): Promise<void> {
  const result = await cleanupRecoveryOperations(context, [operationId], true);
  if (result.errors.length > 0) throw new Error(result.errors[0].message);
}

async function cleanupRecoveryEntry(
  context: RecoveryContext,
  entry: JournalEntry,
  individual: boolean,
): Promise<void> {
  context = await scopedRecovery(context, entry);
  const incoming = entry.operationId.startsWith("import:");
  const root = incoming ? context.libraryRoot : context.deviceRoot;
  if (!root && (entry.tempPath || pendingPublication(entry)))
    throw new Error("Reconnect the original library to review this file.");
  const relative = entry.copy?.destination ?? entry.relativePath;
  if (pendingPublication(entry) && root) {
    const file = resolveAuthorisedPath(root, relative);
    await assertNoLinkComponents(root, file);
    if ((await statRegular(file)) && !individual)
      throw new Error(
        "An incomplete file may exist. Review this item individually to keep its bytes.",
      );
  }
  const backup = await backupInfo(entry, context.recoveryRoot);
  if (
    entry.backupPath &&
    !backup.verified &&
    (backup.path || (await destinationState(entry, context.deviceRoot)) !== "matches-backup")
  )
    throw new Error("The recovery backup is ambiguous or unverifiable; it was not deleted.");
  if (
    backup.path &&
    entry.state !== "committed" &&
    (await destinationState(entry, context.deviceRoot)) !== "matches-backup"
  ) {
    throw new Error(
      "The original file is missing or changed. Keep the backup and verify the file before cleanup.",
    );
  }
  if (entry.tempPath) {
    const temporaryPath = path.resolve(entry.tempPath);
    const stageRoot = root!;
    assertContained(stageRoot, temporaryPath);
    const allowedParents = [
      stageRoot,
      context.recoveryRoot,
      path.join(context.recoveryRoot, "removed"),
    ].map((root) => path.dirname(resolveAuthorisedPath(root, relative)));
    if (
      !allowedParents.includes(path.dirname(temporaryPath)) ||
      !path.basename(temporaryPath).startsWith(".rocksync-tmp-")
    )
      throw new Error("The temporary path is not a RockSync-owned file.");
    await assertNoLinkComponents(stageRoot, temporaryPath);
    const stat = await statRegular(temporaryPath);
    if (stat) {
      const identity = entry.copy?.identity;
      const digest = entry.copy?.sha256;
      if (
        !identity ||
        identity !== fileIdentity(stat) ||
        !digest ||
        (await sha256File(temporaryPath)) !== digest
      ) {
        if (!individual)
          throw new Error(
            "Temporary file ownership is uncertain. Review individually to keep the file.",
          );
      } else {
        await assertRecoveryDevice(context);
        await assertNoLinkComponents(stageRoot, temporaryPath, false);
        const current = await fs.lstat(temporaryPath);
        if (fileIdentity(current) !== identity || current.ctimeMs !== stat.ctimeMs)
          throw new Error("Temporary file changed. Both files have been kept.");
        await fs.unlink(temporaryPath);
      }
    }
  }
  if (backup.path) {
    await assertRecoveryDevice(context);
    await assertNoLinkComponents(context.recoveryRoot, backup.path, false);
    await fs.unlink(backup.path);
  }
  await context.journal.update(context.job.jobId, entry.operationId, {
    state: "cleaned",
    tempPath: undefined,
    backupPath: undefined,
    message: "Verified RockSync recovery files were explicitly cleaned up.",
  });
}

export async function cleanupRecoveryOperations(
  context: RecoveryContext,
  operationIds: string[],
  individual = false,
): Promise<CleanupRecoveryBatchResult> {
  await assertRecoveryDevice(context);
  const result: CleanupRecoveryBatchResult = { cleaned: 0, errors: [] };
  const entries = new Map(
    (await context.journal.list(context.job.jobId)).map((entry) => [entry.operationId, entry]),
  );
  for (const operationId of new Set(operationIds)) {
    try {
      const entry = entries.get(operationId);
      if (!entry) throw new Error("The recovery operation no longer exists.");
      if (entry.state === "cleaned") continue;
      await cleanupRecoveryEntry(context, entry, individual);
      result.cleaned += 1;
    } catch (error) {
      result.errors.push({
        operationId,
        message: error instanceof Error ? error.message : "Recovery cleanup failed.",
      });
    }
  }
  return result;
}
