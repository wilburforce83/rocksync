import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppDatabase } from "../../src/db/database";
import { SqliteJournal, pendingJournalEntry } from "../../src/sync/journal";
import { createImmutablePlan } from "../../src/domain/plan";
import type { DeviceProfile, PlanOperation } from "../../src/shared/types";
import type { ScanResult } from "../../src/shared/types";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("local SQLite records", () => {
  it("upgrades old ownership without losing hashes and retains conflicts across restarts", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-upgrade-"));
    roots.push(root);
    const filename = path.join(root, "fixture.sqlite");
    const old = new DatabaseSync(filename);
    old.exec(`CREATE TABLE managed_entry (
      profile_id TEXT NOT NULL,relative_path TEXT NOT NULL,source_sha256 TEXT NOT NULL,
      device_sha256 TEXT NOT NULL,bytes TEXT NOT NULL,verified_at_ms INTEGER NOT NULL,
      source_version TEXT,device_version TEXT,PRIMARY KEY(profile_id,relative_path));
      INSERT INTO managed_entry VALUES('player','one.flac','original','original','10',20,NULL,NULL)`);
    old.close();
    const db = new AppDatabase(filename);
    try {
      expect(db.getManagedEntries("player")[0]).toMatchObject({
        bytes: 10n,
        verifiedAtMs: 20,
        needsCheck: false,
        deviceModifiedAtMs: undefined,
      });
      db.recordChecks(
        "player",
        root,
        new Map([["one.flac", { sourceModifiedAtMs: 100.25, deviceModifiedAtMs: 200 }]]),
      );
      db.recordChecks("player", root, new Map([["one.flac", null]]));
    } finally {
      db.close();
    }
    const reopened = new AppDatabase(filename);
    try {
      expect(reopened.getManagedEntries("player")[0]).toMatchObject({
        sourceSha256: "original",
        deviceSha256: "original",
        needsCheck: true,
        sourceModifiedAtMs: 100.25,
        deviceModifiedAtMs: 200,
      });
    } finally {
      reopened.close();
    }
  });

  it("keeps a paused player paused after a separate removal job", () => {
    const database = new AppDatabase(":memory:");
    try {
      database.setBooleanSetting("paused:player", true);
      database.startSyncJob(
        createImmutablePlan({
          id: "remove",
          profileId: "player",
          libraryRoot: "/library",
          deviceMusicRoot: "/device",
          libraryScanGeneration: "library",
          deviceScanGeneration: "device",
          operations: [],
          blocked: false,
          blockReasons: [],
        }),
      );
      database.finishSyncJob("remove", "completed", true);
      expect(database.getBooleanSetting("paused:player")).toBe(true);
    } finally {
      database.close();
    }
  });

  it("persists an explicit unmanaged device copy choice", () => {
    const database = new AppDatabase(":memory:");
    try {
      database.markUnmanagedEntry("player", "Artist/Cafe\u0301.flac");
      expect(database.getUnmanagedEntries("player")).toEqual(["Artist/Cafe\u0301.flac"]);
      database.forgetUnmanagedEntry("player", "Artist/Caf\u00e9.flac");
      expect(database.getUnmanagedEntries("player")).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("commits an unmanage resolution by dropping ownership without deleting bytes", async () => {
    const database = new AppDatabase(":memory:");
    try {
      database.upsertManagedEntry({
        profileId: "player",
        relativePath: "Artist/track.flac",
        sourceSha256: "hash",
        deviceSha256: "hash",
        bytes: 12n,
        verifiedAtMs: 1,
      });
      const operation: PlanOperation = {
        id: "unmanage:Artist/track.flac",
        relativePath: "Artist/track.flac",
        direction: "device",
        action: "unmanage",
        sourceMissing: true,
        reason: "source missing",
        bytes: 12n,
        requiresApproval: true,
        approved: true,
      };
      const plan = createImmutablePlan({
        id: "unmanage-plan",
        profileId: "player",
        libraryRoot: "/library",
        deviceMusicRoot: "/device",
        libraryScanGeneration: "library",
        deviceScanGeneration: "device",
        operations: [operation],
        blocked: false,
        blockReasons: [],
      });
      database.startSyncJob(plan);
      const journal = new SqliteJournal(database);
      await journal.append(pendingJournalEntry(plan.id, operation));
      await journal.commit!(plan.id, "player", operation, { bytes: 0n });
      expect(database.getManagedEntries("player")).toEqual([]);
      expect(database.getUnmanagedEntries("player")).toEqual(["Artist/track.flac"]);
    } finally {
      database.close();
    }
  });

  it("estimates speed per profile from completed, comparable copies only", async () => {
    const database = new AppDatabase(":memory:");
    const journal = new SqliteJournal(database);
    let now = 100000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      for (const [profileId, state, seconds, actions] of [
        ["player", "completed", 10, ["add", "restore"]],
        ["player", "completed", 5, ["update"]],
        ["other", "completed", 30, ["add"]],
        ["player", "failed", 100, ["add"]],
        ["player", "completed", 100, ["add", "remove"]],
        ["player", "completed", 100, ["adopt"]],
        ["player", "completed", 20, ["import"]],
        ["player", "completed", 0, ["add"]],
      ] as const) {
        const id = String(now++);
        database.startSyncJob(
          createImmutablePlan({
            id,
            profileId,
            libraryRoot: "/library",
            deviceMusicRoot: "/device",
            libraryScanGeneration: "library",
            deviceScanGeneration: "device",
            blocked: false,
            blockReasons: [],
            operations: [],
          }),
        );
        for (const action of actions) {
          await journal.append({
            jobId: id,
            operationId: action + ":track.mp3",
            relativePath: "track.mp3",
            state: "committed",
            expectedBytes: 10000000n,
            updatedAtMs: now,
          });
        }
        now += seconds * 1000;
        database.finishSyncJob(id, state);
      }
      expect(database.transferHistory("player")).toEqual({
        outboundBps: 2000000,
        inboundBps: 500000,
      });
      expect(database.transferHistory("other").outboundBps).toBeCloseTo(10000000 / 30);
      expect(database.transferHistory("unseen").outboundBps).toBeUndefined();
    } finally {
      clock.mockRestore();
      database.close();
    }
  });

  it("persists independent selection, profile, managed and journal records", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-db-"));
    roots.push(root);
    const database = new AppDatabase(path.join(root, "rocksync.sqlite"));
    const profile: DeviceProfile = {
      id: "profile-1",
      label: "Fixture player",
      markerId: "marker-1",
      volumeId: "volume-1",
      authorisedMusicPath: "Music",
      autoSyncEnabled: false,
    };
    database.upsertDeviceProfile(profile);
    database.replaceSelectionRules(
      [{ relativePath: "Artist", state: "include", scope: "folder" }],
      profile.id,
    );
    database.upsertManagedEntry({
      profileId: profile.id,
      relativePath: "Artist/song.mp3",
      sourceSha256: "source",
      deviceSha256: "device",
      bytes: 42n,
      verifiedAtMs: 1,
    });
    expect(database.getDeviceProfiles()[0]).toEqual(profile);
    expect(database.getSelectionRules(profile.id)[0].relativePath).toBe("Artist");
    expect(database.getManagedEntries(profile.id)[0].bytes).toBe(42n);
    database.deleteManagedEntry(profile.id, "Artist/song.mp3");
    expect(database.getManagedEntries(profile.id)).toHaveLength(0);
    const operation: PlanOperation = {
      id: "add:song.mp3",
      relativePath: "song.mp3",
      direction: "outbound",
      action: "add",
      reason: "test",
      bytes: 1n,
      requiresApproval: true,
    };
    const journal = new SqliteJournal(database);
    await journal.append(pendingJournalEntry("job-1", operation));
    await journal.update("job-1", operation.id, { state: "committed" });
    expect((await journal.list("job-1"))[0].state).toBe("committed");
    await journal.update("job-1", operation.id, {
      state: "cleaned",
      tempPath: undefined,
      backupPath: undefined,
    });
    expect((await journal.list("job-1"))[0].tempPath).toBeUndefined();
    expect((await journal.list("job-1"))[0].backupPath).toBeUndefined();
    database.close();
  });

  it("marks an interrupted job and preserves recovery evidence", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-db-recovery-"));
    roots.push(root);
    const database = new AppDatabase(path.join(root, "rocksync.sqlite"));
    const plan = createImmutablePlan({
      id: "job-recovery",
      profileId: "profile-recovery",
      libraryRoot: "/library",
      deviceMusicRoot: "/device/Music",
      libraryScanGeneration: "library",
      deviceScanGeneration: "device",
      operations: [],
      blocked: false,
      blockReasons: [],
    });
    database.startSyncJob(plan);
    const journal = new SqliteJournal(database);
    await journal.append(
      pendingJournalEntry("job-recovery", {
        id: "add:track.mp3",
        relativePath: "track.mp3",
        direction: "outbound",
        action: "add",
        reason: "test",
        bytes: 1n,
        requiresApproval: true,
        approved: true,
      }),
    );
    await journal.update("job-recovery", "add:track.mp3", {
      state: "copying",
      tempPath: "/device/Music/.rocksync-tmp-test",
    });
    database.markInterruptedJobs();
    const jobs = database.getRecoveryJobs();
    expect(jobs[0].state).toBe("interrupted");
    expect(jobs[0].operations[0].state).toBe("failed");
    expect(jobs[0].operations[0].tempPath).toContain(".rocksync-tmp");
    database.close();
  });

  it("persists scan caches, global settings and profile renames across database instances", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-db-cache-"));
    roots.push(root);
    const file = path.join(root, "rocksync.sqlite");
    const scan: ScanResult = {
      generationId: "cached-generation",
      root: "/synthetic/library",
      rootKind: "library",
      complete: true,
      entries: [
        {
          relativePath: "Artist/track.mp3",
          kind: "file",
          bytes: 12n,
          modifiedAtMs: 1,
          status: "complete",
        },
      ],
      errors: [],
      fileCount: 1,
      folderCount: 1,
      totalBytes: 12n,
      scannedAtMs: 2,
    };
    const database = new AppDatabase(file);
    database.upsertDeviceProfile({
      id: "profile-cache",
      label: "Before rename",
      markerId: "marker-cache",
      authorisedMusicPath: "Music",
      autoSyncEnabled: false,
    });
    database.saveScanCache("library:primary", scan);
    database.setBooleanSetting("automatic-sync-paused", true);
    expect(database.getScanCache("library:primary")).toEqual(scan);
    expect(database.getBooleanSetting("automatic-sync-paused")).toBe(true);
    expect(database.renameDeviceProfile("profile-cache", "After rename")?.label).toBe(
      "After rename",
    );
    database.close();

    const reopened = new AppDatabase(file);
    expect(reopened.getScanCache("library:primary")).toEqual(scan);
    expect(reopened.getDeviceProfiles()[0].label).toBe("After rename");
    expect(reopened.getBooleanSetting("automatic-sync-paused")).toBe(true);
    reopened.close();
  });
});
