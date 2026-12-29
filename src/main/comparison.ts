import path from "node:path";
import { matchesInventory } from "../domain/inventory";
import { isDeferred } from "../domain/planner";
import { pathIdentity, selectionLookup } from "../domain/selection";
import { assertNoLinkComponents } from "../filesystem/paths";
import { sha256File } from "../filesystem/scan";
import { describeVolume } from "../sync/io";
import type {
  FileEvidence,
  HashStats,
  ManagedEntry,
  PlanMode,
  PlanProgress,
  ScanResult,
  SelectionRule,
} from "../shared/types";

interface Comparison {
  mode: PlanMode;
  library: ScanResult;
  device: ScanResult;
  libraryKey: string;
  managed: ManagedEntry[];
  rules: SelectionRule[];
  required: ReadonlySet<string>;
  deferred: ReadonlySet<string>;
  removal?: ReadonlySet<string>;
  progress: (value: PlanProgress) => void;
  signal: AbortSignal;
  playlistCache?: Map<string, { version: string; sha256: string }>;
  profileId: string;
}

function inventory(scan: ScanResult) {
  if (!scan.complete) throw new Error("A complete scan is required before a plan can be built.");
  // Keep the original spellings for I/O and the planner's collision checks.
  const files = new Map<string, FileEvidence>();
  for (const entry of scan.entries)
    if (entry.kind === "file") files.set(entry.relativePath, { ...entry, sha256: undefined });
  return files;
}

// A routine check must not restart indexing or interrupt local playback if
// nothing in the library has changed.
export function sameListing(before: ScanResult, after: ScanResult) {
  return (
    before.complete &&
    after.complete &&
    before.root === after.root &&
    before.entries.length === after.entries.length &&
    before.entries.every((a, i) => {
      const b = after.entries[i];
      return (
        a.relativePath === b.relativePath &&
        a.kind === b.kind &&
        a.status === b.status &&
        a.bytes === b.bytes &&
        a.modifiedAtMs === b.modifiedAtMs &&
        (a.kind !== "file" ||
          (b.kind === "file" && a.changedAtMs === b.changedAtMs && a.version === b.version))
      );
    })
  );
}

export function indexEvidence(files: Map<string, FileEvidence>) {
  return new Map([...files].map(([name, file]) => [pathIdentity(name), file]));
}

// If one reader fails, stop and drain its sibling before releasing the
// planning lock. No worker can continue reporting into the next review.
export async function readBoth<T>(
  signal: AbortSignal,
  library: (signal: AbortSignal) => Promise<T>,
  device: (signal: AbortSignal) => Promise<T>,
) {
  const stop = new AbortController();
  const combined = AbortSignal.any([signal, stop.signal]);
  const reads = [library(combined), device(combined)] as const;
  try {
    return await Promise.all(reads);
  } catch (error) {
    stop.abort();
    await Promise.allSettled(reads);
    throw error;
  }
}

export async function compareInventories(input: Comparison) {
  const { mode, required, removal, signal } = input;
  signal.throwIfAborted();
  const library = inventory(input.library);
  const device = inventory(input.device);
  const sources = indexEvidence(library);
  const copies = indexEvidence(device);
  const prior = new Map(input.managed.map((p) => [pathIdentity(p.relativePath), p]));
  const selected = selectionLookup(input.rules);
  const inventoryOnly = new Set<string>();
  const scope = removal
    ? new Set([...removal].map(pathIdentity))
    : mode === "playlist"
      ? required
      : undefined;
  const needsHash = (file: FileEvidence, player: boolean) => {
    const key = pathIdentity(file.relativePath);
    if (scope) return scope.has(key);
    if (mode === "add-only") return false;
    if (mode === "full") return true;
    if (isDeferred(key, input.deferred)) return false;
    const l = sources.get(key);
    const d = copies.get(key);
    const previous = prior.get(key);
    // New files are read during the verified transfer. Restores and imports
    // get an explicit fingerprint for their review.
    if (!d) return !!previous && (selected(key) || required.has(key));
    if (!l) return player && !previous;
    if (
      previous &&
      (selected(key) || required.has(key)) &&
      matchesInventory(l, d, previous, input.libraryKey)
    ) {
      inventoryOnly.add(key);
      return false;
    }
    return true;
  };
  const left = [...library.values()].filter((file) => needsHash(file, false));
  const right = [...device.values()].filter((file) => needsHash(file, true));
  let completed = 0;
  let last = -Infinity;
  const total = left.length + right.length;
  const reads = {
    library: { files: input.library.fileCount, hashed: 0, bytes: 0n, elapsedMs: 0 },
    device: { files: input.device.fileCount, hashed: 0, bytes: 0n, elapsedMs: 0 },
  };
  if (total)
    input.progress({ phase: left.length ? "hashing-library" : "hashing-device", completed, total });
  async function read(scan: ScanResult, entries: FileEvidence[], stop: AbortSignal) {
    const start = performance.now();
    const stats: HashStats = reads[scan.rootKind];
    const caps =
      mode === "playlist" && entries.length ? await describeVolume(scan.root) : undefined;
    const cache = caps?.exclusive && !caps.fat && !caps.exfat ? input.playlistCache : undefined;
    for (const item of entries) {
      stop.throwIfAborted();
      const name = path.resolve(scan.root, ...item.relativePath.split("/"));
      const previous = prior.get(pathIdentity(item.relativePath));
      const version = cache && !previous?.needsCheck && item.version;
      const key = version && JSON.stringify([input.profileId, scan.rootKind, name]);
      if (key && version && cache) {
        const saved = cache.get(key);
        if (saved?.version === version) item.sha256 = saved.sha256;
        else if (previous?.bytes === item.bytes && previous.libraryKey === input.libraryKey)
          item.sha256 =
            scan.rootKind === "library"
              ? previous.sourceVersion === version
                ? previous.sourceSha256
                : undefined
              : previous.deviceVersion === version
                ? previous.deviceSha256
                : undefined;
      }
      if (!item.sha256) {
        await assertNoLinkComponents(scan.root, name, false);
        item.sha256 = await sha256File(name, stop, item, scan.rootKind);
        stats.bytes += item.bytes;
        stats.hashed++;
        if (key && version && cache) {
          if (cache.size >= 50000) cache.delete(cache.keys().next().value!);
          cache.set(key, { version, sha256: item.sha256 });
        }
      }
      completed++;
      const now = performance.now();
      stats.elapsedMs = now - start;
      if (completed === total || now - last >= 100) {
        last = now;
        input.progress({
          phase: scan.rootKind === "device" ? "hashing-device" : "hashing-library",
          completed,
          total,
          relativePath: item.relativePath,
          reads: { library: { ...reads.library }, device: { ...reads.device } },
        });
      }
    }
    stats.elapsedMs = performance.now() - start;
    return stats;
  }
  const [libraryStats, deviceStats] = await readBoth(
    signal,
    (stop) => read(input.library, left, stop),
    (stop) => read(input.device, right, stop),
  );
  signal.throwIfAborted();
  if (mode === "playlist") {
    for (const files of [library, device])
      for (const name of files.keys()) if (!required.has(pathIdentity(name))) files.delete(name);
  }
  return { library, device, inventoryOnly, libraryStats, deviceStats };
}
