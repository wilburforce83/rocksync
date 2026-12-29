import { fileVersion } from "../filesystem/version";
import { randomUUID } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import path from "node:path";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { openRegularFile } from "../filesystem/open";
import type { CopyCheckpoint, CopyPhase, PairDetails, TransferMethod } from "../shared/types";
import { moveExclusive, streamFile } from "./io";

export interface CopyOptions {
  method?: TransferMethod;
  onActivity?: (phase: CopyPhase, bytes: bigint) => void;
  signal?: AbortSignal;
  expectedSourceSha256?: string;
  sourceModifiedAtMs?: number;
  sourceChangedAtMs?: number;
  expectedBytes?: bigint;
  onTemporaryPath?: (temporaryPath: string) => void | Promise<void>;
  onBackupPath?: (backupPath: string) => void | Promise<void>;
  onCheckpoint?: (copy: CopyCheckpoint) => Promise<void>;
  beforeCommit?: () => void | Promise<void>;
  beforeFallback?: () => Promise<void>;
  assertCurrentDevice?: () => Promise<void>;
}

export interface CopyResult extends PairDetails {
  relativePath: string;
  bytes: bigint;
  sha256: string;
  backupPath?: string;
}

function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Sync cancelled.");
}

export function fileIdentity(stat: Stats) {
  return stat.ino && stat.birthtimeMs > 0
    ? [stat.dev, stat.ino, stat.birthtimeMs].join("/")
    : undefined;
}

function checkVersion(expected: Stats, actual: Stats) {
  if (
    !actual.isFile() ||
    actual.isSymbolicLink() ||
    actual.dev !== expected.dev ||
    actual.ino !== expected.ino ||
    actual.size !== expected.size ||
    actual.mtimeMs !== expected.mtimeMs ||
    actual.ctimeMs !== expected.ctimeMs
  )
    throw new Error("The file changed during transfer.");
}

