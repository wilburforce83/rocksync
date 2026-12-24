import { promises as fs } from "node:fs";
import type { CapacitySnapshot } from "../shared/types";
import { defaultReserveBytes } from "../domain/capacity";

export async function readCapacity(root: string): Promise<CapacitySnapshot> {
  const stats = await fs.statfs(root, { bigint: true });
  const capacityBytes = stats.blocks * stats.bsize;
  const freeBytes = stats.bavail * stats.bsize;
  return {
    capacityBytes,
    freeBytes,
    reserveBytes: defaultReserveBytes(capacityBytes),
    temporaryPeakBytes: 0n,
    measured: capacityBytes > 0n,
    allocationUnitBytes: stats.bsize,
    allocationMeasured: stats.bsize > 0n,
  };
}
