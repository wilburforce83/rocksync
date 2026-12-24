import type { PlanOperation, SyncProgress, TransferInfo } from "../shared/types";

export function selectedTransfers(operations: PlanOperation[], selected?: ReadonlySet<string>) {
  let inbound = 0n;
  let outbound = 0n;
  let count = 0;
  for (const op of operations) {
    if (op.requiresApproval && !(selected ? selected.has(op.id) : op.approved)) continue;
    count++;
    if (op.direction === "inbound") inbound += op.bytes;
    if (op.direction === "outbound") outbound += op.bytes;
  }
  return { inbound, outbound, count, bytes: inbound + outbound };
}

export function previewSeconds(
  { inbound, outbound }: ReturnType<typeof selectedTransfers>,
  history?: TransferInfo,
): number | undefined {
  if ((inbound && !history?.inboundBps) || (outbound && !history?.outboundBps)) return;
  const seconds =
    Number(outbound) / (history?.outboundBps || 1) + Number(inbound) / (history?.inboundBps || 1);
  return seconds > 0 && Number.isFinite(seconds) ? seconds : undefined;
}

export function remainingSeconds(progress: SyncProgress): number | undefined {
  const { totalBytes, verifiedBytes, recentBps, averageBps } = progress;
  if (!averageBps || verifiedBytes >= totalBytes) return;
  // Give the last two minutes more weight, while smoothing short bursts.
  const rate = recentBps ? (2 * recentBps + averageBps) / 3 : averageBps;
  const seconds = Number(totalBytes - verifiedBytes) / rate;
  return seconds > 0 && Number.isFinite(seconds) ? seconds : undefined;
}
