import { describe, expect, it } from "vitest";
import { isSafeAutomaticAddPlan } from "../../src/domain/autosync";
import { buildPlan } from "../../src/domain/planner";
import type { FileEvidence, ManagedEntry, SelectionRule } from "../../src/shared/types";
import { createImmutablePlan } from "../../src/domain/plan";

function plan(action: "add" | "restore" | "update", blocked = false, sourceSha256?: string) {
  return createImmutablePlan({
    id: `plan-${action}-${blocked}`,
    profileId: "profile",
    libraryRoot: "/library",
    deviceMusicRoot: "/device/Music",
    libraryScanGeneration: "library",
    deviceScanGeneration: "device",
    operations: [
      {
        id: `${action}:song.mp3`,
        relativePath: "song.mp3",
        direction: "outbound",
        action,
        reason: "test",
        bytes: 1n,
        requiresApproval: true,
        sourceSha256,
      },
    ],
    blocked,
    blockReasons: blocked ? ["blocked"] : [],
  });
}

describe("safe automatic synchronisation", () => {
  function inventory() {
    const track = "Album/Café.mp3";
    const file = (relativePath: string): FileEvidence => ({
      relativePath,
      kind: "file",
      bytes: 11n,
      status: "complete",
      modifiedAtMs: 1,
    });
    const prior: ManagedEntry = {
      profileId: "player",
      relativePath: track,
      bytes: 11n,
      sourceSha256: "previous",
      deviceSha256: "previous",
      verifiedAtMs: 1,
    };
    return {
      track,
      library: new Map([
        [track, file(track)],
        ["new.mp3", file("new.mp3")],
      ]),
      device: new Map([[track, file(track)]]),
      baseline: new Map([[track, { ...file(track), sha256: prior.sourceSha256 }]]),
      managed: new Set([track]),
      automatic: new Map([[track, prior]]),
      rules: [{ relativePath: "", state: "include", scope: "folder" }] as SelectionRule[],
    };
  }
  it("never labels existing pairs verified during an inventory check", () => {
    const data = inventory();
    const result = buildPlan(data);
    expect(result.blocked).toBe(false);
    expect(result.comparisons.map((item) => item.relativePath)).toEqual(["new.mp3"]);
    expect(result.operations.map((item) => item.action)).toEqual(["add"]);
    expect(buildPlan({ ...data, automatic: undefined }).blocked).toBe(true);
  });
  it.each([
    "restore",
    "missing source",
    "size change",
    "unmanaged",
    "deselected",
    "alias",
    "unreadable",
    "device only",
  ])("defers %s to explicit review", (issue) => {
    const data = inventory();
    const { device, library, track, automatic } = data;
    const item = device.get(track)!;
    if (issue === "restore") device.clear();
    if (issue === "missing source") library.delete(track);
    if (issue === "size change") item.bytes++;
    if (issue === "unmanaged") {
      automatic.clear();
      data.baseline.clear();
      data.managed.clear();
    }
    if (issue === "deselected")
      data.rules.push({ relativePath: track, state: "exclude", scope: "file" });
    if (issue === "alias") {
      const alias = track.toUpperCase().normalize("NFD");
      library.set(alias, { ...item, relativePath: alias });
    }
    if (issue === "unreadable") item.status = "unreadable";
    if (issue === "device only") device.set("other.mp3", { ...item, relativePath: "other.mp3" });
    const result = buildPlan(data);
    if (issue === "missing source") {
      const manual = buildPlan({ ...data, automatic: undefined });
      expect(manual.blocked).toBe(false);
      expect(manual.operations.map((op) => op.action)).toEqual(["remove", "unmanage", "add"]);
      return;
    }
    expect(result.blocked).toBe(true);
    expect(result.operations.every((op) => op.action === "add" && op.relativePath !== track)).toBe(
      true,
    );
  });

  it("allows only vacant outbound additions", () => {
    expect(isSafeAutomaticAddPlan(plan("add"))).toBe(true);
    expect(isSafeAutomaticAddPlan(plan("update"))).toBe(false);
    expect(isSafeAutomaticAddPlan(plan("restore"))).toBe(false);
    expect(isSafeAutomaticAddPlan(plan("add", true))).toBe(false);
    expect(isSafeAutomaticAddPlan(plan("add", false))).toBe(true);
  });
});
