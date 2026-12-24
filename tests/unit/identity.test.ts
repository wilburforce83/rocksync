import { describe, expect, it } from "vitest";
import { identifyMountedVolume } from "../../src/devices/identity";

describe("native volume identity safety", () => {
  it("uses a reported device identifier as a medium-confidence fallback, never a mount path", async () => {
    const identity = await identifyMountedVolume(
      "/definitely-not-mounted-rocksync",
      "disk-fixture",
    );
    expect(identity.value).toBe("reported:disk-fixture");
    expect(identity.source).toBe("reported-device-id");
    expect(identity.confidence).toBe("medium");
  });

  it("returns unavailable when neither an OS identifier nor a reported identifier exists", async () => {
    const identity = await identifyMountedVolume("/definitely-not-mounted-rocksync");
    expect(identity.value).toBeUndefined();
    expect(identity.confidence).toBe("low");
  });
});
