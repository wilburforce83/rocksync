import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { registerDevice } from "../../src/devices/registration";
import { sha256File } from "../../src/filesystem/scan";
import { createImmutablePlan } from "../../src/domain/plan";
import { executePlan } from "../../src/sync/executor";
import { MemoryJournal } from "../../src/sync/journal";
import { copyVerifiedFile } from "../../src/sync/copy";
import type { DeviceProfile, PlanOperation, SyncProgress } from "../../src/shared/types";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-executor-"));
  roots.push(root);
  const libraryRoot = path.join(root, "library");
  const volumeRoot = path.join(root, "device");
  await fs.mkdir(path.join(libraryRoot, "Artist", "Album"), { recursive: true });
  await fs.mkdir(path.join(volumeRoot, "Music"), { recursive: true });
  const profile = await registerDevice({
    volumeRoot,
    musicRelativePath: "Music",
    label: "Synthetic device",
    volumeId: "fixture-volume",
  });
  return {
    root,
    libraryRoot,
    volumeRoot,
    deviceMusicRoot: path.join(volumeRoot, "Music"),
    profile,
  };
}

function makePlan(
  profile: DeviceProfile,
  libraryRoot: string,
  deviceMusicRoot: string,
  operations: PlanOperation[],
) {
  return createImmutablePlan({
    id: `plan-${Date.now()}-${Math.random()}`,
    profileId: profile.id,
    libraryRoot,
    deviceMusicRoot,
    libraryScanGeneration: "library-generation",
    deviceScanGeneration: "device-generation",
    operations,
    blocked: false,
    blockReasons: [],
  });
}

