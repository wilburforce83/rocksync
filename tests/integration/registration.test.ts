import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEVICE_MARKER_NAME, registerDevice } from "../../src/devices/registration";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

describe("device registration", () => {
  it("allows the volume root as the authorised music directory", async () => {
    const volumeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-registration-"));
    temporaryRoots.push(volumeRoot);

    const profile = await registerDevice({
      volumeRoot,
      musicRelativePath: "",
      label: "Root fixture",
      volumeId: "volume-root",
    });

    expect(profile.authorisedMusicPath).toBe("");
    const markerStat = await fs.stat(path.join(volumeRoot, DEVICE_MARKER_NAME));
    expect(markerStat.isFile()).toBe(true);
  });
});
