import { describe, expect, it } from "vitest";
import {
  createImmutablePlan,
  getStalePlanReasons,
  hashEvidence,
  verifyPlanHash,
} from "../../src/domain/plan";
import type { CapacityResult, PlanOperation } from "../../src/shared/types";

const operation: PlanOperation = {
  id: "add:song.mp3",
  relativePath: "song.mp3",
  direction: "outbound",
  action: "add",
  reason: "Selected library file.",
  bytes: 12n,
  requiresApproval: true,
  approved: true,
};

describe("immutable reviewed plans", () => {
  it("has a stable hash and detects tampering", () => {
    const plan = createImmutablePlan({
      id: "plan-1",
      profileId: "device-1",
      libraryRoot: "/library",
      deviceMusicRoot: "/device/Music",
      libraryScanGeneration: "library-scan",
      deviceScanGeneration: "device-scan",
      operations: [operation],
      blocked: false,
      blockReasons: [],
    });
    expect(verifyPlanHash(plan)).toBe(true);
    plan.operations[0].relativePath = "changed.mp3";
    expect(verifyPlanHash(plan)).toBe(false);
  });

  it("keeps capacity evidence inside the immutable hash", () => {
    const capacity: CapacityResult = {
      additionsBytes: 12n,
      releasesBytes: 0n,
      projectedFreeBytes: 100n,
      peakFreeBytes: 88n,
      fits: true,
    };
    const plan = createImmutablePlan({
      id: "plan-capacity",
      profileId: "device-1",
      libraryRoot: "/library",
      deviceMusicRoot: "/device/Music",
      libraryScanGeneration: "library-scan",
      deviceScanGeneration: "device-scan",
      operations: [operation],
      blocked: false,
      blockReasons: [],
      capacity,
    });
    expect(plan.capacity).toEqual(capacity);
    expect(verifyPlanHash(plan)).toBe(true);
    plan.capacity!.fits = false;
    expect(verifyPlanHash(plan)).toBe(false);
  });

  it("fingerprints content evidence independently of absolute roots", () => {
    const first = new Map([
      [
        "Artist/Track.mp3",
        {
          relativePath: "Artist/Track.mp3",
          kind: "file" as const,
          bytes: 4n,
          modifiedAtMs: 1,
          sha256: "hash-a",
          status: "complete" as const,
        },
      ],
    ]);
    const second = new Map([
      [
        "Artist/Track.mp3",
        {
          ...first.get("Artist/Track.mp3")!,
          sha256: "hash-b",
        },
      ],
    ]);
    expect(hashEvidence(first)).not.toBe(hashEvidence(second));
  });

  it("invalidates a plan when roots, profile or scan generations change", () => {
    const plan = createImmutablePlan({
      id: "plan-1",
      profileId: "device-1",
      libraryRoot: "/library",
      deviceMusicRoot: "/device/Music",
      libraryScanGeneration: "library-scan",
      deviceScanGeneration: "device-scan",
      operations: [],
      blocked: false,
      blockReasons: [],
    });
    expect(
      getStalePlanReasons(plan, {
        profileId: "device-2",
        libraryRoot: "/library",
        deviceMusicRoot: "/device/Music",
        libraryScanGeneration: "new",
        deviceScanGeneration: "new-device",
      }),
    ).toHaveLength(3);
  });
});
