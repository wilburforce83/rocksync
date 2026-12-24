import { describe, expect, it } from "vitest";
import {
  deduplicateMountedVolumes,
  preserveConfidentVolumeIdentities,
} from "../../src/devices/volumes";
import type { MountedVolume } from "../../src/shared/types";

function volume(overrides: Partial<MountedVolume> = {}): MountedVolume {
  return {
    id: "volume",
    label: "Volume",
    mountPath: "/Volumes/Volume",
    isRemovable: true,
    isSystem: false,
    isReadOnly: true,
    identityConfidence: "medium",
    rockboxIndicator: "not-found",
    ...overrides,
  };
}

describe("mounted volume discovery", () => {
  it("returns one record per mount path and prefers the writable identity", () => {
    const duplicateReadOnly = volume({ id: "read-only", mountPath: "/Volumes/Media/" });
    const writable = volume({
      id: "writable",
      mountPath: "/Volumes/Media",
      isReadOnly: false,
      identityConfidence: "high",
    });
    const other = volume({ id: "other", mountPath: "/Volumes/Other" });
    expect(deduplicateMountedVolumes([duplicateReadOnly, writable, other])).toEqual([
      writable,
      other,
    ]);
  });

  it("retains a known high-confidence identity during a transient downgrade", () => {
    const known = volume({
      id: "uuid:known:/Volumes/SANSA",
      volumeIdentity: "uuid:known",
      identitySource: "os-volume-uuid",
      identityConfidence: "high",
      isReadOnly: false,
    });
    const downgraded = volume({
      id: "reported:/dev/disk7:/Volumes/SANSA",
      volumeIdentity: "reported:/dev/disk7",
      identitySource: "reported-device-id",
      identityConfidence: "medium",
      isReadOnly: false,
    });
    expect(preserveConfidentVolumeIdentities([known], [downgraded])).toEqual([
      expect.objectContaining({
        id: known.id,
        volumeIdentity: known.volumeIdentity,
        identityConfidence: "high",
      }),
    ]);
  });

  it("accepts a newly discovered high-confidence identity at the same path", () => {
    const known = volume({
      id: "uuid:old:/Volumes/SANSA",
      volumeIdentity: "uuid:old",
      identityConfidence: "high",
    });
    const remounted = volume({
      id: "uuid:new:/Volumes/SANSA",
      volumeIdentity: "uuid:new",
      identityConfidence: "high",
    });
    expect(preserveConfidentVolumeIdentities([known], [remounted])[0].volumeIdentity).toBe(
      "uuid:new",
    );
  });
});
