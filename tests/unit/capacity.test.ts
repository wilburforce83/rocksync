import { describe, expect, it } from "vitest";
import { calculateCapacity, defaultReserveBytes, GIB, MIB } from "../../src/domain/capacity";
import type { CapacitySnapshot, PlanOperation } from "../../src/shared/types";

const operation = (bytes: bigint, action: PlanOperation["action"] = "add"): PlanOperation => ({
  id: action,
  relativePath: `${action}.mp3`,
  direction: action === "remove" ? "device" : "outbound",
  action,
  reason: "test",
  bytes,
  requiresApproval: true,
});

describe("capacity model", () => {
  it("uses at least a 256 MiB reserve", () => {
    expect(defaultReserveBytes(1n * GIB)).toBe(256n * MIB);
    expect(defaultReserveBytes(100n * GIB)).toBe(512n * MIB);
  });

  it("fails when peak temporary usage breaches reserve even if end state could fit", () => {
    const snapshot: CapacitySnapshot = {
      capacityBytes: 10n * GIB,
      freeBytes: 3n * GIB,
      reserveBytes: 256n * MIB,
      temporaryPeakBytes: 2n * GIB,
      measured: true,
    };
    const result = calculateCapacity(snapshot, [operation(1n * GIB)]);
    expect(result.projectedFreeBytes).toBe(2n * GIB);
    expect(result.peakFreeBytes).toBe(0n);
    expect(result.fits).toBe(false);
  });

  it("does not count unapproved removals as released space", () => {
    const snapshot: CapacitySnapshot = {
      capacityBytes: 10n * GIB,
      freeBytes: 1n * GIB,
      reserveBytes: 256n * MIB,
      temporaryPeakBytes: 0n,
      measured: true,
    };
    const result = calculateCapacity(snapshot, [
      { ...operation(2n * GIB, "remove"), requiresApproval: false },
    ]);
    expect(result.releasesBytes).toBe(0n);
  });

  it("requires rollback headroom for an approved removal backup", () => {
    const snapshot: CapacitySnapshot = {
      capacityBytes: 10n * GIB,
      freeBytes: 1n * GIB,
      reserveBytes: 256n * MIB,
      temporaryPeakBytes: 2n * GIB,
      measured: true,
    };
    const result = calculateCapacity(snapshot, [
      { ...operation(2n * GIB, "remove"), approved: true },
    ]);
    expect(result.releasesBytes).toBe(2n * GIB);
    expect(result.peakFreeBytes).toBe(-1n * GIB);
    expect(result.fits).toBe(false);
  });
});
