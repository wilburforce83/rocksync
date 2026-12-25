import { promises as fs } from "node:fs";
import path from "node:path";
import { list } from "drivelist";
import type { MountedVolume } from "../shared/types";
import { readCapacity } from "../filesystem/space";
import { identifyMountedVolume } from "./identity";

function volumeQuality(volume: MountedVolume): number {
  const identityScore =
    volume.identityConfidence === "high" ? 3 : volume.identityConfidence === "medium" ? 2 : 1;
  return (
    Number(!volume.isReadOnly) * 4 + identityScore + Number(volume.rockboxIndicator === "possible")
  );
}

export function deduplicateMountedVolumes(volumes: MountedVolume[]): MountedVolume[] {
  const unique = new Map<string, MountedVolume>();
  for (const volume of volumes) {
    const key = volume.mountPath.replaceAll("\\", "/").replace(/\/+$/, "").toLocaleLowerCase();
    const current = unique.get(key);
    if (!current || volumeQuality(volume) > volumeQuality(current)) unique.set(key, volume);
  }
  return [...unique.values()];
}

function mountKey(mountPath: string): string {
  return mountPath.replaceAll("\\", "/").replace(/\/+$/, "").toLocaleLowerCase();
}

// Retry a temporarily unavailable UUID once, without inheriting write
// authority from a previous occupant of the same mount path.
export async function confirmVolumes(
  previous: MountedVolume[],
  discovered: MountedVolume[],
  lookup = identifyMountedVolume,
) {
  const strong = new Set(
    previous.filter((v) => v.identityConfidence === "high").map((v) => mountKey(v.mountPath)),
  );
  const result: MountedVolume[] = [];
  for (const volume of discovered) {
    if (volume.identityConfidence !== "high" && strong.has(mountKey(volume.mountPath))) {
      const verified = await lookup(volume.mountPath);
      if (verified.absent) continue;
      if (verified.confidence === "high" && verified.value) {
        result.push({
          ...volume,
          isReadOnly: volume.isReadOnly || verified.readOnly === true,
          id: verified.value + ":" + volume.mountPath,
          volumeIdentity: verified.value,
          identitySource: verified.source,
          identityConfidence: verified.confidence,
        });
        continue;
      }
    }
    result.push(volume);
  }
  return result;
}

export async function listMountedVolumes(): Promise<MountedVolume[]> {
  const drives = await list();
  const volumes: MountedVolume[] = [];
  for (const drive of drives) {
    if (drive.isSystem) continue;
    for (const mountpoint of drive.mountpoints) {
      const mountPath = path.resolve(mountpoint.path);
      const identity = await identifyMountedVolume(mountPath, drive.devicePath ?? drive.device);
      // The mount may have disappeared since drivelist took its snapshot.
      // Never inspect the underlying directory or retry away a known removal.
      if (identity.absent) continue;
      let rockboxIndicator: MountedVolume["rockboxIndicator"] = "not-found";
      try {
        const marker = await fs.lstat(path.join(mountPath, ".rockbox"));
        rockboxIndicator = marker.isDirectory() ? "possible" : "unreadable";
      } catch {
        rockboxIndicator = "not-found";
      }
      let capacity;
      try {
        capacity = await readCapacity(mountPath);
      } catch {
        capacity = undefined;
      }
      const isUSB = drive.isUSB === true || drive.busType?.toUpperCase() === "USB";
      volumes.push({
        id: `${identity.value ?? "unidentified"}:${mountPath}`,
        volumeIdentity: identity.value,
        identitySource: identity.source,
        identityConfidence: identity.confidence,
        label: mountpoint.label || drive.description || mountPath,
        mountPath,
        isRemovable: drive.isRemovable,
        isSystem: drive.isSystem,
        isReadOnly: drive.isReadOnly || identity.readOnly === true,
        isUSB,
        usbDiskName: isUSB ? path.basename(drive.device) : undefined,
        totalBytes: capacity?.capacityBytes,
        freeBytes: capacity?.freeBytes,
        allocationUnitBytes: capacity?.allocationUnitBytes,
        rockboxIndicator,
      });
    }
  }
  return deduplicateMountedVolumes(volumes);
}
