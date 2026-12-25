import type { CapacityResult, MountedVolume } from "../../shared/types";
import { formatTransferSize as size } from "./TransferProgress";

interface CapacityStripProps {
  selectedBytes?: bigint;
  volume?: MountedVolume;
  capacity?: CapacityResult;
  transferring: boolean;
}

export default function CapacityStrip({
  selectedBytes,
  volume,
  capacity,
  transferring,
}: CapacityStripProps) {
  const total = capacity?.totalBytes ?? volume?.totalBytes;
  const free = capacity?.freeBytes ?? volume?.freeBytes;
  if (!volume || free === undefined || !total)
    return (
      <section className="capacityStrip muted" aria-label="Device storage">
        {volume ? "Storage information unavailable" : "No device selected"}
      </section>
    );
  // New free-space readings during automatic copying already include committed files.
  // Only an actual plan can give a stable projection while a transfer is in progress.
  const showProjection = !!capacity || selectedBytes !== undefined;
  const add = capacity?.additionsBytes ?? selectedBytes ?? 0n;
  const projected = capacity?.projectedFreeBytes ?? free - add;
  const blocked = capacity ? !capacity.fits : projected < 0n;
  const percentage = (bytes: bigint) =>
    Math.min(100, Math.max(0, (100 * Number(bytes)) / Number(total)));
  const used = percentage(total - free);
  const delta = Math.min(100 - used, percentage(free - projected));
  const detail = [
    size(total - free) + " used of " + size(total),
    size(free) + (showProjection ? " free before sync" : " free"),
    ...(capacity
      ? [
          "Managed " + size(capacity.existingManagedBytes ?? 0n),
          "Unmanaged " + size(capacity.unmanagedMusicBytes ?? 0n),
          "Other " + size(capacity.otherBytes ?? 0n),
          "Incoming " + size(capacity.incomingBytes ?? 0n),
          "Reserve " + size(capacity.reserveBytes ?? 0n),
          "Peak overhead " + size(capacity.temporaryBytes ?? 0n),
          ...(capacity.masterProjectedFreeBytes !== undefined
            ? ["Library after import " + size(capacity.masterProjectedFreeBytes)]
            : []),
        ]
      : []),
  ].join("\n");
  return (
    <section className="capacityStrip" aria-label="Device storage projection" title={detail}>
      <span>
        {size(total - free)} of {size(total)} used
      </span>
      <div className="capacityBar" aria-hidden="true">
        <span style={{ width: used + "%" }} />
        <span className="capacityNew" style={{ width: delta + "%" }} />
      </div>
      {showProjection && (
        <span className="capacityDelta">
          {transferring ? "Planned" : "To add"} {size(add)}
          {!!capacity?.releasesBytes && " · Remove " + size(capacity.releasesBytes)}
          {!!capacity?.incomingBytes && " · Import " + size(capacity.incomingBytes)}
        </span>
      )}
      <span className={blocked ? "blocked" : ""}>
        {!showProjection
          ? size(free) + " free"
          : projected < 0n
            ? size(-projected) + " over capacity"
            : size(projected) + " free after sync"}
        {blocked && projected >= 0n && " · Space check failed"}
      </span>
      <span className="srOnly">{detail}</span>
    </section>
  );
}
