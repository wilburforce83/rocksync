import { it, expect } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { SyncSessions } from "../../src/sync/sessions";
import { AppDatabase } from "../../src/db/database";
import { createImmutablePlan } from "../../src/domain/plan";
import { executePlan } from "../../src/sync/executor";
import { SqliteJournal } from "../../src/sync/journal";
import { registerDevice } from "../../src/devices/registration";

it("can stop before copying, cancel immediately, and locks the whole volume", () => {
  const jobs = new SyncSessions();
  const job = jobs.begin("first", "p", "v");
  expect(() => jobs.begin("second", "other", "v")).toThrow();
  jobs.stop("first");
  expect(job.signal.aborted).toBe(true);
  job.finish();
  const copy = jobs.begin("copy", "p", "v");
  copy.startCopy();
  jobs.stop("copy");
  expect(copy.signal.aborted).toBe(false);
  jobs.cancel("copy");
  expect(copy.signal.aborted).toBe(true);
  copy.finish();
  expect(jobs.busy).toBe(false);
});

it("finishes one song, closes the job without recovery, then continues after reopening SQLite", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sync-session-"));
  const dbPath = path.join(root, "state.sqlite");
  let db = new AppDatabase(dbPath);
  try {
    const libraryRoot = path.join(root, "source");
    const volumeRoot = path.join(root, "player");
    const deviceMusicRoot = path.join(volumeRoot, "Music");
    await fs.mkdir(libraryRoot);
    await fs.mkdir(deviceMusicRoot, { recursive: true });
    const profile = await registerDevice({
      volumeRoot,
      musicRelativePath: "Music",
      volumeId: "v",
      label: "Fixture",
    });
    db.upsertDeviceProfile({ ...profile, autoSyncEnabled: true });
    db.setBooleanSetting("automatic_sync_paused", true);
    db.close();
    db = new AppDatabase(dbPath);
    expect(db.getDeviceProfiles()[0].syncPaused).toBe(true);
    db.setBooleanSetting("paused:" + profile.id, false);
    const operations = ["one.mp3", "two.mp3"].map((relativePath) => ({
      id: "add:" + relativePath,
      relativePath,
      direction: "outbound" as const,
      action: "add" as const,
      method: "direct" as const,
      bytes: 4n,
      requiresApproval: true,
      approved: true,
      reason: "selected",
    }));
    for (const op of operations)
      await fs.writeFile(path.join(libraryRoot, op.relativePath), "data");
    const plan = createImmutablePlan({
      id: "first",
      profileId: profile.id,
      libraryRoot,
      deviceMusicRoot,
      libraryScanGeneration: "lib",
      deviceScanGeneration: "dev",
      operations,
      blocked: false,
      blockReasons: [],
    });
    const jobs = new SyncSessions();
    const job = jobs.begin(plan.id, profile.id, "v");
    job.startCopy();
    db.startSyncJob(plan);
    const result = await executePlan({
      plan,
      profile,
      reserveBytes: 1n,
      journal: new SqliteJournal(db),
      signal: job.signal,
      stopRequested: job.stopRequested,
      faultInjector: { beforeCommit: () => jobs.stop(plan.id) },
    });
    expect(result).toMatchObject({ state: "paused", completedOperations: 1, verifiedBytes: 4n });
    db.finishSyncJob(plan.id, result.state);
    job.finish();
    db.close();
    db = new AppDatabase(dbPath);
    db.markInterruptedJobs();
    expect(db.getDeviceProfiles()[0]).toMatchObject({ autoSyncEnabled: true, syncPaused: true });
    expect(db.hasRecoveryJobs(profile.id)).toBe(false);
    expect(db.getManagedEntries(profile.id).map((row) => row.relativePath)).toEqual(["one.mp3"]);
    expect(db.listJournal(plan.id)[0].copy).toMatchObject({
      method: "direct",
      step: "verified",
      sha256: db.getManagedEntries(profile.id)[0].deviceSha256,
    });
    expect(db.listJournal(plan.id).map((op) => op.state)).toEqual(["committed"]);
    expect(await fs.readFile(path.join(deviceMusicRoot, "one.mp3"), "utf8")).toBe("data");
    await expect(fs.stat(path.join(deviceMusicRoot, "two.mp3"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const second = createImmutablePlan({ ...plan, id: "second", operations: operations.slice(1) });
    db.startSyncJob(second);
    const done = await executePlan({
      plan: second,
      profile,
      journal: new SqliteJournal(db),
      reserveBytes: 1n,
    });
    db.finishSyncJob(second.id, done.state);
    expect(done.state).toBe("completed");
    expect(db.getDeviceProfiles()[0].syncPaused).toBeFalsy();
    expect(await fs.readFile(path.join(deviceMusicRoot, "two.mp3"), "utf8")).toBe("data");
  } finally {
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
