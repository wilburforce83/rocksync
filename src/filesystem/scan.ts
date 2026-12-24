import { createHash, randomUUID } from "node:crypto";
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
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("Scan cancelled.");
}

export async function scanDirectory(root: string, options: ScanOptions): Promise<ScanResult> {
  const rootPath = path.resolve(root);
  const generationId = randomUUID();
  const entries: ScanEntry[] = [];
  const errors: Array<{ relativePath: string; message: string }> = [];
  let fileCount = 0;
  let folderCount = 0;
  let totalBytes = 0n;

  const rootStat = await fs.lstat(rootPath);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error("The selected root is not a real directory.");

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
    directoryEntries.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
    );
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
          status: "complete",
        };
        entries.push(file);
        fileCount += 1;
        totalBytes += file.bytes;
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

export async function sha256File(filePath: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  const handle = await openRegularFile(filePath);
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    while (true) {
      checkCancelled(signal);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}
