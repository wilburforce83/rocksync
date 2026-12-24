import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppDatabase } from "../../src/db/database";
import { SqliteJournal, pendingJournalEntry } from "../../src/sync/journal";
import type { DeviceProfile, PlanOperation } from "../../src/shared/types";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("local SQLite records", () => {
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
    database.close();
  });
});
