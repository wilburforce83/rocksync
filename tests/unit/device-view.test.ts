import { describe, expect, it } from "vitest";
import { getVisibleVolumes, isPathOnVolume } from "../../src/renderer/device-view";
import type { MountedVolume } from "../../src/shared/types";

function volume(overrides: Partial<MountedVolume> = {}): MountedVolume {
  return {
    id: "volume",
    label: "Volume",
    mountPath: "/Volumes/Volume",
    isRemovable: true,
    isSystem: false,
    isReadOnly: false,
    rockboxIndicator: "not-found",
    ...overrides,
  };
}

describe("device volume presentation", () => {
  it("matches a library path to its removable volume across path separators", () => {
    expect(isPathOnVolume(volume({ mountPath: "E:\\\\" }), "e:/Music/library")).toBe(true);
    expect(isPathOnVolume(volume(), "/Volumes/Other/library")).toBe(false);
  });

  it("shows writable volumes by default and read-only volumes only when requested", () => {
    const writable = volume({ id: "writable" });
    const readOnly = volume({ id: "image", isReadOnly: true });
    expect(
      getVisibleVolumes([writable, readOnly], undefined, false).map((item) => item.id),
    ).toEqual(["writable"]);
    expect(getVisibleVolumes([writable, readOnly], undefined, true).map((item) => item.id)).toEqual(
      ["writable", "image"],
    );
  });

  it("hides any volume containing the selected library, including non-removable storage", () => {
    const libraryVolume = volume({ id: "library", isRemovable: false });
    const external = volume({ id: "external", mountPath: "/Volumes/External", isRemovable: false });
    const visible = getVisibleVolumes([libraryVolume, external], "/Volumes/Volume/Music", false);
    expect(visible.map((item) => item.id)).toEqual(["external"]);
  });
});
