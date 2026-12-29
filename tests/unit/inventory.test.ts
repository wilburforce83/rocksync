import { expect, it } from "vitest";
import { checkedPairs, matchesInventory } from "../../src/domain/inventory";
import { readBoth } from "../../src/main/comparison";
import type { FileEvidence, ManagedEntry } from "../../src/shared/types";

const file: FileEvidence = {
  relativePath: "Artist/track.flac",
  status: "complete",
  kind: "file",
  bytes: 900n,
  modifiedAtMs: 15000,
};
const pair: ManagedEntry = {
  profileId: "player",
  relativePath: file.relativePath,
  bytes: file.bytes,
  sourceSha256: "verified",
  deviceSha256: "verified",
  verifiedAtMs: 18000,
};

it("uses path and size for the routine managed-pair check", () => {
  expect(matchesInventory(file, { ...file, modifiedAtMs: 13000 }, pair)).toBe(true);
  const player = { ...file, modifiedAtMs: 10000 };
  expect(matchesInventory(file, player, pair)).toBe(true);
  const current = {
    ...pair,
    libraryKey: "a",
    sourceModifiedAtMs: 15000,
    deviceModifiedAtMs: 10000,
  };
  expect(matchesInventory(file, player, current, "a")).toBe(true);
  expect(matchesInventory(file, player, current, "b")).toBe(false);
  expect(matchesInventory(file, { ...player, modifiedAtMs: 10001 }, current, "a")).toBe(true);
  expect(matchesInventory(file, player, { ...current, deviceVersion: "changed" }, "a")).toBe(true);
  expect(matchesInventory(file, player, { ...current, needsCheck: true }, "a")).toBe(false);
  expect(matchesInventory(file, player, { ...current, deviceSha256: "different" }, "a")).toBe(
    false,
  );
  expect(matchesInventory(file, { ...player, bytes: 901n }, pair)).toBe(false);
});

it("leaves unchecked ownership alone and remembers even identical edits on both sides", () => {
  const files = (sha256?: string) => new Map([[file.relativePath, { ...file, sha256 }]]);
  expect(checkedPairs([pair], files(), files("verified")).size).toBe(0);
  expect(checkedPairs([pair], files("new"), files("new")).get(file.relativePath)).toBeNull();
  expect(
    checkedPairs([pair], files("verified"), files("verified")).get(file.relativePath),
  ).toMatchObject({ sourceModifiedAtMs: 15000, deviceModifiedAtMs: 15000 });
});

it("cancels and waits for the other reader when a drive fails", async () => {
  let drained = false;
  const task = readBoth(
    new AbortController().signal,
    async (signal) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      drained = true;
    },
    async () => {
      throw new Error("drive disconnected");
    },
  );
  await expect(task).rejects.toThrow(/drive disconnected/);
  expect(drained).toBe(true);
});
