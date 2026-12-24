import { formatBytes } from "../../domain/capacity";
import type { CapacityResult, MountedVolume } from "../../shared/types";

interface CapacityStripProps {
  selectedBytes: bigint;
  volume?: MountedVolume;
  capacity?: CapacityResult;
}

export default function CapacityStrip({ selectedBytes, volume, capacity }: CapacityStripProps) {
  const free = volume?.freeBytes;
  const total = volume?.totalBytes;
  const projected =
    capacity?.projectedFreeBytes ?? (free === undefined ? undefined : free - selectedBytes);
  const percent =
    free !== undefined && total && total > 0n
      ? Math.max(0, Math.min(100, Number(((total - projected!) * 100n) / total)))
      : 0;
  const hasCapacity = projected !== undefined && projected >= 0n && (capacity?.fits ?? true);
  const existing = capacity?.existingManagedBytes ?? 0n;
  const unmanaged = capacity?.unmanagedMusicBytes ?? 0n;
  const other =
    capacity?.otherBytes ??
    (total !== undefined && free !== undefined ? total - free - existing - unmanaged : 0n);
  return (
    <section className="capacityStrip" aria-label="Device storage projection" aria-live="polite">
      <div className="capacityHeading">
        <span>Device storage</span>
        <span className="capacityLegend">
          <i className="legendOther" /> Other <i className="legendSelected" /> Selected{" "}
          <i className="legendFree" /> Free
        </span>
      </div>
      <div className="capacityBar" aria-hidden="true">
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="capacityDetails">
        {volume && free !== undefined && total !== undefined ? (
          <span>
            {formatBytes(total - free + selectedBytes)} of {formatBytes(total)} projected ·{" "}
            {hasCapacity ? `${formatBytes(projected!)} free` : "Over capacity or reserve breach"}
          </span>
        ) : capacity ? (
          <span>
            {capacity.fits
              ? `${formatBytes(capacity.projectedFreeBytes)} projected free`
              : "Capacity check blocked"}
          </span>
        ) : (
          <span>Register a mounted device to calculate projected free space.</span>
        )}
        <span className="capacityDelta">
          Add {formatBytes(capacity?.additionsBytes ?? selectedBytes)} · Remove{" "}
          {formatBytes(capacity?.releasesBytes ?? 0n)}
        </span>
      </div>
      {capacity && (
        <div className="capacityBreakdown">
          <span>Managed {formatBytes(existing)}</span>
          <span>Unmanaged {formatBytes(unmanaged)}</span>
          <span>Other {formatBytes(other > 0n ? other : 0n)}</span>
          <span>Incoming {formatBytes(capacity.incomingBytes ?? 0n)}</span>
          <span>Reserve {formatBytes(capacity.reserveBytes ?? 0n)}</span>
          <span>Peak overhead {formatBytes(capacity.temporaryBytes ?? 0n)}</span>
          {capacity.masterProjectedFreeBytes !== undefined && (
            <span>Library after import {formatBytes(capacity.masterProjectedFreeBytes)}</span>
          )}
        </div>
      )}
    </section>
  );
}
