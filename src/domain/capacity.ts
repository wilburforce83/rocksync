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
  const allocationUnit =
    snapshot.allocationUnitBytes && snapshot.allocationUnitBytes > 0n
      ? snapshot.allocationUnitBytes
      : 1n;
  const allocate = (bytes: bigint): bigint =>
    bytes === 0n ? 0n : ((bytes + allocationUnit - 1n) / allocationUnit) * allocationUnit;
  const additionsBytes = operations
    .filter((operation) => operation.direction === "outbound" && operation.action !== "remove")
    .reduce((total, operation) => total + allocate(operation.bytes), 0n);
  const releasesBytes = operations
    .filter(
      (operation) =>
        operation.direction === "device" &&
        operation.action === "remove" &&
        operation.approved === true &&
        (operation.removeAndExclude || operation.method === undefined),
    )
    .reduce((total, operation) => total + allocate(operation.bytes), 0n);
  const immediateReleasesBytes = operations
    .filter(
      (operation) =>
        operation.direction === "device" &&
        operation.action === "remove" &&
        operation.removeAndExclude &&
        operation.approved === true,
    )
    .reduce((total, operation) => total + allocate(operation.bytes), 0n);
  // A moved original remains allocated in recovery. Do not count its
  // space as released. Only a legacy two-write copy needs a second file.
  const masterUnit = snapshot.masterAllocationUnitBytes || allocationUnit;
  let incomingBytes = 0n;
  let masterPeak = 0n;
  let deviceBytes = 0n;
  let devicePeak = 0n;
  for (const op of operations) {
    const staged = !op.method || op.method === "staged";
    if (op.direction === "outbound") {
      const bytes = allocate(op.bytes);
      deviceBytes += bytes;
      const peak = deviceBytes + (staged ? bytes : 0n);
      if (peak > devicePeak) devicePeak = peak;
    } else if (op.direction === "inbound") {
      const bytes = ((op.bytes + masterUnit - 1n) / masterUnit) * masterUnit;
      incomingBytes += bytes;
      const peak = incomingBytes + (staged ? bytes : 0n);
      if (peak > masterPeak) masterPeak = peak;
    }
  }
  const projectedFreeBytes = snapshot.freeBytes - additionsBytes + releasesBytes;
  const temporaryBytes =
    devicePeak - deviceBytes > snapshot.temporaryPeakBytes
      ? devicePeak - deviceBytes
      : allocate(snapshot.temporaryPeakBytes);
  const peakFreeBytes =
    snapshot.freeBytes + immediateReleasesBytes - additionsBytes - temporaryBytes;
  // Direct removals need no staging space and release their allocation before
  // later copies. Recoverable removals stay allocated in their backup.
  const removalOnly =
    operations.length > 0 &&
    operations.every(
      (op) => op.action === "remove" && op.direction === "device" && op.removeAndExclude,
    );
  const deviceFits =
    removalOnly ||
    (projectedFreeBytes >= snapshot.reserveBytes && peakFreeBytes >= snapshot.reserveBytes);
  const masterProjectedFreeBytes =
    snapshot.masterFreeBytes === undefined ? undefined : snapshot.masterFreeBytes - incomingBytes;
  const masterFits =
    incomingBytes === 0n
      ? true
      : snapshot.masterMeasured === true &&
        masterProjectedFreeBytes !== undefined &&
        masterProjectedFreeBytes >=
          (snapshot.masterReserveBytes ?? 0n) + masterPeak - incomingBytes;
  const fits = deviceFits && masterFits;
  const reasons: string[] = [];
  if (!deviceFits)
    reasons.push("The plan would breach the device free-space reserve or peak-space budget.");
  if (!masterFits)
    reasons.push(
      "The master library does not have measured capacity for approved incoming copies.",
    );
  return {
    additionsBytes,
    releasesBytes,
    projectedFreeBytes,
    peakFreeBytes,
    fits,
    reason: fits ? undefined : reasons.join(" "),
    totalBytes: snapshot.capacityBytes,
    freeBytes: snapshot.freeBytes,
    reserveBytes: snapshot.reserveBytes,
    existingManagedBytes: snapshot.existingManagedBytes,
    unmanagedMusicBytes: snapshot.unmanagedMusicBytes,
    otherBytes: snapshot.otherBytes,
    incomingBytes,
    masterFreeBytes: snapshot.masterFreeBytes,
    masterProjectedFreeBytes,
    masterFits,
    temporaryBytes,
    rollbackBytes: temporaryBytes,
    allocationUnitBytes: snapshot.allocationUnitBytes,
    allocationEstimated: snapshot.allocationMeasured !== true,
  };
}

export function formatBytes(bytes: bigint, unit: "GiB" | "GB" = "GiB"): string {
  const divisor = unit === "GiB" ? GIB : 1_000_000_000n;
  const whole = bytes / divisor;
  const remainder = bytes < 0n ? 0n : bytes % divisor;
  const decimal = Number((remainder * 10n) / divisor);
  return `${whole.toString()}.${decimal} ${unit}`;
}
