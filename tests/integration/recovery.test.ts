import { fileIdentity } from "../../src/sync/copy";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { registerDevice } from "../../src/devices/registration";
import { MemoryJournal } from "../../src/sync/journal";
import {
  cleanupRecoveryOperation,
  cleanupRecoveryOperations,
  describeRecoveryJob,
  inspectRecoveryJob,
  restoreRecoveryOperation,
  restoreRecoveryOperations,
} from "../../src/sync/recovery";
import type { RecoveryJob } from "../../src/shared/types";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-recovery-"));
  roots.push(root);
  const volumeRoot = path.join(root, "device");
  const deviceRoot = path.join(volumeRoot, "Music");
  await fs.mkdir(deviceRoot, { recursive: true });
  const profile = await registerDevice({
    volumeRoot,
    musicRelativePath: "Music",
    label: "Recovery fixture",
    volumeId: "fixture-volume",
  });
  return { volumeRoot, deviceRoot, profile };
}

function job(
  jobId: string,
  profileId: string,
  operationId: string,
  relativePath: string,
): RecoveryJob {
  return {
    jobId,
    profileId,
    state: "interrupted",
    createdAtMs: Date.now(),
    operations: [
      {
        jobId,
        operationId,
        relativePath,
        state: "failed",
        updatedAtMs: Date.now(),
      },
    ],
  };
}

