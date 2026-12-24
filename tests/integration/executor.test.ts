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
import type { DeviceProfile, PlanOperation } from "../../src/shared/types";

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
    const plan = makePlan(profile, libraryRoot, deviceMusicRoot, [operation]);
    const result = await executePlan({ plan, profile, reserveBytes: 1n, journal });
    expect(result.state).toBe("completed");
    expect(await fs.readFile(path.join(deviceMusicRoot, operation.relativePath), "utf8")).toBe(
      "synthetic-track-v1",
    );
    expect((await journal.list(plan.id))[0].state).toBe("committed");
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
});
