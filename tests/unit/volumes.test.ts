import { describe, expect, it } from "vitest";
import { deduplicateMountedVolumes } from "../../src/devices/volumes";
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
});
