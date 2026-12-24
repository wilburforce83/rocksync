import { promises as fs } from "node:fs";
import type { MountedVolume } from "../shared/types";

// Track the lifetime of a continuously observed volume, independently of
// changing free space and inventory on unrelated players.
export class Mounts {
  private readonly live = new Map<string, symbol>();
  observe(volumes: MountedVolume[]) {
    const available = new Set(
      volumes.filter((v) => v.identityConfidence === "high" && !v.isReadOnly).map((v) => v.id),
    );
    for (const id of this.live.keys()) if (!available.has(id)) this.live.delete(id);
    for (const id of available) if (!this.live.has(id)) this.live.set(id, Symbol());
  }
  async bind(volume: MountedVolume, roots: string[]) {
    const token = this.live.get(volume.id);
    if (!token) throw new Error("Cannot verify the selected mount.");
    const inspect = async () =>
      Promise.all(
        roots.map(async (root) => {
          const stat = await fs.lstat(root, { bigint: true });
          if (!stat.isDirectory() || stat.isSymbolicLink())
            throw new Error("The authorised folder changed.");
          return stat.dev + "/" + stat.ino;
        }),
      );
    const original = await inspect();
    return async () => {
      const current = await inspect();
      if (
        this.live.get(volume.id) !== token ||
        current.some((identity, i) => identity !== original[i])
      )
        throw new Error(
          "A device or library mount changed. Reconnect and check the selection again.",
        );
    };
  }
}
