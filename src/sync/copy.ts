import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { openRegularFile } from "../filesystem/open";

const CHUNK_SIZE = 1024 * 1024;

export interface CopyOptions {
  signal?: AbortSignal;
  expectedDestinationSha256?: string;
  expectedSourceSha256?: string;
  recoveryDirectory?: string;
  onTemporaryPath?: (temporaryPath: string) => void | Promise<void>;
  onBackupPath?: (backupPath: string) => void | Promise<void>;
  beforeCommit?: () => void | Promise<void>;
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
      written += result.bytesWritten;
    }
    position += bytesRead;
    total += BigInt(bytesRead);
  }
  return { bytes: total, sha256: hash.digest("hex") };
}

async function hashFileHandle(
  file: fs.FileHandle,
  expectedBytes: bigint,
  signal?: AbortSignal,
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
  }
  if (total !== expectedBytes) throw new Error("Destination size changed during verification.");
  return hash.digest("hex");
}

async function copyToExclusiveDestination(
  tempPath: string,
  destinationPath: string,
  expectedBytes: bigint,
  expectedSha256: string,
  signal?: AbortSignal,
): Promise<void> {
  const source = await openRegularFile(tempPath);
  let destination: fs.FileHandle | undefined;
  let destinationCreated = false;
  try {
    destination = await fs.open(destinationPath, "wx");
    destinationCreated = true;
    const copied = await hashAndCopy(source, destination, signal);
    await destination.sync();
    if (copied.bytes !== expectedBytes || copied.sha256 !== expectedSha256)
      throw new Error("Final destination verification failed.");
  } catch (error) {
    await destination?.close().catch(() => undefined);
    if (destinationCreated) await fs.rm(destinationPath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await source.close();
    await destination?.close().catch(() => undefined);
  }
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
  try {
    temp = await fs.open(tempPath, "wx");
    await options.onTemporaryPath?.(tempPath);
    const copied = await hashAndCopy(source, temp, options.signal);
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
      const verifiedHash = await hashFileHandle(verifiedTemp, copied.bytes, options.signal);
      if (verifiedHash !== copied.sha256) throw new Error("Temporary file verification failed.");
      if (options.expectedSourceSha256 && verifiedHash !== options.expectedSourceSha256)
        throw new Error("Source hash does not match the reviewed plan.");
    } finally {
      await verifiedTemp.close();
    }
    await options.beforeCommit?.();
    await copyToExclusiveDestination(
      tempPath,
      destinationPath,
      copied.bytes,
      copied.sha256,
      options.signal,
    );
    await fs
      .utimes(destinationPath, sourceStatBefore.atime, sourceStatBefore.mtime)
      .catch(() => undefined);
    return { relativePath: destinationRelativePath, bytes: copied.bytes, sha256: copied.sha256 };
  } finally {
    await source.close();
    await temp?.close().catch(() => undefined);
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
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
  });
  await options.onBackupPath?.(backupPath);
  await fs.rm(destinationPath);
  try {
    const result = await copyVerifiedFile(sourceRoot, destinationRoot, relativePath, options);
    return { ...result, backupPath };
  } catch (error) {
    await fs.rm(destinationPath, { force: true }).catch(() => undefined);
    await copyVerifiedFile(recoveryRoot, destinationRoot, relativePath, {
      signal: options.signal,
    }).catch(() => undefined);
    throw error;
  }
}
