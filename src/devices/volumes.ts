import { promises as fs } from "node:fs";
import path from "node:path";
import { list } from "drivelist";
import type { MountedVolume } from "../shared/types";
import { readCapacity } from "../filesystem/space";

export async function listMountedVolumes(): Promise<MountedVolume[]> {
  const drives = await list();
  const volumes: MountedVolume[] = [];
  for (const drive of drives) {
    const volumeIdentity = drive.devicePath ?? drive.device;
    for (const mountpoint of drive.mountpoints) {
      const mountPath = path.resolve(mountpoint.path);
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
        id: `${volumeIdentity}:${mountPath}`,
        volumeIdentity,
        label: mountpoint.label || drive.description || mountPath,
        mountPath,
        isRemovable: drive.isRemovable,
        isSystem: drive.isSystem,
        isReadOnly: drive.isReadOnly,
        totalBytes: capacity?.capacityBytes,
        freeBytes: capacity?.freeBytes,
        rockboxIndicator,
      });
    }
  }
  return volumes.filter((volume) => !volume.isSystem);
}
