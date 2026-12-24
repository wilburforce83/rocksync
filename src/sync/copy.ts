import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { openRegularFile } from "../filesystem/open";
import type { CopyPhase } from "../shared/types";

const CHUNK_SIZE = 1024 * 1024;

export interface CopyOptions {
  onActivity?: (phase: CopyPhase, bytes: bigint) => void;
  signal?: AbortSignal;
  expectedDestinationSha256?: string;
  expectedSourceSha256?: string;
  recoveryDirectory?: string;
  onTemporaryPath?: (temporaryPath: string) => void | Promise<void>;
  onBackupPath?: (backupPath: string) => void | Promise<void>;
  beforeCommit?: () => void | Promise<void>;
  assertCurrentDevice?: () => Promise<void>;
}

export interface CopyResult {
  relativePath: string;
  bytes: bigint;
  sha256: string;
  backupPath?: string;
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("Sync cancelled.");
}

async function hashAndCopy(
  source: fs.FileHandle,
  destination: fs.FileHandle,
  signal?: AbortSignal,
  progress?: (bytes: bigint) => void,
): Promise<{ bytes: bigint; sha256: string }> {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
  let position = 0;
  let total = 0n;
  while (true) {
    checkCancelled(signal);
    const { bytesRead } = await source.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) break;
    const chunk = buffer.subarray(0, bytesRead);
    hash.update(chunk);
    let written = 0;
    while (written < bytesRead) {
      const result = await destination.write(chunk, written, bytesRead - written);
      if (!result.bytesWritten) throw new Error("Storage stopped accepting data.");
      written += result.bytesWritten;
    }
    position += bytesRead;
    total += BigInt(bytesRead);
    progress?.(total);
  }
  return { bytes: total, sha256: hash.digest("hex") };
}

async function hashFileHandle(
  file: fs.FileHandle,
  expectedBytes: bigint,
  signal?: AbortSignal,
  progress?: (bytes: bigint) => void,
): Promise<string> {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
  let position = 0;
  let total = 0n;
  while (true) {
    checkCancelled(signal);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) break;
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
    total += BigInt(bytesRead);
    progress?.(total);
  }
  if (total !== expectedBytes) throw new Error("Destination size changed during verification.");
  return hash.digest("hex");
}

async function copyToExclusiveDestination(
  tempPath: string,
  destinationPath: string,
  expectedBytes: bigint,
  expectedSha256: string,
  options: CopyOptions,
): Promise<void> {
  const { signal } = options;
  const source = await openRegularFile(tempPath);
  let destination: fs.FileHandle | undefined;
  let created: import("node:fs").Stats | undefined;
  try {
    destination = await fs.open(destinationPath, "wx+");
    created = await destination.stat();
    const copied = await hashAndCopy(source, destination, signal, (bytes) =>
      options.onActivity?.("writing", bytes),
    );
    await destination.sync();
    if (
      copied.bytes !== expectedBytes ||
      copied.sha256 !== expectedSha256 ||
      (await hashFileHandle(destination, expectedBytes, signal, (bytes) =>
        options.onActivity?.("checking-file", bytes),
      )) !== expectedSha256
    )
      throw new Error("Final destination verification failed.");
    await options.assertCurrentDevice?.();
  } catch (error) {
    await destination?.close().catch(() => undefined);
    if (created) await removeOwnFile(destinationPath, created, options).catch(() => undefined);
    throw error;
  } finally {
    await source.close();
    await destination?.close().catch(() => undefined);
  }
}

async function removeOwnFile(
  filePath: string,
  created: import("node:fs").Stats,
  options: CopyOptions,
) {
  await options.assertCurrentDevice?.();
  const current = await fs.lstat(filePath);
  if (
    current.isFile() &&
    current.dev === created.dev &&
    current.ino === created.ino &&
    current.birthtimeMs === created.birthtimeMs
  )
    await fs.unlink(filePath);
}