async function syncDirectory(directory: string) {
  if (process.platform === "win32") return;
  const handle = await fs.open(directory, "r");
  try {
    await handle.sync();
  } catch (error) {
    if (!["ENOTSUP", "EINVAL", "EBADF"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  } finally {
    await handle.close();
  }
}

async function ensureDirectory(root: string, directory: string) {
  await assertNoLinkComponents(root, root, false);
  await assertNoLinkComponents(root, directory, true);
  await fs.mkdir(directory, { recursive: true });
  await assertNoLinkComponents(root, directory, false);
}

export async function assertVacant(target: string) {
  try {
    await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Error("Destination exists. No-clobber add refused.");
}

async function verifiedHandle(
  file: fs.FileHandle,
  bytes: bigint,
  sha256: string,
  options: CopyOptions,
  phase: CopyPhase,
) {
  const before = await file.stat();
  const actual = await streamFile(file, undefined, options.signal, (n) =>
    options.onActivity?.(phase, n),
  );
  if (actual.bytes !== bytes || actual.sha256 !== sha256)
    throw new Error("Destination verification failed.");
  checkVersion(before, await file.stat());
  return before;
}

// For a reviewed space-reclaiming removal, keep the verified library original.
// No folder deletion, staging space or overwrite-capable rename is involved.
export async function removeVerifiedCopy(
  libraryRoot: string,
  deviceRoot: string,
  relativePath: string,
  bytes: bigint,
  hash: string,
  options: CopyOptions & { beforeCommit: () => Promise<void>; ownsCopy: () => boolean },
) {
  await assertNoLinkComponents(libraryRoot, libraryRoot, false);
  const source = resolveAuthorisedPath(libraryRoot, relativePath);
  const target = resolveAuthorisedPath(deviceRoot, relativePath);
  await assertNoLinkComponents(libraryRoot, source, false);
  const library = await openRegularFile(source);
  try {
    const original = await verifiedHandle(library, bytes, hash, options, "checking-file");
    await assertNoLinkComponents(deviceRoot, target, false);
    const device = await openRegularFile(target);
    try {
      const copy = await verifiedHandle(device, bytes, hash, options, "checking-file");
      if (copy.dev === original.dev && copy.ino === original.ino)
        throw new Error("Removal would affect the library original.");
      await options.beforeCommit();
      await assertNoLinkComponents(libraryRoot, libraryRoot, false);
      await assertNoLinkComponents(libraryRoot, source, false);
      checkVersion(original, await fs.lstat(source));
      await assertNoLinkComponents(deviceRoot, target, false);
      checkVersion(copy, await fs.lstat(target));
      checkCancelled(options.signal);
      if (!options.ownsCopy()) throw new Error("Device copy is no longer managed.");
      await fs.unlink(target);
    } finally {
      await device.close();
    }
    await syncDirectory(path.dirname(target));
  } finally {
    await library.close();
  }
}

// A library-missing resolution can remove only the device copy. The source is
// intentionally absent, so verify the current device bytes against the last
// managed hash and ownership record before unlinking it.
export async function removeVerifiedOrphanCopy(
  deviceRoot: string,
  relativePath: string,
  bytes: bigint,
  hash: string,
  options: CopyOptions & { beforeCommit: () => Promise<void>; ownsCopy: () => boolean },
) {
  const target = resolveAuthorisedPath(deviceRoot, relativePath);
  await assertNoLinkComponents(deviceRoot, target, false);
  const device = await openRegularFile(target);
  try {
    const copy = await verifiedHandle(device, bytes, hash, options, "checking-file");
    await options.beforeCommit();
    await assertNoLinkComponents(deviceRoot, target, false);
    checkVersion(copy, await fs.lstat(target));
    checkCancelled(options.signal);
    if (!options.ownsCopy()) throw new Error("Device copy is no longer managed.");
    await fs.unlink(target);
  } finally {
    await device.close();
  }
  await syncDirectory(path.dirname(target));
}

async function copyVerifiedFileInternal(
  sourceRoot: string,
  sourceRelativePath: string,
  destinationRoot: string,
  destinationRelativePath: string,
  options: CopyOptions = {},
): Promise<CopyResult> {
  let method = options.method ?? "staged";
  const direct = method === "direct";
  if (direct && !options.onCheckpoint)
    throw new Error("Direct creation requires a durable journal.");
  const sourcePath = resolveAuthorisedPath(sourceRoot, sourceRelativePath);
  const destination = resolveAuthorisedPath(destinationRoot, destinationRelativePath);
  const directory = path.dirname(destination);
  checkCancelled(options.signal);
  await assertNoLinkComponents(sourceRoot, sourcePath, false);
  await assertNoLinkComponents(destinationRoot, destination, true);
  await assertVacant(destination);
  const source = await openRegularFile(sourcePath);
  const stage = direct ? destination : path.join(directory, ".rocksync-tmp-" + randomUUID());
  let created: Stats | undefined;
  let output: fs.FileHandle | undefined;
  let moved = false;
  const checkpoint = async (step: CopyCheckpoint["step"], sha256?: string) => {
    await options.onCheckpoint?.({
      method,
      step,
      sha256,
      identity: created && fileIdentity(created),
      destination: destinationRelativePath,
    });
  };
  try {
    const initial = await source.stat();
    if (
      (options.sourceModifiedAtMs !== undefined &&
        options.sourceModifiedAtMs !== initial.mtimeMs) ||
      (options.sourceChangedAtMs !== undefined && options.sourceChangedAtMs !== initial.ctimeMs) ||
      (options.expectedBytes !== undefined && options.expectedBytes !== BigInt(initial.size))
    )
      throw new Error("The source changed after review.");
    const checkSource = async () => {
      checkVersion(initial, await source.stat());
      await assertNoLinkComponents(sourceRoot, sourcePath, false);
      checkVersion(initial, await fs.lstat(sourcePath));
    };
    await ensureDirectory(destinationRoot, directory);
    if (!direct) await options.onTemporaryPath?.(stage);
    await checkpoint("intent");
    await options.assertCurrentDevice?.();
    await assertNoLinkComponents(destinationRoot, directory, false);
    checkCancelled(options.signal);
    output = await fs.open(stage, "wx+");
    created = await output.stat();
    await checkpoint("created");
    const copied = await streamFile(source, output, options.signal, (n) =>
      options.onActivity?.(direct ? "writing" : "staging", n),
    );
    if (
      copied.bytes !== BigInt(initial.size) ||
      (options.expectedSourceSha256 && options.expectedSourceSha256 !== copied.sha256)
    )
      throw new Error("Source hash or size does not match the reviewed plan.");
    await output.utimes(initial.atime, initial.mtime).catch(() => undefined);
    await output.sync();
    // Some filesystems adjust birth time when preserving an older mtime.
    // Refresh from the owned handle, never by looking up the path.
    created = await output.stat();
    await checkSource();
    await checkpoint("flushed", copied.sha256);
    if (!direct) {
      await output.close();
      output = await openRegularFile(stage);
      const reopened = await output.stat();
      if (created.ino !== reopened.ino || created.dev !== reopened.dev)
        throw new Error("Temporary file changed.");
    }
    const verified = await verifiedHandle(
      output,
      copied.bytes,
      copied.sha256,
      options,
      direct ? "checking-file" : "checking-stage",
    );
    await options.beforeCommit?.();
    await checkSource();
    await checkpoint("publishing", copied.sha256);
    await options.assertCurrentDevice?.();
    await assertNoLinkComponents(destinationRoot, directory, false);
    checkVersion(verified, await fs.lstat(stage));
    checkCancelled(options.signal);
    let publishedStat = verified;
    if (method === "rename") {
      const status = await moveExclusive(stage, destination);
      if (status === "ok") {
        moved = true;
        const final = await fs.lstat(destination);
        publishedStat = final;
        if (!final.isFile() || final.size !== verified.size || final.dev !== verified.dev)
          throw new Error("Unable to confirm publication.");
        if (
          !fileIdentity(verified) ||
          fileIdentity(final) !== fileIdentity(verified) ||
          final.mtimeMs !== verified.mtimeMs
        ) {
          const published = await openRegularFile(destination);
          try {
            const stat = await verifiedHandle(
              published,
              copied.bytes,
              copied.sha256,
              { ...options, signal: undefined },
              "checking-file",
            );
            checkVersion(stat, await fs.lstat(destination));
          } finally {
            await published.close();
          }
        }
      } else {
        if (!options.beforeFallback)
          throw new Error("Exclusive moves unavailable. Review capacity again.");
        await options.beforeFallback();
        method = "staged";
        await checkpoint("publishing", copied.sha256);
      }
    }
    if (method === "staged") {
      // Only a definitive unsupported result may fall back to another write.
      await options.assertCurrentDevice?.();
      await assertNoLinkComponents(destinationRoot, directory, false);
      checkVersion(verified, await fs.lstat(stage));
      checkCancelled(options.signal);
      const final = await fs.open(destination, "wx+");
      try {
        const second = await streamFile(output, final, options.signal, (n) =>
          options.onActivity?.("writing", n),
        );
        if (second.sha256 !== copied.sha256 || second.bytes !== copied.bytes)
          throw new Error("Staged file changed.");
        await final.utimes(initial.atime, initial.mtime).catch(() => undefined);
        await final.sync();
        const stat = await verifiedHandle(
          final,
          copied.bytes,
          copied.sha256,
          options,
          "checking-file",
        );
        checkVersion(stat, await fs.lstat(destination));
        publishedStat = stat;
      } finally {
        await final.close();
      }
    }
    await syncDirectory(directory);
    await options.assertCurrentDevice?.();
    await assertNoLinkComponents(destinationRoot, destination, false);
    const committed = await fs.lstat(destination);
    checkVersion(publishedStat, committed);
    await checkpoint("verified", copied.sha256);
    return {
      relativePath: destinationRelativePath,
      ...copied,
      sourceVersion: fileVersion(initial),
      deviceVersion: fileVersion(committed),
      sourceModifiedAtMs: initial.mtimeMs,
      deviceModifiedAtMs: committed.mtimeMs,
    };
  } finally {
    await source.close();
    await output?.close().catch(() => undefined);
    // Never delete a visible song on an uncertain failure. Recovery offers to
    // keep it unmanaged. Only our own private stage is eligible for disposal.
    if (!direct && !moved && created && fileIdentity(created)) {
      try {
        await options.assertCurrentDevice?.();
        await assertNoLinkComponents(destinationRoot, stage, false);
        const current = await fs.lstat(stage);
        if (current.isFile() && fileIdentity(created) === fileIdentity(current))
          await fs.unlink(stage);
      } catch {
        /* retain the journalled path if the device disappears */
      }
    }
  }
}

export function copyVerifiedFile(
  sourceRoot: string,
  destinationRoot: string,
  relativePath: string,
  options: CopyOptions = {},
) {
  return copyVerifiedFileInternal(sourceRoot, relativePath, destinationRoot, relativePath, options);
}
export function copyVerifiedFileBetween(
  sourceRoot: string,
  sourceRelativePath: string,
  destinationRoot: string,
  destinationRelativePath: string,
  options: CopyOptions = {},
) {
  if (options.method === "direct")
    throw new Error("Direct creation is limited to outbound additions.");
  return copyVerifiedFileInternal(
    sourceRoot,
    sourceRelativePath,
    destinationRoot,
    destinationRelativePath,
    options,
  );
}

// Move the original itself into rollback storage. Never unlink the public
// path after a separate hash check, even when the user approved a removal.
export async function parkManaged(
  root: string,
  relativePath: string,
  expected: string,
  recoveryRoot: string,
  options: CopyOptions,
) {
  const file = resolveAuthorisedPath(root, relativePath);
  const backup = resolveAuthorisedPath(recoveryRoot, relativePath);
  await assertNoLinkComponents(root, file, false);
  const original = await openRegularFile(file);
  let initial: Stats;
  try {
    initial = await original.stat();
    await verifiedHandle(original, BigInt(initial.size), expected, options, "backup");
  } finally {
    await original.close();
  }
  await ensureDirectory(root, path.dirname(backup));
  await assertVacant(backup);
  await options.onBackupPath?.(backup);
  await options.assertCurrentDevice?.();
  await assertNoLinkComponents(root, file, false);
  await assertNoLinkComponents(root, path.dirname(backup), false);
  checkVersion(initial, await fs.lstat(file));
  checkCancelled(options.signal);
  if ((await moveExclusive(file, backup)) !== "ok")
    throw new Error("This filesystem cannot safely move the original into recovery.");
  try {
    await syncDirectory(path.dirname(backup));
    await syncDirectory(path.dirname(file));
    await options.assertCurrentDevice?.();
    const parked = await openRegularFile(backup);
    try {
      const stat = await verifiedHandle(
        parked,
        BigInt(initial.size),
        expected,
        { ...options, signal: undefined },
        "backup",
      );
      checkVersion(stat, await fs.lstat(backup));
    } finally {
      await parked.close();
    }
    return backup;
  } catch (error) {
    try {
      await options.assertCurrentDevice?.();
      await assertNoLinkComponents(root, backup, false);
      await assertNoLinkComponents(root, path.dirname(file), false);
      await moveExclusive(backup, file);
    } catch {
      /* preserve both versions on a collision */
    }
    throw error;
  }
}

export async function updateVerifiedFile(
  sourceRoot: string,
  destinationRoot: string,
  relativePath: string,
  expectedDestinationSha256: string,
  recoveryDirectory: string,
  options: CopyOptions = {},
): Promise<CopyResult> {
  if (options.method === "direct") throw new Error("Direct creation cannot replace a file.");
  const backupPath = await parkManaged(
    destinationRoot,
    relativePath,
    expectedDestinationSha256,
    recoveryDirectory,
    options,
  );
  try {
    const result = await copyVerifiedFile(sourceRoot, destinationRoot, relativePath, options);
    return { ...result, backupPath };
  } catch (error) {
    try {
      await options.assertCurrentDevice?.();
      await copyVerifiedFile(recoveryDirectory, destinationRoot, relativePath, {
        method: "rename",
        expectedSourceSha256: expectedDestinationSha256,
        assertCurrentDevice: options.assertCurrentDevice,
      });
    } catch {
      /* never overwrite a late arrival */
    }
    throw error;
  }
}
