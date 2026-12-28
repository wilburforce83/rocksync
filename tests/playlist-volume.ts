import { promises as fs } from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { createImmutablePlan } from "../src/domain/plan";
import { libraryKey } from "../src/music/catalogue";
import { checkCatalogue, digest, rockboxBytes } from "../src/music/rockbox";
import { publishPlaylist } from "../src/sync/playlist";
import { cleanupRecoveryOperation } from "../src/sync/recovery";
import { MemoryJournal, pendingJournalEntry } from "../src/sync/journal";
import type { PlanOperation } from "../src/shared/types";

export async function checkPublication(mount: string, library: string, check: () => Promise<void>) {
  const music = "Tagged",
    directory = "Lists";
  const root = path.join(mount, directory);
  await fs.mkdir(root);
  const bytes = Buffer.alloc(40, 8);
  await fs.mkdir(path.join(mount, music), { recursive: true });
  await fs.writeFile(path.join(mount, music, "test.flac"), bytes);
  const generated = rockboxBytes(music, directory, ["test.flac"]);
  const { identity } = await checkCatalogue(mount, music, directory);
  const grant = {
    mount,
    directory,
    check: async (id?: string) => (await checkCatalogue(mount, music, directory, id)).root,
  };
  const operation: PlanOperation = {
    id: "catalogue:test",
    relativePath: "List.m3u8",
    action: "publish",
    direction: "outbound",
    method: "staged",
    approved: true,
    requiresApproval: true,
    reason: "test",
    bytes: BigInt(generated.length),
    sourceSha256: digest(generated),
    playlist: {
      id: "test",
      directory,
      identity,
      library: libraryKey(library),
      tracks: [{ path: "test.flac", sha256: digest(bytes) }],
    },
  };
  const plan = createImmutablePlan({
    id: "test",
    profileId: "fixture",
    operations: [operation],
    libraryRoot: library,
    deviceMusicRoot: path.join(mount, music),
    libraryScanGeneration: "L",
    deviceScanGeneration: "D",
    blocked: false,
    blockReasons: [],
  });
  const journal = new MemoryJournal();
  await journal.append(pendingJournalEntry(plan.id, operation));
  let disconnected = false;
  await expect(
    publishPlaylist(plan, operation, music, grant, {
      method: "staged",
      onCheckpoint: async (copy) => {
        await journal.update(plan.id, operation.id, { copy });
        if (copy.step === "flushed") disconnected = true;
      },
      onTemporaryPath: (tempPath) => journal.update(plan.id, operation.id, { tempPath }),
      assertCurrentDevice: async () => {
        if (disconnected) throw new Error("Disconnected");
        await check();
      },
    }),
  ).rejects.toThrow(/Disconnected/);
  const target = path.join(root, operation.relativePath);
  await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  const context = {
    deviceRoot: plan.deviceMusicRoot,
    job: {
      jobId: "test",
      profileId: "fixture",
      operations: await journal.list("test"),
      state: "interrupted" as const,
      createdAtMs: 1,
    },
    recoveryRoot: path.join(plan.deviceMusicRoot, ".rocksync-recovery", "test"),
    catalogue: grant,
    assertCurrentDevice: check,
    journal,
    reserveBytes: 0n,
  };
  await cleanupRecoveryOperation(context, operation.id);
  expect((await fs.readdir(root)).some((name) => name.startsWith(".rocksync-tmp-"))).toBe(false);
  await publishPlaylist(plan, operation, music, grant, {
    method: "staged",
    assertCurrentDevice: check,
  });
  expect(await fs.readFile(target)).toEqual(generated);
  await expect(
    publishPlaylist(plan, operation, music, grant, {
      method: "staged",
      assertCurrentDevice: check,
    }),
  ).rejects.toThrow(/changed/);
}
