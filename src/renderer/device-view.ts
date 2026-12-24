import type { MountedVolume } from "../shared/types";

function normalisePath(value: string): string {
  const normalised = value.replaceAll("\\", "/").replace(/\/+$/, "");
  return normalised || "/";
}

export function isPathOnVolume(volume: MountedVolume, candidatePath: string): boolean {
  const volumePath = normalisePath(volume.mountPath).toLocaleLowerCase();
  const candidate = normalisePath(candidatePath).toLocaleLowerCase();
  return candidate === volumePath || candidate.startsWith(`${volumePath}/`);
}

export function getVisibleVolumes(
  volumes: MountedVolume[],
  libraryRoot: string | undefined,
  showReadOnly: boolean,
): MountedVolume[] {
  return volumes.filter((volume) => {
    if (!showReadOnly && volume.isReadOnly) return false;
    if (libraryRoot && volume.isRemovable && isPathOnVolume(volume, libraryRoot)) return false;
    return true;
  });
}
