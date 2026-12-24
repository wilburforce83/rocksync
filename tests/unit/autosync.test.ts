import { describe, expect, it } from "vitest";
import { isSafeAutomaticAddPlan } from "../../src/domain/autosync";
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
  it("allows only vacant outbound additions", () => {
    expect(isSafeAutomaticAddPlan(plan("add"))).toBe(true);
    expect(isSafeAutomaticAddPlan(plan("update"))).toBe(false);
    expect(isSafeAutomaticAddPlan(plan("restore"))).toBe(false);
    expect(isSafeAutomaticAddPlan(plan("add", true))).toBe(false);
    expect(isSafeAutomaticAddPlan(plan("add", false))).toBe(true);
  });
});