describe("verified sync executor on synthetic roots", () => {
  it("reports per-pass work separately from committed progress", async () => {
    const { libraryRoot, deviceMusicRoot } = await fixture();
    const length = 1024 * 1024 + 15;
    await fs.writeFile(path.join(libraryRoot, "large.mp3"), Buffer.alloc(length, 29));
    const activities: Array<[string, bigint]> = [];
    await copyVerifiedFile(libraryRoot, deviceMusicRoot, "large.mp3", {
      onActivity: (phase, bytes) => activities.push([phase, bytes]),
    });
    for (const phase of ["staging", "checking-stage", "writing", "checking-file"]) {
      expect(activities.filter(([name]) => name === phase)).toEqual([
        [phase, 1048576n],
        [phase, BigInt(length)],
      ]);
    }
  });

  it.each(["update", "remove"] as const)(
    "preserves an unexpected file appearing during %s",
    async (action) => {
      const { libraryRoot, deviceMusicRoot, profile } = await fixture();
      const relativePath = "file.mp3";
      const target = path.join(deviceMusicRoot, relativePath);
      await fs.writeFile(target, "old");
      await fs.writeFile(path.join(libraryRoot, relativePath), "new");
      const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
        {
          id: action + ":file.mp3",
          relativePath,
          direction: action === "remove" ? "device" : "outbound",
          action,
          reason: "synthetic race",
          bytes: 3n,
          requiresApproval: true,
          approved: true,
          expectedDestinationSha256: await sha256File(target),
        },
      ]);
      const journal = new MemoryJournal();
      const result = await executePlan({
        plan,
        profile,
        reserveBytes: 1n,
        journal,
        faultInjector: { beforeCommit: () => fs.writeFile(target, "independent change") },
      });
      expect(result.state).toBe("failed");
      expect(await fs.readFile(target, "utf8")).toBe("independent change");
      const [record] = await journal.list(plan.id);
      expect(await fs.readFile(record.backupPath!, "utf8")).toBe("old");
    },
  );

  it("checks the device again after copying to temporary storage", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const relativePath = "track.mp3";
    await fs.writeFile(path.join(libraryRoot, relativePath), "new");
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: "add:track",
        relativePath,
        direction: "outbound",
        action: "add",
        reason: "synthetic disconnection",
        bytes: 3n,
        requiresApproval: true,
        approved: true,
      },
    ]);
    const result = await executePlan({
      plan,
      profile,
      reserveBytes: 1n,
      journal: new MemoryJournal(),
      faultInjector: {
        beforeCommit: () => fs.unlink(path.join(deviceMusicRoot, ".rocksync-device.json")),
      },
    });
    expect(result.state).toBe("failed");
    await expect(fs.stat(path.join(deviceMusicRoot, relativePath))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("copies an approved addition and records a committed journal entry", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const source = path.join(libraryRoot, "Artist/Album/track.mp3");
    await fs.writeFile(source, Buffer.from("synthetic-track-v1"));
    const hash = await sha256File(source);
    const operation: PlanOperation = {
      id: "add:Artist/Album/track.mp3",
      relativePath: "Artist/Album/track.mp3",
      direction: "outbound",
      action: "add",
      reason: "selected",
      bytes: 18n,
      requiresApproval: true,
      approved: true,
      sourceSha256: hash,
    };
    const journal = new MemoryJournal();
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      { ...operation, id: "add:unselected", relativePath: "unselected.mp3", approved: false },
      operation,
    ]);
    let progressSha256: string | undefined;
    const events: SyncProgress[] = [];
    const result = await executePlan({
      plan,
      profile,
      reserveBytes: 1n,
      journal,
      onTransfer: (event) => events.push(event),
      onProgress: (progress) => {
        progressSha256 = progress.sha256;
      },
    });
    expect(result.state).toBe("completed");
    expect(progressSha256).toBe(hash);
    expect(events[0]).toMatchObject({ completed: 0, total: 1, verifiedBytes: 0n, totalBytes: 18n });
    expect(events.at(-1)).toMatchObject({
      completed: 1,
      total: 1,
      phase: "committed",
      verifiedBytes: 18n,
    });
    expect(await fs.readFile(path.join(deviceMusicRoot, operation.relativePath), "utf8")).toBe(
      "synthetic-track-v1",
    );
    expect((await journal.list(plan.id)).map((entry) => entry.state)).toEqual([
      "skipped",
      "committed",
    ]);
  });

  it("updates only an unchanged managed target and leaves a verified rollback copy", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const relativePath = "Artist/Album/track.mp3";
    const source = path.join(libraryRoot, relativePath);
    const target = path.join(deviceMusicRoot, relativePath);
    await fs.writeFile(source, "library-v2");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, "device-v1");
    const expectedDestinationSha256 = createHash("sha256").update("device-v1").digest("hex");
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: `update:${relativePath}`,
        relativePath,
        direction: "outbound",
        action: "update",
        reason: "library changed",
        bytes: 10n,
        requiresApproval: true,
        approved: true,
        expectedDestinationSha256,
      },
    ]);
    const result = await executePlan({
      plan,
      profile,
      reserveBytes: 1n,
      journal: new MemoryJournal(),
    });
    expect(result.state).toBe("completed");
    expect(await fs.readFile(target, "utf8")).toBe("library-v2");
    expect(
      await fs.stat(path.join(deviceMusicRoot, ".rocksync-recovery", plan.id, relativePath)),
    ).toBeTruthy();
  });

  it("imports only with approval and never removes the device source", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const relativePath = "Direct/extra.ogg";
    const deviceFile = path.join(deviceMusicRoot, relativePath);
    await fs.mkdir(path.dirname(deviceFile), { recursive: true });
    await fs.writeFile(deviceFile, "device-only-content");
    const hash = await sha256File(deviceFile);
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: `import:${relativePath}`,
        relativePath,
        direction: "inbound",
        action: "import",
        reason: "approved import",
        bytes: 19n,
        requiresApproval: true,
        approved: true,
        sourceSha256: hash,
      },
    ]);
    const result = await executePlan({
      plan,
      profile,
      incomingDirectory: libraryRoot,
      reserveBytes: 1n,
      journal: new MemoryJournal(),
    });
    if (result.state !== "completed") throw new Error(result.error ?? "unknown executor failure");
    expect(await fs.readFile(deviceFile, "utf8")).toBe("device-only-content");
    expect(
      await fs.readFile(
        path.join(libraryRoot, "Incoming", "device-Synthetic_device", relativePath),
        "utf8",
      ),
    ).toBe("device-only-content");
  });

  it("skips proposed operations that were not approved", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const source = path.join(libraryRoot, "Artist/Album/skipped.mp3");
    await fs.writeFile(source, "skipped-content");
    const journal = new MemoryJournal();
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: "add:Artist/Album/skipped.mp3",
        relativePath: "Artist/Album/skipped.mp3",
        direction: "outbound",
        action: "add",
        reason: "not approved",
        bytes: 15n,
        requiresApproval: true,
      },
    ]);
    const result = await executePlan({ plan, profile, reserveBytes: 1n, journal });
    expect(result.state).toBe("completed");
    expect(result.completedOperations).toBe(0);
    expect((await journal.list(plan.id))[0].state).toBe("skipped");
    await expect(fs.stat(path.join(deviceMusicRoot, "Artist/Album/skipped.mp3"))).rejects.toThrow();
  });

  it("preserves a destination that appears during the no-clobber race", async () => {
    const { libraryRoot, deviceMusicRoot } = await fixture();
    const relativePath = "Artist/Album/race.mp3";
    await fs.writeFile(path.join(libraryRoot, relativePath), "library-content");
    const result = copyVerifiedFile(libraryRoot, deviceMusicRoot, relativePath, {
      beforeCommit: async () => {
        await fs.mkdir(path.dirname(path.join(deviceMusicRoot, relativePath)), { recursive: true });
        await fs.writeFile(path.join(deviceMusicRoot, relativePath), "foreign-content");
      },
    });
    await expect(result).rejects.toThrow();
    expect(await fs.readFile(path.join(deviceMusicRoot, relativePath), "utf8")).toBe(
      "foreign-content",
    );
  });

  it.each(["ownership", "library", "device", "mount", "cancel"] as const)(
    "keeps the device copy when %s changes at the removal boundary",
    async (fault) => {
      const { libraryRoot, deviceMusicRoot, profile } = await fixture();
      const relativePath = "track.flac";
      const source = path.join(libraryRoot, relativePath);
      const target = path.join(deviceMusicRoot, relativePath);
      await fs.writeFile(source, "data");
      await fs.writeFile(target, "data");
      const hash = await sha256File(target);
      const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
        {
          id: "remove:track",
          relativePath,
          direction: "device",
          action: "remove",
          removeAndExclude: true,
          bytes: 4n,
          reason: "user request",
          approved: true,
          requiresApproval: true,
          sourceSha256: hash,
          expectedDestinationSha256: hash,
        },
      ]);
      const controller = new AbortController();
      let owned = true,
        mounted = true;
      const result = await executePlan({
        plan,
        profile,
        journal: new MemoryJournal(),
        reserveBytes: 0n,
        signal: controller.signal,
        ownsCopy: () => owned,
        assertCurrentDevice: async () => {
          if (!mounted) throw new Error("device changed");
        },
        faultInjector: {
          beforeCommit: async () => {
            if (fault === "library") await fs.writeFile(source, "library changed");
            if (fault === "device") await fs.writeFile(target, "device changed");
            if (fault === "ownership") owned = false;
            if (fault === "mount") mounted = false;
            if (fault === "cancel") controller.abort();
          },
        },
      });
      expect(result.state).toBe(fault === "cancel" ? "cancelled" : "failed");
      expect(result.completedOperations).toBe(0);
      expect(await fs.readFile(target, "utf8")).toBe(
        fault === "device" ? "device changed" : "data",
      );
      expect(await fs.readFile(source, "utf8")).toBe(
        fault === "library" ? "library changed" : "data",
      );
    },
  );

  it("backs up a managed removal before deleting the device file", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const relativePath = "Artist/Album/remove.mp3";
    const devicePath = path.join(deviceMusicRoot, relativePath);
    await fs.mkdir(path.dirname(devicePath), { recursive: true });
    await fs.writeFile(devicePath, "managed-device-content");
    const hash = await sha256File(devicePath);
    const journal = new MemoryJournal();
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: `remove:${relativePath}`,
        relativePath,
        direction: "device",
        action: "remove",
        reason: "explicit removal",
        bytes: 21n,
        requiresApproval: true,
        approved: true,
        expectedDestinationSha256: hash,
      },
    ]);
    const result = await executePlan({ plan, profile, reserveBytes: 1n, journal });
    expect(result.state).toBe("completed");
    await expect(fs.stat(devicePath)).rejects.toThrow();
    expect(
      await fs.readFile(
        path.join(deviceMusicRoot, ".rocksync-recovery", plan.id, "removed", relativePath),
        "utf8",
      ),
    ).toBe("managed-device-content");
    expect((await journal.list(plan.id))[0].backupPath).toContain(".rocksync-recovery");
  });

  it("removes a managed device copy when its library source is missing", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const relativePath = "Artist/Album/orphan.mp3";
    const devicePath = path.join(deviceMusicRoot, relativePath);
    await fs.mkdir(path.dirname(devicePath), { recursive: true });
    await fs.writeFile(devicePath, "orphan-device-content");
    const hash = await sha256File(devicePath);
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: `remove-missing:${relativePath}`,
        relativePath,
        direction: "device",
        action: "remove",
        removeAndExclude: true,
        sourceMissing: true,
        reason: "missing library source",
        bytes: 21n,
        requiresApproval: true,
        approved: true,
        sourceSha256: hash,
        expectedDestinationSha256: hash,
      },
    ]);
    const result = await executePlan({
      plan,
      profile,
      reserveBytes: 1n,
      journal: new MemoryJournal(),
      ownsCopy: () => true,
    });
    expect(result.state).toBe("completed");
    await expect(fs.stat(devicePath)).rejects.toThrow();
  });

  it("keeps a missing-source device copy when the user chooses unmanaged", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const relativePath = "Artist/Album/retained.mp3";
    const devicePath = path.join(deviceMusicRoot, relativePath);
    await fs.mkdir(path.dirname(devicePath), { recursive: true });
    await fs.writeFile(devicePath, "retained-device-content");
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: `unmanage-missing:${relativePath}`,
        relativePath,
        direction: "device",
        action: "unmanage",
        sourceMissing: true,
        reason: "missing library source",
        bytes: 23n,
        requiresApproval: true,
        approved: true,
      },
    ]);
    const result = await executePlan({
      plan,
      profile,
      reserveBytes: 1n,
      journal: new MemoryJournal(),
    });
    expect(result.state).toBe("completed");
    expect(await fs.readFile(devicePath, "utf8")).toBe("retained-device-content");
  });

  it("stops before copying when the mounted-device identity changes", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const source = path.join(libraryRoot, "Artist/Album/disconnected.mp3");
    await fs.writeFile(source, "disconnected-content");
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: "add:Artist/Album/disconnected.mp3",
        relativePath: "Artist/Album/disconnected.mp3",
        direction: "outbound",
        action: "add",
        reason: "selected",
        bytes: 20n,
        requiresApproval: true,
        approved: true,
        sourceSha256: await sha256File(source),
      },
    ]);
    const result = await executePlan({
      plan,
      profile,
      reserveBytes: 1n,
      journal: new MemoryJournal(),
      assertCurrentDevice: async () => {
        throw new Error("The registered device was disconnected or remounted; sync stopped.");
      },
    });
    expect(result.state).toBe("failed");
    await expect(
      fs.stat(path.join(deviceMusicRoot, "Artist/Album/disconnected.mp3")),
    ).rejects.toThrow();
  });

  it("halts safely when the current free-space reserve is insufficient", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const source = path.join(libraryRoot, "Artist/Album/full.mp3");
    await fs.writeFile(source, "full-device-content");
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: "add:Artist/Album/full.mp3",
        relativePath: "Artist/Album/full.mp3",
        direction: "outbound",
        action: "add",
        reason: "selected",
        bytes: 19n,
        requiresApproval: true,
        approved: true,
        sourceSha256: await sha256File(source),
      },
    ]);
    const result = await executePlan({
      plan,
      profile,
      reserveBytes: 10n ** 18n,
      journal: new MemoryJournal(),
    });
    expect(result.state).toBe("failed");
    await expect(fs.stat(path.join(deviceMusicRoot, "Artist/Album/full.mp3"))).rejects.toThrow();
  });

  it("records an ambiguous filesystem commit when the journal commit is interrupted", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const relativePath = "Artist/Album/commit-crash.mp3";
    const source = path.join(libraryRoot, relativePath);
    await fs.writeFile(source, "filesystem-committed");
    const journal = new MemoryJournal();
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: `add:${relativePath}`,
        relativePath,
        direction: "outbound",
        action: "add",
        reason: "fault injection",
        bytes: 19n,
        requiresApproval: true,
        approved: true,
        sourceSha256: await sha256File(source),
      },
    ]);
    const result = await executePlan({
      plan,
      profile,
      reserveBytes: 1n,
      journal,
      faultInjector: {
        afterFilesystemCommitBeforeJournal: () => {
          throw new Error("Injected process interruption before journal commit.");
        },
      },
    });
    expect(result.state).toBe("failed");
    expect((await journal.list(plan.id))[0].state).toBe("failed");
    expect(await fs.readFile(path.join(deviceMusicRoot, relativePath), "utf8")).toBe(
      "filesystem-committed",
    );
  });

  it("rejects a concurrent execution for the same device profile", async () => {
    const { libraryRoot, deviceMusicRoot, profile } = await fixture();
    const relativePath = "Artist/Album/concurrent.mp3";
    const source = path.join(libraryRoot, relativePath);
    await fs.writeFile(source, "concurrent-content");
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: `add:${relativePath}`,
        relativePath,
        direction: "outbound",
        action: "add",
        reason: "concurrency guard",
        bytes: 18n,
        requiresApproval: true,
        approved: true,
        sourceSha256: await sha256File(source),
      },
    ]);
    let release!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = executePlan({
      plan,
      profile,
      reserveBytes: 1n,
      journal: new MemoryJournal(),
      faultInjector: {
        beforeCommit: async () => {
          markStarted();
          await gate;
        },
      },
    });
    await started;
    await expect(
      executePlan({ plan, profile, reserveBytes: 1n, journal: new MemoryJournal() }),
    ).rejects.toThrow("already has an active sync job");
    release();
    expect((await first).state).toBe("completed");
  });
});
it.each(["direct", "rename"] as const)(
  "writes once and reads back once on the %s path",
  async (method) => {
    const { libraryRoot, deviceMusicRoot } = await fixture();
    const name = "Artist/Album/Disc 1/Ábç.mp3";
    const bytes = Buffer.alloc(8 * 1024 * 1024 + 71, 32);
    const source = path.join(libraryRoot, name);
    await fs.mkdir(path.dirname(source));
    await fs.writeFile(source, bytes);
    const activities = new Map<string, bigint>();
    const states: string[] = [];
    const result = await copyVerifiedFile(libraryRoot, deviceMusicRoot, name, {
      method,
      onActivity: (phase, count) => activities.set(phase, count),
      onCheckpoint: async (copy) => {
        states.push(copy.step);
      },
    });
    expect(states).toEqual(["intent", "created", "flushed", "publishing", "verified"]);
    expect([...activities.keys()]).toEqual(
      method === "direct" ? ["writing", "checking-file"] : ["staging", "checking-stage"],
    );
    expect([...activities.values()]).toEqual([BigInt(bytes.length), BigInt(bytes.length)]);
    expect(result.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect((await fs.readFile(path.join(deviceMusicRoot, name))).equals(bytes)).toBe(true);
    expect((await fs.readFile(source)).equals(bytes)).toBe(true);
  },
);
it.each(["direct", "rename"] as const)(
  "does not overwrite a late arrival with %s",
  async (method) => {
    const { libraryRoot, deviceMusicRoot } = await fixture();
    const name = "late.mp3";
    const file = path.join(deviceMusicRoot, name);
    await fs.writeFile(path.join(libraryRoot, name), "fixture");
    await expect(
      copyVerifiedFile(libraryRoot, deviceMusicRoot, name, {
        method,
        onCheckpoint: async (copy) => {
          if (copy.step === (method === "direct" ? "intent" : "publishing"))
            await fs.writeFile(file, "keep");
        },
      }),
    ).rejects.toThrow();
    expect(await fs.readFile(file, "utf8")).toBe("keep");
  },
);
it.each(["direct", "rename"] as const)(
  "refuses a source changed before %s publication",
  async (method) => {
    const { libraryRoot, deviceMusicRoot } = await fixture();
    const name = "changed.mp3",
      source = path.join(libraryRoot, name);
    await fs.writeFile(source, "fixture");
    await expect(
      copyVerifiedFile(libraryRoot, deviceMusicRoot, name, {
        method,
        onCheckpoint: async () => {},
        beforeCommit: () => fs.writeFile(source, "independent change"),
      }),
    ).rejects.toThrow(/changed/);
    expect(await fs.readFile(source, "utf8")).toBe("independent change");
  },
);
it("atomically rolls back the journal when saving ownership fails", async () => {
  const { libraryRoot, deviceMusicRoot, profile } = await fixture();
  const { AppDatabase } = await import("../../src/db/database");
  const { SqliteJournal } = await import("../../src/sync/journal");
  const db = new AppDatabase(":memory:");
  try {
    const relativePath = "item.flac";
    await fs.writeFile(path.join(libraryRoot, relativePath), "fixture");
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [
      {
        id: "add:item",
        action: "add",
        direction: "outbound",
        method: "direct",
        relativePath,
        bytes: 7n,
        requiresApproval: true,
        approved: true,
        reason: "new",
      },
    ]);
    db.startSyncJob(plan);
    const save = db.upsertManagedEntry.bind(db);
    db.upsertManagedEntry = (row) => {
      save(row);
      throw new Error("Simulated transaction failure.");
    };
    const result = await executePlan({
      profile,
      plan,
      journal: new SqliteJournal(db),
      reserveBytes: 0n,
    });
    expect(result).toMatchObject({ state: "failed", completedOperations: 0, verifiedBytes: 0n });
    expect(db.getManagedEntries(profile.id)).toHaveLength(0);
    expect(db.listJournal(plan.id)[0]).toMatchObject({
      state: "failed",
      copy: { method: "direct", step: "verified" },
    });
    expect(await fs.readFile(path.join(deviceMusicRoot, relativePath), "utf8")).toBe("fixture");
  } finally {
    db.close();
  }
});