describe("explicit recovery management", () => {
  it("lists and clears an 88-entry interruption with one journal read, keeping copied music", async () => {
    const { deviceRoot, profile } = await fixture();
    const journal = new MemoryJournal();
    const current = job("long", profile.id, "0", "0.mp3");
    await fs.writeFile(path.join(deviceRoot, "0.mp3"), "copied");
    for (let i = 0; i < 88; i++) {
      await journal.append({
        jobId: "long",
        operationId: String(i),
        relativePath: i + ".mp3",
        state: i === 87 ? "failed" : "committed",
        tempPath: path.join(deviceRoot, ".rocksync-tmp-" + i),
        updatedAtMs: Date.now(),
      });
    }
    current.operations = await journal.list("long");
    const list = vi.spyOn(journal, "list");
    const detail = describeRecoveryJob(current);
    expect(detail.files).toHaveLength(88);
    expect(detail.files[1].destinationState).toBe("unavailable");
    const result = await cleanupRecoveryOperations(
      {
        job: current,
        journal,
        deviceRoot,
        recoveryRoot: path.join(deviceRoot, ".rocksync-recovery", "long"),
        reserveBytes: 1n,
      },
      current.operations.map((entry) => entry.operationId),
    );
    expect(result).toEqual({ cleaned: 88, errors: [] });
    expect(list).toHaveBeenCalledOnce();
    expect(await fs.readFile(path.join(deviceRoot, "0.mp3"), "utf8")).toBe("copied");
  });

  it("preserves the only verified copy after an interrupted replacement", async () => {
    const { deviceRoot, profile } = await fixture();
    const journal = new MemoryJournal();
    const current = job("lost", profile.id, "update", "track.mp3");
    const recoveryRoot = path.join(deviceRoot, ".rocksync-recovery", "lost");
    const backupPath = path.join(recoveryRoot, "track.mp3");
    await fs.mkdir(recoveryRoot, { recursive: true });
    await fs.writeFile(backupPath, "original");
    await journal.append({
      ...current.operations[0],
      state: "failed",
      backupPath,
      expectedSha256: createHash("sha256").update("original").digest("hex"),
    });
    const context = { job: current, journal, deviceRoot, recoveryRoot, reserveBytes: 1n };
    await expect(cleanupRecoveryOperation(context, "update")).rejects.toThrow(/keep the backup/i);
    expect(await fs.readFile(backupPath, "utf8")).toBe("original");
    await restoreRecoveryOperation(context, "update");
    await cleanupRecoveryOperation(context, "update");
    expect(await fs.readFile(path.join(deviceRoot, "track.mp3"), "utf8")).toBe("original");
  });

  it("does not follow a substituted temporary directory or clear its record", async () => {
    const { volumeRoot, deviceRoot, profile } = await fixture();
    const journal = new MemoryJournal();
    const current = job("link", profile.id, "one", "Artist/file.mp3");
    const other = path.join(volumeRoot, "outside");
    await fs.mkdir(other);
    await fs.symlink(other, path.join(deviceRoot, "Artist"), "junction");
    const tempPath = path.join(deviceRoot, "Artist", ".rocksync-tmp-one");
    await fs.writeFile(path.join(other, ".rocksync-tmp-one"), "unrelated");
    await journal.append({ ...current.operations[0], state: "failed", tempPath });
    await expect(
      cleanupRecoveryOperation(
        {
          job: current,
          journal,
          deviceRoot,
          recoveryRoot: path.join(deviceRoot, ".rocksync-recovery", "link"),
          reserveBytes: 1n,
        },
        "one",
      ),
    ).rejects.toThrow(/links|reparse/);
    expect((await journal.list("link"))[0].tempPath).toBe(tempPath);
    expect(await fs.readFile(tempPath, "utf8")).toBe("unrelated");
  });

  it("inspects and restores only a verified backup", async () => {
    const { deviceRoot, profile } = await fixture();
    const relativePath = "Artist/track.mp3";
    const recoveryRoot = path.join(deviceRoot, ".rocksync-recovery", "job-1");
    const backup = path.join(recoveryRoot, relativePath);
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await fs.writeFile(backup, "verified-old");
    const expectedSha256 = createHash("sha256").update("verified-old").digest("hex");
    const journal = new MemoryJournal();
    await journal.append({
      jobId: "job-1",
      operationId: "op-1",
      relativePath,
      state: "failed",
      backupPath: backup,
      expectedSha256,
      expectedBytes: 12n,
      updatedAtMs: Date.now(),
    });
    const current = job("job-1", profile.id, "op-1", relativePath);
    current.operations[0].backupPath = backup;
    current.operations[0].expectedSha256 = expectedSha256;
    current.operations[0].expectedBytes = 12n;
    const detail = await inspectRecoveryJob(current, deviceRoot, recoveryRoot);
    expect(detail.files[0].backupVerified).toBe(true);
    expect(detail.files[0].backupBytes).toBe(12n);
    await restoreRecoveryOperation(
      {
        job: current,
        deviceRoot,
        recoveryRoot,
        reserveBytes: 1n,
        journal,
      },
      "op-1",
    );
    expect(await fs.readFile(path.join(deviceRoot, relativePath), "utf8")).toBe("verified-old");
    expect((await journal.list("job-1"))[0].state).toBe("restored");
  });

  it("refuses to overwrite a destination that differs from the verified backup", async () => {
    const { deviceRoot, profile } = await fixture();
    const relativePath = "Artist/track.mp3";
    const destination = path.join(deviceRoot, relativePath);
    const recoveryRoot = path.join(deviceRoot, ".rocksync-recovery", "job-2");
    const backup = path.join(recoveryRoot, relativePath);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await fs.writeFile(destination, "unrelated-current");
    await fs.writeFile(backup, "verified-old");
    const expectedSha256 = createHash("sha256").update("verified-old").digest("hex");
    const journal = new MemoryJournal();
    await journal.append({
      jobId: "job-2",
      operationId: "op-2",
      relativePath,
      state: "failed",
      backupPath: backup,
      expectedSha256,
      updatedAtMs: Date.now(),
    });
    await expect(
      restoreRecoveryOperation(
        {
          job: job("job-2", profile.id, "op-2", relativePath),
          deviceRoot,
          recoveryRoot,
          reserveBytes: 1n,
          journal,
        },
        "op-2",
      ),
    ).rejects.toThrow("differs");
    expect(await fs.readFile(destination, "utf8")).toBe("unrelated-current");
  });

  it("does not clean an ambiguous recovery file", async () => {
    const { deviceRoot, profile } = await fixture();
    const relativePath = "Artist/track.mp3";
    const recoveryRoot = path.join(deviceRoot, ".rocksync-recovery", "job-3");
    const backup = path.join(recoveryRoot, relativePath);
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await fs.writeFile(backup, "tampered");
    const journal = new MemoryJournal();
    await journal.append({
      jobId: "job-3",
      operationId: "op-3",
      relativePath,
      state: "failed",
      backupPath: backup,
      expectedSha256: createHash("sha256").update("original").digest("hex"),
      updatedAtMs: Date.now(),
    });
    await expect(
      cleanupRecoveryOperation(
        {
          job: job("job-3", profile.id, "op-3", relativePath),
          deviceRoot,
          recoveryRoot,
          reserveBytes: 1n,
          journal,
        },
        "op-3",
      ),
    ).rejects.toThrow("ambiguous");
    expect(await fs.readFile(backup, "utf8")).toBe("tampered");
  });

  it("cleans a missing temporary file and clears its journal path", async () => {
    const { deviceRoot, profile } = await fixture();
    const relativePath = "Artist/track.mp3";
    const missingTemp = path.join(deviceRoot, "Artist", ".rocksync-tmp-missing");
    const journal = new MemoryJournal();
    await journal.append({
      jobId: "job-4",
      operationId: "op-4",
      relativePath,
      state: "committed",
      tempPath: missingTemp,
      updatedAtMs: Date.now(),
    });

    await cleanupRecoveryOperation(
      {
        job: job("job-4", profile.id, "op-4", relativePath),
        deviceRoot,
        recoveryRoot: path.join(deviceRoot, ".rocksync-recovery", "job-4"),
        reserveBytes: 1n,
        journal,
      },
      "op-4",
    );

    const [entry] = await journal.list("job-4");
    expect(entry.state).toBe("cleaned");
    expect(entry.tempPath).toBeUndefined();
  });

  it("cleans all safe recovery files while retaining an ambiguous item", async () => {
    const { deviceRoot, profile } = await fixture();
    const firstTemp = path.join(deviceRoot, "Artist", ".rocksync-tmp-first");
    const secondBackup = path.join(deviceRoot, ".rocksync-recovery", "job-5", "second.mp3");
    await fs.mkdir(path.dirname(firstTemp), { recursive: true });
    await fs.mkdir(path.dirname(secondBackup), { recursive: true });
    await fs.writeFile(firstTemp, "temporary");
    await fs.writeFile(secondBackup, "tampered");
    const journal = new MemoryJournal();
    await journal.append({
      jobId: "job-5",
      operationId: "op-5a",
      relativePath: "Artist/first.mp3",
      state: "failed",
      tempPath: firstTemp,
      copy: {
        method: "rename",
        step: "flushed",
        identity: fileIdentity(await fs.lstat(firstTemp)),
        sha256: createHash("sha256").update("temporary").digest("hex"),
      },
      updatedAtMs: Date.now(),
    });
    await journal.append({
      jobId: "job-5",
      operationId: "op-5b",
      relativePath: "Artist/second.mp3",
      state: "failed",
      backupPath: secondBackup,
      expectedSha256: createHash("sha256").update("original").digest("hex"),
      updatedAtMs: Date.now(),
    });
    const current = job("job-5", profile.id, "op-5a", "Artist/first.mp3");
    current.operations[0].tempPath = firstTemp;
    current.operations.push({
      jobId: "job-5",
      operationId: "op-5b",
      relativePath: "Artist/second.mp3",
      state: "failed",
      backupPath: secondBackup,
      expectedSha256: createHash("sha256").update("original").digest("hex"),
      updatedAtMs: Date.now(),
    });

    const result = await cleanupRecoveryOperations(
      {
        job: current,
        deviceRoot,
        recoveryRoot: path.join(deviceRoot, ".rocksync-recovery", "job-5"),
        reserveBytes: 1n,
        journal,
      },
      ["op-5a", "op-5b"],
    );

    expect(result.cleaned).toBe(1);
    expect(result.errors).toHaveLength(1);
    await expect(fs.stat(firstTemp)).rejects.toThrow();
    expect(await fs.readFile(secondBackup, "utf8")).toBe("tampered");
    expect(
      (await journal.list("job-5")).find((entry) => entry.operationId === "op-5a")?.state,
    ).toBe("cleaned");
  });
});
it.each(["intent", "created", "flushed", "publishing", "verified"] as const)(
  "preserves an unrelated same-size song after a direct %s interruption",
  async (step) => {
    const { deviceRoot, profile } = await fixture();
    const current = job("direct", profile.id, "add:one", "song.mp3");
    const file = path.join(deviceRoot, "song.mp3");
    await fs.writeFile(file, "test");
    const journal = new MemoryJournal();
    await journal.append({
      ...current.operations[0],
      state: "copying",
      copy: {
        method: "direct",
        step,
        identity: fileIdentity(await fs.lstat(file)),
        sha256: createHash("sha256").update("test").digest("hex"),
      },
    });
    await fs.unlink(file);
    await fs.writeFile(file, "keep");
    const context = {
      job: current,
      deviceRoot,
      recoveryRoot: path.join(deviceRoot, ".rocksync-recovery", "direct"),
      reserveBytes: 1n,
      journal,
    };
    expect((await cleanupRecoveryOperations(context, ["add:one"])).cleaned).toBe(0);
    await cleanupRecoveryOperation(context, "add:one");
    expect(await fs.readFile(file, "utf8")).toBe("keep");
    expect((await journal.list("direct"))[0].state).toBe("cleaned");
  },
);
it("never bulk deletes a legacy temporary file based on its name alone", async () => {
  const { deviceRoot, profile } = await fixture();
  const current = job("old", profile.id, "add:one", "song.mp3");
  const tempPath = path.join(deviceRoot, ".rocksync-tmp-old");
  await fs.writeFile(tempPath, "keep");
  const journal = new MemoryJournal();
  await journal.append({ ...current.operations[0], state: "copying", tempPath });
  const context = {
    job: current,
    deviceRoot,
    recoveryRoot: path.join(deviceRoot, ".rocksync-recovery", "old"),
    reserveBytes: 1n,
    journal,
  };
  expect((await cleanupRecoveryOperations(context, ["add:one"])).cleaned).toBe(0);
  await cleanupRecoveryOperation(context, "add:one");
  expect(await fs.readFile(tempPath, "utf8")).toBe("keep");
});
it("clears an interrupted backup intent only if the verified original is still present", async () => {
  const { deviceRoot, profile } = await fixture();
  const current = job("intent", profile.id, "remove:one", "song.mp3");
  const recoveryRoot = path.join(deviceRoot, ".rocksync-recovery", "intent");
  const journal = new MemoryJournal();
  await journal.append({
    ...current.operations[0],
    state: "failed",
    backupPath: path.join(recoveryRoot, "song.mp3"),
    expectedSha256: createHash("sha256").update("original").digest("hex"),
  });
  const context = { job: current, deviceRoot, recoveryRoot, reserveBytes: 1n, journal };
  await expect(cleanupRecoveryOperation(context, "remove:one")).rejects.toThrow();
  const file = path.join(deviceRoot, "song.mp3");
  await fs.writeFile(file, "original");
  await cleanupRecoveryOperation(context, "remove:one");
  expect(await fs.readFile(file, "utf8")).toBe("original");
});

