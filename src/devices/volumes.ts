import { promises as fs } from "node:fs";
import path from "node:path";
import { list } from "drivelist";
import type { MountedVolume } from "../shared/types";
import { readCapacity } from "../filesystem/space";
import { identifyMountedVolume } from "./identity";

export async function listMountedVolumes(): Promise<MountedVolume[]> {
  const drives = await list();
  const volumes: MountedVolume[] = [];
  for (const drive of drives) {
    for (const mountpoint of drive.mountpoints) {
      const mountPath = path.resolve(mountpoint.path);
      const identity = await identifyMountedVolume(mountPath, drive.devicePath ?? drive.device);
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
      volumes.push({
        id: `${identity.value ?? "unidentified"}:${mountPath}`,
        volumeIdentity: identity.value,
        identitySource: identity.source,
        identityConfidence: identity.confidence,
        label: mountpoint.label || drive.description || mountPath,
        mountPath,
        isRemovable: drive.isRemovable,
        isSystem: drive.isSystem,
        isReadOnly: drive.isReadOnly,
        totalBytes: capacity?.capacityBytes,
        freeBytes: capacity?.freeBytes,
        allocationUnitBytes: capacity?.allocationUnitBytes,
        rockboxIndicator,
      });
    }
  }
  return volumes.filter((volume) => !volume.isSystem);
}
