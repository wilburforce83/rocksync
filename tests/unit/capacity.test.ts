import { assignMethods } from "../../src/sync/methods";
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
  it("credits verified direct removals before additions on a full device", () => {
    const snapshot = {
      capacityBytes: 10000n,
      freeBytes: 0n,
      measured: true,
      temporaryPeakBytes: 0n,
      reserveBytes: 500n,
    };
    const op = { ...operation(5000n, "remove"), removeAndExclude: true, approved: true };
    const caps = { fat: false, exfat: true, exclusive: false };
    assignMethods([op], caps, caps, false);
    expect(op.unavailable).toBeUndefined();
    expect(calculateCapacity(snapshot, [op])).toMatchObject({
      fits: true,
      releasesBytes: 5000n,
      projectedFreeBytes: 5000n,
    });
    expect(calculateCapacity(snapshot, [op, operation(50n)]).fits).toBe(true);
    expect(calculateCapacity({ ...snapshot, measured: false }, [op]).fits).toBe(false);
    expect(calculateCapacity(snapshot, [{ ...op, approved: false }]).releasesBytes).toBe(0n);
  });
  it("budgets the extra staging file for serial no-clobber transfers on both sides", () => {
    const result = calculateCapacity(
      {
        capacityBytes: 10000n,
        freeBytes: 3300n,
        reserveBytes: 500n,
        measured: true,
        temporaryPeakBytes: 0n,
        masterMeasured: true,
        masterFreeBytes: 1800n,
        masterReserveBytes: 500n,
      },
      [
        operation(500n),
        operation(1200n),
        { ...operation(800n), direction: "inbound", action: "import" },
      ],
    );
    expect(result.projectedFreeBytes).toBe(1600n);
    expect(result.peakFreeBytes).toBe(400n);
    expect(result.masterFits).toBe(false);
    expect(result.fits).toBe(false);
  });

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

  it("rounds projected allocations and checks master import capacity separately", () => {
    const snapshot: CapacitySnapshot = {
      capacityBytes: 10_000n,
      freeBytes: 4_000n,
      reserveBytes: 1_000n,
      temporaryPeakBytes: 500n,
      allocationUnitBytes: 1_024n,
      allocationMeasured: true,
      measured: true,
      masterFreeBytes: 1_500n,
      masterReserveBytes: 1_000n,
      masterMeasured: true,
    };
    const result = calculateCapacity(snapshot, [
      operation(1_025n),
      {
        ...operation(600n),
        direction: "inbound",
        action: "import",
      },
    ]);
    expect(result.additionsBytes).toBe(2_048n);
    expect(result.incomingBytes).toBe(1_024n);
    expect(result.masterProjectedFreeBytes).toBe(476n);
    expect(result.masterFits).toBe(false);
    expect(result.fits).toBe(false);
  });
});
it("budgets one allocation on qualified paths, without credit for a retained backup", () => {
  const master = { exclusive: true, fat: false, exfat: false };
  const fat = { exclusive: false, fat: true, exfat: false };
  const copies = [
    operation(513n),
    { ...operation(300n), direction: "inbound" as const, action: "import" as const },
  ];
  assignMethods(copies, fat, master, false);
  expect(copies.map((op) => op.method)).toEqual(["direct", "rename"]);
  const capacity = {
    capacityBytes: 10000n,
    measured: true,
    freeBytes: 1600n,
    reserveBytes: 500n,
    temporaryPeakBytes: 0n,
    allocationUnitBytes: 512n,
    masterAllocationUnitBytes: 4096n,
    masterFreeBytes: 4600n,
    masterMeasured: true,
    masterReserveBytes: 500n,
  };
  expect(calculateCapacity(capacity, copies)).toMatchObject({
    fits: true,
    peakFreeBytes: 576n,
    masterProjectedFreeBytes: 504n,
  });
  assignMethods(copies, fat, master, true);
  expect(copies[0].method).toBe("staged");
  expect(calculateCapacity(capacity, copies).fits).toBe(false);
  const restricted = [operation(4n * GIB), operation(512n, "update"), operation(512n, "remove")];
  assignMethods(restricted, fat, master, false);
  expect(restricted.every((op) => op.unavailable)).toBe(true);
  const exfat = { exclusive: true, fat: false, exfat: true };
  const large = [operation(4n * GIB)];
  assignMethods(large, exfat, master, false);
  expect(large[0].method).toBe("rename");
  expect(large[0].unavailable).toBeUndefined();
  expect(
    calculateCapacity(capacity, [
      { ...operation(512n, "remove"), approved: true, method: "rename" },
    ]).releasesBytes,
  ).toBe(0n);
});