async function backupBatch() {
  const { deviceRoot, profile } = await fixture();
  const recoveryRoot = path.join(deviceRoot, ".rocksync-recovery", "batch");
  const current = job("batch", profile.id, "0", "0.mp3");
  const journal = new MemoryJournal();
  await fs.mkdir(recoveryRoot, { recursive: true });
  const ids = ["0", "1", "2", "3", "4"];
  for (const id of ids) {
    const relativePath = id + ".mp3";
    const backupPath = path.join(recoveryRoot, relativePath);
    const contents = "original-" + id;
    await fs.writeFile(backupPath, contents);
    await journal.append({
      jobId: current.jobId,
      operationId: id,
      relativePath,
      backupPath,
      state: "failed",
      expectedSha256: createHash("sha256").update(contents).digest("hex"),
      updatedAtMs: 1,
    });
  }
  await journal.append({
    jobId: current.jobId,
    operationId: "no-backup",
    relativePath: "5.mp3",
    state: "failed",
    updatedAtMs: 1,
  });
  current.operations = await journal.list(current.jobId);
  return { context: { deviceRoot, recoveryRoot, job: current, journal, reserveBytes: 1n }, ids };
}

describe("restoring all backups for an interrupted job", () => {
  it("verifies once per entry, skips corrupt or conflicting backups and preserves the originals", async () => {
    const { context, ids } = await backupBatch();
    const { deviceRoot, recoveryRoot, journal } = context;
    await fs.writeFile(path.join(deviceRoot, "1.mp3"), "different");
    await fs.writeFile(path.join(recoveryRoot, "2.mp3"), "invalid");
    await fs.writeFile(path.join(deviceRoot, "3.mp3"), "original-3");
    const list = vi.spyOn(journal, "list");
    const progress = vi.fn();
    const result = await restoreRecoveryOperations(context, ids, progress);
    expect(list).toHaveBeenCalledOnce();
    expect(result.restored).toBe(3);
    expect(result.skipped.map((entry) => entry.operationId)).toEqual(["1", "2"]);
    expect(progress).toHaveBeenLastCalledWith({
      jobId: "batch",
      current: 5,
      total: 5,
      relativePath: "4.mp3",
    });
    expect(await fs.readFile(path.join(deviceRoot, "1.mp3"), "utf8")).toBe("different");
    await expect(fs.stat(path.join(deviceRoot, "2.mp3"))).rejects.toMatchObject({ code: "ENOENT" });
    for (const id of ["0", "3", "4"]) {
      expect(await fs.readFile(path.join(deviceRoot, id + ".mp3"), "utf8")).toBe("original-" + id);
    }
    expect(await fs.readdir(recoveryRoot)).toHaveLength(5);
    expect((await journal.list("batch")).map((entry) => entry.state)).toEqual([
      "restored",
      "failed",
      "failed",
      "restored",
      "restored",
      "failed",
    ]);
    await expect(restoreRecoveryOperations(context, ids)).rejects.toThrow(/changed/);
  });

  it("rejects a partial, duplicated or forged batch before writing anything", async () => {
    const { context, ids } = await backupBatch();
    for (const invalid of [ids.slice(1), [...ids, ids[0]], ["no-backup", ...ids.slice(1)]])
      await expect(restoreRecoveryOperations(context, invalid)).rejects.toThrow(/changed/);
    await expect(fs.stat(path.join(context.deviceRoot, "0.mp3"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("stops between files, checks identity again on resume and stops at a changed mount", async () => {
    const { context, ids } = await backupBatch();
    const stop = new AbortController();
    const paused = await restoreRecoveryOperations(context, ids, () => stop.abort(), stop.signal);
    expect(paused).toMatchObject({ restored: 1, stopped: expect.stringMatching(/stopped/) });
    let available = true;
    const result = await restoreRecoveryOperations(
      {
        ...context,
        assertCurrentDevice: async () => {
          if (!available) throw new Error("Mount changed");
        },
      },
      ids.slice(1),
      (progress) => {
        if (progress.current === 2) available = false;
      },
    );
    expect(result).toEqual({ restored: 1, skipped: [], stopped: "Mount changed" });
    await expect(fs.stat(path.join(context.deviceRoot, "2.mp3"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const lowSpace = await restoreRecoveryOperations(
      { ...context, reserveBytes: 2n ** 62n },
      ids.slice(2),
    );
    expect(lowSpace).toMatchObject({ restored: 0, stopped: expect.stringMatching(/space/) });
    expect(await restoreRecoveryOperations(context, ids.slice(2))).toEqual({
      restored: 3,
      skipped: [],
    });
  });
});
