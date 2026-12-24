import type { CapacityResult, CapacitySnapshot, PlanOperation } from "../shared/types";

export const MIB = 1024n * 1024n;
export const GIB = 1024n * MIB;

export function defaultReserveBytes(capacityBytes: bigint): bigint {
  const percentage = capacityBytes / 200n;
  return percentage > 256n * MIB ? percentage : 256n * MIB;
}

export function calculateCapacity(
  snapshot: CapacitySnapshot,
  operations: PlanOperation[],
): CapacityResult {
  if (!snapshot.measured || snapshot.capacityBytes <= 0n || snapshot.freeBytes < 0n) {
    return {
      additionsBytes: 0n,
      releasesBytes: 0n,
      projectedFreeBytes: 0n,
      peakFreeBytes: 0n,
      fits: false,
      reason: "Device capacity is unavailable or invalid.",
    };
  }
  const additionsBytes = operations
    .filter((operation) => operation.direction === "outbound" && operation.action !== "remove")
    .reduce((total, operation) => total + operation.bytes, 0n);
  const releasesBytes = operations
    .filter(
      (operation) =>
        operation.direction === "device" &&
        operation.action === "remove" &&
        operation.approved === true,
    )
    .reduce((total, operation) => total + operation.bytes, 0n);
  const projectedFreeBytes = snapshot.freeBytes - additionsBytes + releasesBytes;
  const peakFreeBytes = snapshot.freeBytes - additionsBytes - snapshot.temporaryPeakBytes;
  const fits =
    projectedFreeBytes >= snapshot.reserveBytes && peakFreeBytes >= snapshot.reserveBytes;
  return {
    additionsBytes,
    releasesBytes,
    projectedFreeBytes,
    peakFreeBytes,
    fits,
    reason: fits
      ? undefined
      : "The plan would breach the configured free-space reserve or peak-space budget.",
  };
}

export function formatBytes(bytes: bigint, unit: "GiB" | "GB" = "GiB"): string {
  const divisor = unit === "GiB" ? GIB : 1_000_000_000n;
  const whole = bytes / divisor;
  const remainder = bytes < 0n ? 0n : bytes % divisor;
  const decimal = Number((remainder * 10n) / divisor);
  return `${whole.toString()}.${decimal} ${unit}`;
}