async function copyVerifiedFileInternal(
  sourceRoot: string,
  sourceRelativePath: string,
  destinationRoot: string,
  destinationRelativePath: string,
  options: CopyOptions = {},
): Promise<CopyResult> {
  const sourcePath = resolveAuthorisedPath(sourceRoot, sourceRelativePath);
  const destinationPath = resolveAuthorisedPath(destinationRoot, destinationRelativePath);
  await assertNoLinkComponents(sourceRoot, sourcePath, false);
  await assertNoLinkComponents(destinationRoot, destinationPath, true);
  const sourceStatBefore = await fs.lstat(sourcePath);
  if (!sourceStatBefore.isFile() || sourceStatBefore.isSymbolicLink())
    throw new Error("The source is not a regular file.");
  const destinationStat = await fs.lstat(destinationPath).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (destinationStat) {
    if (!options.expectedDestinationSha256)
      throw new Error("Destination exists; no-clobber add refused.");
    if (!destinationStat.isFile() || destinationStat.isSymbolicLink())
      throw new Error("Existing destination is not a regular file.");
    const existing = await openRegularFile(destinationPath);
    try {
      const existingHash = await hashFileHandle(
        existing,
        BigInt(destinationStat.size),
        options.signal,
      );
      if (existingHash !== options.expectedDestinationSha256)
        throw new Error("Destination precondition changed.");
    } finally {
      await existing.close();
    }
  }
  const directory = path.dirname(destinationPath);
  await assertNoLinkComponents(destinationRoot, directory, true);
  await fs.mkdir(directory, { recursive: true });
  await assertNoLinkComponents(destinationRoot, directory, false);
  const tempPath = path.join(directory, `.rocksync-tmp-${randomUUID()}`);
  const source = await openRegularFile(sourcePath);
  let temp: fs.FileHandle | undefined;
  let tempIdentity: import("node:fs").Stats | undefined;
  try {
    temp = await fs.open(tempPath, "wx");
    tempIdentity = await temp.stat();
    await options.onTemporaryPath?.(tempPath);
    const copied = await hashAndCopy(source, temp, options.signal, (bytes) =>
      options.onActivity?.("staging", bytes),
    );
    await temp.sync();
    const sourceStatAfter = await fs.lstat(sourcePath);
    if (
      sourceStatBefore.size !== sourceStatAfter.size ||
      sourceStatBefore.mtimeMs !== sourceStatAfter.mtimeMs
    )
      throw new Error("The source changed during transfer.");
    await temp.close();
    temp = undefined;
    const verifiedTemp = await openRegularFile(tempPath);
    try {
      const verifiedHash = await hashFileHandle(
        verifiedTemp,
        copied.bytes,
        options.signal,
        (bytes) => options.onActivity?.("checking-stage", bytes),
      );
      if (verifiedHash !== copied.sha256) throw new Error("Temporary file verification failed.");
    } finally {
      await verifiedTemp.close();
    }
    if (options.expectedSourceSha256 && copied.sha256 !== options.expectedSourceSha256)
      throw new Error("Source hash does not match the reviewed plan.");
    await options.beforeCommit?.();
    checkCancelled(options.signal);
    await assertNoLinkComponents(destinationRoot, directory, false);
    await copyToExclusiveDestination(
      tempPath,
      destinationPath,
      copied.bytes,
      copied.sha256,
      options,
    );
    await fs
      .utimes(destinationPath, sourceStatBefore.atime, sourceStatBefore.mtime)
      .catch(() => undefined);
    return { relativePath: destinationRelativePath, bytes: copied.bytes, sha256: copied.sha256 };
  } finally {
    await source.close();
    await temp?.close().catch(() => undefined);
    if (tempIdentity) await removeOwnFile(tempPath, tempIdentity, options).catch(() => undefined);
  }
}

export async function copyVerifiedFile(
  sourceRoot: string,
  destinationRoot: string,
  relativePath: string,
  options: CopyOptions = {},
): Promise<CopyResult> {
  return copyVerifiedFileInternal(sourceRoot, relativePath, destinationRoot, relativePath, options);
}

export async function copyVerifiedFileBetween(
  sourceRoot: string,
  sourceRelativePath: string,
  destinationRoot: string,
  destinationRelativePath: string,
  options: CopyOptions = {},
): Promise<CopyResult> {
  return copyVerifiedFileInternal(
    sourceRoot,
    sourceRelativePath,
    destinationRoot,
    destinationRelativePath,
    options,
  );
}

export async function updateVerifiedFile(
  sourceRoot: string,
  destinationRoot: string,
  relativePath: string,
  expectedDestinationSha256: string,
  recoveryDirectory: string,
  options: Omit<CopyOptions, "expectedDestinationSha256"> = {},
): Promise<CopyResult> {
  const destinationPath = resolveAuthorisedPath(destinationRoot, relativePath);
  await assertNoLinkComponents(destinationRoot, destinationPath, false);
  const destinationStat = await fs.lstat(destinationPath);
  if (!destinationStat.isFile() || destinationStat.isSymbolicLink())
    throw new Error("The managed destination is not a regular file.");
  const destinationHandle = await openRegularFile(destinationPath);
  try {
    const actual = await hashFileHandle(
      destinationHandle,
      BigInt(destinationStat.size),
      options.signal,
    );
    if (actual !== expectedDestinationSha256)
      throw new Error("Managed destination changed outside RockSync.");
  } finally {
    await destinationHandle.close();
  }
  const recoveryRoot = path.resolve(recoveryDirectory);
  await assertNoLinkComponents(destinationRoot, recoveryRoot, true);
  await fs.mkdir(recoveryRoot, { recursive: true });
  await assertNoLinkComponents(destinationRoot, recoveryRoot, false);
  const backupPath = path.join(recoveryRoot, ...relativePath.split("/"));
  await copyVerifiedFile(destinationRoot, recoveryRoot, relativePath, {
    signal: options.signal,
    expectedSourceSha256: expectedDestinationSha256,
    onTemporaryPath: options.onTemporaryPath,
    onActivity: () => options.onActivity?.("backup", 0n),
    beforeCommit: options.assertCurrentDevice,
    assertCurrentDevice: options.assertCurrentDevice,
  });
  await options.onBackupPath?.(backupPath);
  await assertNoLinkComponents(destinationRoot, destinationPath, false);
  const existing = await openRegularFile(destinationPath);
  try {
    if (
      (await hashFileHandle(existing, BigInt(destinationStat.size), options.signal)) !==
      expectedDestinationSha256
    )
      throw new Error("The replacement target changed while it was being backed up.");
  } finally {
    await existing.close();
  }
  checkCancelled(options.signal);
  await options.assertCurrentDevice?.();
  await fs.unlink(destinationPath);
  try {
    const result = await copyVerifiedFile(sourceRoot, destinationRoot, relativePath, options);
    return { ...result, backupPath };
  } catch (error) {
    // A different file may now occupy the original path. Roll back only into
    // a vacant destination on the same device. Keep the backup on any failure.
    try {
      await options.assertCurrentDevice?.();
      await copyVerifiedFile(recoveryRoot, destinationRoot, relativePath, {
        expectedSourceSha256: expectedDestinationSha256,
        beforeCommit: options.assertCurrentDevice,
        assertCurrentDevice: options.assertCurrentDevice,
      });
    } catch {
      // Recovery will offer the journalled backup.
    }
    throw error;
  }
}
