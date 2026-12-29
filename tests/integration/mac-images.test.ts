import { checkPublication } from "../playlist-volume";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { inspect, moveFolder } from "../../src/organise/folders";
import { Mounts } from "../../src/devices/mounts";
import { confirmVolumes, listMountedVolumes } from "../../src/devices/volumes";
import { scanDirectory, sha256File } from "../../src/filesystem/scan";
import { compareInventories } from "../../src/main/comparison";
import type { ManagedEntry } from "../../src/shared/types";
import { copyVerifiedFile, removeVerifiedCopy } from "../../src/sync/copy";
import { describeVolume, readMacMount } from "../../src/sync/io";

// Only enumerate the private image. Use the real OS identity, capacity,
// worker, filesystem and publication checks without a physical player.
const list = vi.hoisted(() => vi.fn());
vi.mock("drivelist", () => ({ list }));
const run = promisify(execFile);

it.runIf(process.platform === "darwin" && process.env.ROCKSYNC_MAC_IMAGES === "1").each([
  ["MS-DOS FAT32", "fat"],
  ["ExFAT", "exfat"],
] as const)(
  "copies during volume polls on a temporary %s image",
  async (format, family) => {
    const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "rocksync-image-"));
    const image = path.join(root, "player.dmg");
    const player = path.join(root, "mount");
    const library = path.join(root, "source");
    await fs.mkdir(library);
    await fs.mkdir(player);
    await run("/usr/bin/hdiutil", [
      "create",
      "-size",
      "512m",
      "-fs",
      format,
      "-layout",
      "MBRSPUD",
      "-volname",
      "RSFIXTURE",
      "-nospotlight",
      image,
    ]);
    await run("/usr/bin/hdiutil", [
      "attach",
      "-nobrowse",
      "-noautoopen",
      "-mountpoint",
      player,
      image,
    ]);
    try {
      const mount = await readMacMount(player);
      expect(mount?.readOnly).toBe(false);
      expect(mount?.uuid).toMatch(/^[A-F0-9-]{36}$/);
      const { stdout } = await run("/usr/sbin/diskutil", ["info", player]);
      expect(stdout.match(/Volume UUID:\s*([A-F0-9-]+)/)?.[1]).toBe(mount?.uuid);
      expect((await describeVolume(player))[family]).toBe(true);
      list.mockResolvedValue([
        { device: "fixture", mountpoints: [{ path: player }], isReadOnly: false },
      ]);
      const [volume] = await listMountedVolumes();
      expect(volume.volumeIdentity).toBe("uuid:" + mount?.uuid);
      let poll: Promise<void> | undefined;
      const mounts = new Mounts(() => poll);
      mounts.observe([volume]);
      const check = await mounts.bind(volume, player, library);
      const refresh = async () => {
        const fresh = await confirmVolumes([volume], await listMountedVolumes());
        mounts.observe(fresh);
      };
      const managed: ManagedEntry[] = [];
      for (const method of ["direct", "staged"] as const) {
        const name = "Album/" + method + ".flac";
        const data = Buffer.alloc(32 * 1024 * 1024 + 19, 37);
        await fs.mkdir(path.join(library, "Album"), { recursive: true });
        await fs.writeFile(path.join(library, name), data);
        poll = undefined;
        const result = await copyVerifiedFile(library, player, name, {
          method,
          assertCurrentDevice: check,
          onActivity() {
            if (!poll) poll = refresh();
          },
          async onCheckpoint(copy) {
            if (copy.step === "flushed") {
              await poll;
              await refresh();
            }
          },
        });
        expect(poll).toBeDefined();
        managed.push({
          ...result,
          profileId: "fixture",
          libraryKey: "source",
          verifiedAtMs: Date.now(),
          sourceSha256: result.sha256,
          deviceSha256: result.sha256,
        });
        expect((await fs.readFile(path.join(player, name))).equals(data)).toBe(true);
      }
      // macOS can create AppleDouble metadata alongside files on FAT volumes.
      // The scanner must ignore it, and no private RockSync stage may remain.
      const files = await fs.readdir(path.join(player, "Album"));
      expect(files.some((file) => file.includes(".rocksync-tmp-"))).toBe(false);
      const scan = await scanDirectory(player, { rootKind: "device" });
      expect(scan.complete).toBe(true);
      expect(
        scan.entries.filter((entry) => entry.kind === "file").map((entry) => entry.relativePath),
      ).toEqual(["Album/direct.flac", "Album/staged.flac"]);
      const compare = async (mode: "review" | "full") => {
        const start = performance.now();
        const result = await compareInventories({
          mode,
          library: await scanDirectory(library, { rootKind: "library" }),
          device: await scanDirectory(player, { rootKind: "device" }),
          managed,
          libraryKey: "source",
          profileId: "fixture",
          rules: [{ relativePath: "", state: "include", scope: "folder" }],
          required: new Set(),
          deferred: new Set(),
          signal: new AbortController().signal,
          progress: () => {},
        });
        if (process.env.ROCKSYNC_BENCH === "1")
          console.log(
            family,
            mode,
            Math.round(performance.now() - start),
            "ms",
            result.deviceStats,
          );
        return result;
      };
      const quick = await compare("review");
      expect(quick.inventoryOnly.size).toBe(2);
      expect(quick.deviceStats.hashed + quick.libraryStats.hashed).toBe(0);
      const full = await compare("full");
      expect(full.deviceStats.hashed).toBe(2);
      expect(full.libraryStats.hashed).toBe(2);
      for (const entry of managed) {
        expect(full.device.get(entry.relativePath)?.sha256).toBe(entry.deviceSha256);
        expect(full.library.get(entry.relativePath)?.sha256).toBe(entry.sourceSha256);
      }
      const name = "Album/direct.flac";
      const original = path.join(library, name);
      const hash = await sha256File(original);
      const free = async () => (await fs.statfs(player)).bavail;
      const before = await free();
      await removeVerifiedCopy(
        library,
        player,
        name,
        BigInt((await fs.stat(original)).size),
        hash,
        {
          ownsCopy: () => true,
          beforeCommit: check,
        },
      );
      await expect(fs.stat(path.join(player, name))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await sha256File(original)).toBe(hash);
      expect(await sha256File(path.join(player, "Album/staged.flac"))).toBe(hash);
      await vi.waitFor(async () => expect(await free()).toBeGreaterThan(before));
      const signal = new AbortController().signal;
      const file = path.join(player, "Tagged", "one.flac");
      await fs.mkdir(path.dirname(file));
      await fs.writeFile(file, Buffer.alloc(200, 37));
      const inventory = await inspect(player, "Tagged", signal);
      await moveFolder(
        player,
        { from: "Tagged", to: "Performer/Tagged" },
        inventory,
        check,
        signal,
      );
      expect(await fs.readFile(path.join(player, "Performer/Tagged/one.flac"))).toEqual(
        Buffer.alloc(200, 37),
      );
      await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
      await checkPublication(player, library, check);
    } finally {
      // Never traverse a still-mounted filesystem for fixture cleanup.
      await run("/usr/bin/hdiutil", ["detach", player]);
      expect(await readMacMount(player)).toBeUndefined();
      await fs.rm(root, { recursive: true });
    }
  },
  90_000,
);
