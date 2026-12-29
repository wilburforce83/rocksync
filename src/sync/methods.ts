import type { PlanOperation } from "../shared/types";
import type { Capabilities } from "./io";

// Capabilities are determined in the main process before review. Never accept
// a publication method or a file path from a renderer approval.
export function assignMethods(
  operations: PlanOperation[],
  device: Capabilities,
  library: Capabilities,
  automatic: boolean,
) {
  for (const op of operations) {
    const caps = op.direction === "inbound" ? library : device;
    if (
      op.action === "adopt" ||
      op.action === "unmanage" ||
      (op.action === "remove" && op.removeAndExclude)
    )
      continue;
    if ((op.action === "remove" || op.action === "update") && !device.exclusive)
      op.unavailable =
        "This filesystem cannot safely move the original to recovery. The original will stay on the player.";
    if (op.direction !== "device" && caps.fat && op.bytes > 4294967295n)
      op.unavailable = "This file is too large for FAT32. Choose a file smaller than 4 GiB.";
    op.method = caps.exclusive
      ? "rename"
      : !automatic && op.action === "add" && op.direction === "outbound" && (caps.fat || caps.exfat)
        ? "direct"
        : "staged";
  }
}
