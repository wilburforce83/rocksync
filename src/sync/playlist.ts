import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { libraryKey } from "../music/catalogue";
import { digest, existingHash, rockboxBytes, sameStorage } from "../music/rockbox";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { sha256File } from "../filesystem/scan";
import type { PlanOperation, SyncPlan } from "../shared/types";
import { copyVerifiedFile, parkManaged, updateVerifiedFile, type CopyOptions } from "./copy";

export interface CatalogueGrant {
  mount: string;
  directory: string;
  check: (identity?: string) => Promise<string>;
}
export async function publishPlaylist(
  plan: SyncPlan,
  op: PlanOperation,
  music: string,
  grant: CatalogueGrant | undefined,
  options: CopyOptions,
) {
  const info = op.playlist;
  if (
    !grant ||
    !info ||
    info.directory !== grant.directory ||
    info.library !== libraryKey(plan.libraryRoot) ||
    !op.approved ||
    op.method === "direct" ||
    !op.relativePath.endsWith(".m3u8") ||
    op.relativePath.includes("/") ||
    !op.id.startsWith("catalogue:")
  )
    throw new Error("Missing reviewed playlist authorisation.");
  const root = await grant.check(info.identity);
  const file = op.relativePath;
  const recovery = path.join(root, ".rocksync-recovery", plan.id);
  const guard = async () => {
    await options.assertCurrentDevice?.();
    await grant.check(info.identity);
  };
  const verify = async () => {
    const volume = (await fs.lstat(root)).dev;
    const seen = new Set<string>();
    for (const track of info.tracks) {
      if (seen.has(track.path)) continue;
      seen.add(track.path);
      const destination = resolveAuthorisedPath(plan.deviceMusicRoot, track.path);
      await sameStorage(plan.deviceMusicRoot, track.path);
      await assertNoLinkComponents(plan.deviceMusicRoot, destination, false);
      if (
        (await fs.lstat(destination)).dev !== volume ||
        (await sha256File(destination, options.signal)) !== track.sha256
      )
        throw new Error("Playlist deferred. Check the player copy of " + track.path);
    }
    await guard();
  };
  await guard();
  if ((await existingHash(root, file, options.signal)) !== op.expectedDestinationSha256)
    throw new Error("The player playlist changed after review.");
  if (op.action === "retire" && op.expectedDestinationSha256) {
    await parkManaged(root, file, op.expectedDestinationSha256, recovery, {
      ...options,
      assertCurrentDevice: guard,
    });
    await options.beforeCommit?.();
    await guard();
    if (await existingHash(root, file)) throw new Error("The playlist destination is occupied.");
    return { bytes: 0n };
  }
  const bytes = rockboxBytes(
    music,
    grant.directory,
    info.tracks.map((t) => t.path),
  );
  if (digest(bytes) !== op.sourceSha256 || BigInt(bytes.length) !== op.bytes)
    throw new Error("Playlist changed after review.");
  const source = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-publication-"));
  const name = resolveAuthorisedPath(source, file);
  try {
    await fs.writeFile(name, bytes, { flag: "wx", mode: 0o600 });
    const copy: CopyOptions = {
      ...options,
      assertCurrentDevice: guard,
      expectedSourceSha256: op.sourceSha256,
      expectedBytes: op.bytes,
      beforeCommit: async () => {
        await options.beforeCommit?.();
        await verify();
        if (await existingHash(root, file, options.signal))
          throw new Error("Playlist filename no longer vacant.");
      },
    };
    await verify();
    if (op.action === "replace" && op.expectedDestinationSha256)
      return await updateVerifiedFile(
        source,
        root,
        file,
        op.expectedDestinationSha256,
        recovery,
        copy,
      );
    if (op.action !== "publish" || op.expectedDestinationSha256)
      throw new Error("Invalid playlist operation.");
    return await copyVerifiedFile(source, root, file, copy);
  } finally {
    await fs.unlink(name).catch(() => undefined);
    await fs.rmdir(source).catch(() => undefined);
  }
}
