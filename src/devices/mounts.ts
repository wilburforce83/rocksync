import { promises as fs } from "node:fs";
import type { MountedVolume } from "../shared/types";

interface Lifetime {
  mountPath: string;
  identity: string;
  ended?: string;
}

function reasonForChange(token: Lifetime, volumes?: MountedVolume[]) {
  if (!volumes) return "RockSync could not check mounted devices. Refresh devices and try again.";
  const current = volumes.find((v) => v.mountPath === token.mountPath);
  if (!current) return "The device mount changed. Reconnect the player and review changes again.";
  if (current.isReadOnly) return "The device is now read-only. Check its write protection.";
  if (current.identityConfidence !== "high" || !current.volumeIdentity)
    return "RockSync could not verify the device ID. Wait for the player to finish writing, then refresh devices.";
  if (current.volumeIdentity !== token.identity)
    return "A different volume is mounted here. Reconnect the original player.";
  return "The device identity is ambiguous. Connect only the intended player and refresh devices.";
}

async function folderIdentity(root: string, label: string) {
  const stat = await fs.lstat(root, { bigint: true }).catch(() => undefined);
  if (!stat?.isDirectory() || stat.isSymbolicLink())
    throw new Error(`The ${label} folder is unavailable. Check the volume and folder selection.`);
  return stat.dev + "/" + stat.ino;
}

// An observed removal ends the lifetime permanently, even if the same UUID
// returns at the same path before the next transfer checkpoint.
export class Mounts {
  private live = new Map<string, Lifetime>();

  constructor(
    private readonly pendingCheck: () => Promise<unknown> | undefined = () => undefined,
  ) {}

  observe(volumes: MountedVolume[] | undefined) {
    const next = new Map<string, Lifetime>();
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { volumeIdentity } of volumes ?? []) {
      if (!volumeIdentity) continue;
      if (seen.has(volumeIdentity)) duplicates.add(volumeIdentity);
      seen.add(volumeIdentity);
    }
    for (const volume of volumes ?? []) {
      const { id, mountPath, volumeIdentity: identity } = volume;
      if (
        !identity ||
        duplicates.has(identity) ||
        volume.identityConfidence !== "high" ||
        volume.isReadOnly
      )
        continue;
      const old = this.live.get(id);
      next.set(
        id,
        old?.identity === identity && old.mountPath === mountPath ? old : { mountPath, identity },
      );
    }
    for (const [id, token] of this.live)
      if (next.get(id) !== token) token.ended = reasonForChange(token, volumes);
    this.live = next;
  }

  async bind(volume: MountedVolume, deviceRoot: string, libraryRoot?: string) {
    const token = this.live.get(volume.id);
    if (!token || token.identity !== volume.volumeIdentity || token.mountPath !== volume.mountPath)
      throw new Error("Cannot verify a unique writable device. Refresh devices and try again.");

    const inspect = async () => {
      // A retry is not authorisation to write using the last known identity.
      await this.pendingCheck();
      if (token.ended) throw new Error(token.ended);
      const roots = await Promise.all([
        folderIdentity(deviceRoot, "device"),
        libraryRoot ? folderIdentity(libraryRoot, "library") : undefined,
      ]);
      if (token.ended) throw new Error(token.ended);
      return roots;
    };
    const original = await inspect();
    return async () => {
      const current = await inspect();
      if (current[0] !== original[0])
        throw new Error("The device mount changed. Review the selected player and music folder.");
      if (current[1] !== original[1])
        throw new Error("The library mount changed. Check the library folder and scan again.");
    };
  }
}
