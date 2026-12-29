import type { FileEvidence, ManagedEntry, PairDetails } from "../shared/types";
import { pathIdentity } from "./selection";

// Only eligible to leave an existing pair alone. Never return a digest or
// authorise a copy, adoption, replacement or removal from file details.
export function matchesInventory(
  source: FileEvidence,
  device: FileEvidence,
  prior: ManagedEntry,
  libraryKey?: string,
) {
  if (
    prior.needsCheck ||
    (prior.libraryKey && prior.libraryKey !== libraryKey) ||
    source.status !== "complete" ||
    device.status !== "complete" ||
    !prior.sourceSha256 ||
    prior.sourceSha256 !== prior.deviceSha256 ||
    prior.bytes !== source.bytes ||
    prior.bytes !== device.bytes ||
    (prior.sourceVersion && prior.sourceVersion !== source.version) ||
    (prior.deviceVersion && prior.deviceVersion !== device.version)
  )
    return false;
  if (prior.sourceModifiedAtMs === undefined && prior.deviceModifiedAtMs === undefined) {
    // Older verified copies preserved the source time, subject to FAT rounding.
    return Math.abs(source.modifiedAtMs - device.modifiedAtMs) <= 2000;
  }
  return (
    prior.sourceModifiedAtMs === source.modifiedAtMs &&
    prior.deviceModifiedAtMs === device.modifiedAtMs
  );
}

export function checkedPairs(
  managed: ManagedEntry[],
  library: Map<string, FileEvidence>,
  device: Map<string, FileEvidence>,
) {
  const checks = new Map<string, PairDetails | null>();
  for (const prior of managed) {
    const key = pathIdentity(prior.relativePath);
    const l = library.get(key);
    const d = device.get(key);
    if (!l?.sha256 || !d?.sha256) continue;
    checks.set(
      prior.relativePath,
      l.sha256 === d.sha256 &&
        l.sha256 === prior.sourceSha256 &&
        d.sha256 === prior.deviceSha256 &&
        l.bytes === prior.bytes &&
        d.bytes === prior.bytes
        ? {
            sourceVersion: l.version,
            deviceVersion: d.version,
            sourceModifiedAtMs: l.modifiedAtMs,
            deviceModifiedAtMs: d.modifiedAtMs,
          }
        : null,
    );
  }
  return checks;
}
