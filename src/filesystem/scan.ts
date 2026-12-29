import { fileVersion } from "./version";
import { streamFile } from "../sync/io";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  DirectoryEvidence,
  FileEvidence,
  ScanEntry,
  ScanResult,
  ScanRootKind,
} from "../shared/types";
import { isAllowedMusicFile, isProtectedComponent, validateRelativePath } from "./path-guard";
import { openRegularFile } from "./open";

export interface ScanOptions {
  rootKind: ScanRootKind;
  includeAllFiles?: boolean;
  signal?: AbortSignal;
  onProgress?: (filesFound: number) => void;
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("Scan cancelled.");
}

export async function scanDirectory(root: string, options: ScanOptions): Promise<ScanResult> {
  const rootPath = path.resolve(root);
  const generationId = randomUUID();
  const entries: ScanEntry[] = [];
  const errors: Array<{ relativePath: string; message: string }> = [];
  let lastReport = Date.now();
  let fileCount = 0;
  let folderCount = 0;
  let totalBytes = 0n;

  const rootStat = await fs.lstat(rootPath);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error("The selected root is not a real directory.");

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  async function visit(absolutePath: string, relativePath: string): Promise<void> {
    checkCancelled(options.signal);
    let directoryEntries;
    try {
      directoryEntries = await fs.readdir(absolutePath, { withFileTypes: true });
    } catch (error) {
      errors.push({
        relativePath,
        message: error instanceof Error ? error.message : "Unable to enumerate directory.",
      });
      return;
    }
    directoryEntries.sort((a, b) => collator.compare(a.name, b.name));
    for (const entry of directoryEntries) {
      checkCancelled(options.signal);
      if (
        isProtectedComponent(entry.name) ||
        entry.name === ".rocksync-device.json" ||
        entry.name.startsWith(".")
      )
        continue;
      const childRelative = relativePath ? `${relativePath}/${entry.name}` : entry.name;
      const safe = validateRelativePath(childRelative);
      if (!safe.ok) {
        errors.push({ relativePath: childRelative, message: safe.reason });
        continue;
      }
      const childAbsolute = path.join(absolutePath, entry.name);
      if (entry.isSymbolicLink()) {
        errors.push({ relativePath: childRelative, message: "Symbolic links are not followed." });
        continue;
      }
      if (entry.isDirectory()) {
        const directory: DirectoryEvidence = {
          relativePath: childRelative,
          kind: "directory",
          bytes: 0n,
          modifiedAtMs: 0,
          status: "complete",
        };
        try {
          const stat = await fs.lstat(childAbsolute);
          directory.modifiedAtMs = stat.mtimeMs;
          entries.push(directory);
          folderCount += 1;
          await visit(childAbsolute, childRelative);
        } catch (error) {
          errors.push({
            relativePath: childRelative,
            message: error instanceof Error ? error.message : "Unable to read directory.",
          });
        }
        continue;
      }
      if (!entry.isFile()) {
        errors.push({ relativePath: childRelative, message: "Special files are not included." });
        continue;
      }
      if (!options.includeAllFiles && !isAllowedMusicFile(childRelative)) continue;
      try {
        const stat = await fs.lstat(childAbsolute);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          errors.push({
            relativePath: childRelative,
            message: "The file changed into a link or special file.",
          });
          continue;
        }
        const file: FileEvidence = {
          relativePath: childRelative,
          kind: "file",
          bytes: BigInt(stat.size),
          modifiedAtMs: stat.mtimeMs,
          changedAtMs: stat.ctimeMs,
          version: fileVersion(stat),
          status: "complete",
        };
        entries.push(file);
        fileCount += 1;
        totalBytes += file.bytes;
        if (options.onProgress && Date.now() - lastReport >= 250) {
          lastReport = Date.now();
          options.onProgress(fileCount);
        }
      } catch (error) {
        errors.push({
          relativePath: childRelative,
          message: error instanceof Error ? error.message : "Unable to inspect file.",
        });
      }
    }
  }

  await visit(rootPath, "");
  return {
    generationId,
    root: rootPath,
    rootKind: options.rootKind,
    complete: errors.length === 0,
    entries,
    errors,
    fileCount,
    folderCount,
    totalBytes,
    scannedAtMs: Date.now(),
  };
}

export async function sha256File(
  filePath: string,
  signal?: AbortSignal,
  evidence?: FileEvidence,
  comparisonRoot?: ScanRootKind,
): Promise<string> {
  checkCancelled(signal);
  const handle = await openRegularFile(filePath);
  try {
    const result = await streamFile(handle, undefined, signal, undefined, comparisonRoot);
    if (evidence) {
      const stat = await handle.stat();
      if (
        result.bytes !== evidence.bytes ||
        stat.mtimeMs !== evidence.modifiedAtMs ||
        stat.ctimeMs !== evidence.changedAtMs ||
        fileVersion(stat) !== evidence.version
      )
        throw new Error("A file changed during comparison. Scan again.");
    }
    return result.sha256;
  } finally {
    await handle.close();
  }
}
