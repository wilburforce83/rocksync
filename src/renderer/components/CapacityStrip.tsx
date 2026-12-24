import { formatBytes } from "../../domain/capacity";
import type { MountedVolume } from "../../shared/types";

interface CapacityStripProps {
  selectedBytes: bigint;
  volume?: MountedVolume;
}

export default function CapacityStrip({ selectedBytes, volume }: CapacityStripProps) {
  const free = volume?.freeBytes;
  const total = volume?.totalBytes;
  const projected = free === undefined ? undefined : free - selectedBytes;
  const percent =
    free !== undefined && total && total > 0n
      ? Math.max(0, Math.min(100, Number(((total - projected!) * 100n) / total)))
      : 0;
  const hasCapacity = projected !== undefined && projected >= 0n;
  return (
    <section className="capacityStrip" aria-label="Device storage projection">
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
            {hasCapacity ? `${formatBytes(projected!)} free` : "Over capacity"}
          </span>
        ) : (
          <span>Register a mounted device to calculate projected free space.</span>
        )}
        <span className="capacityDelta">Selected: {formatBytes(selectedBytes)}</span>
      </div>
    </section>
  );
}
