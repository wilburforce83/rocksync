import { describe, expect, it } from "vitest";
import { comparePath } from "../../src/domain/compare";
import { buildPlan } from "../../src/domain/planner";
import type { FileEvidence } from "../../src/shared/types";

function file(relativePath: string, sha256: string, bytes = 10n): FileEvidence {
  return { relativePath, kind: "file", bytes, modifiedAtMs: 1, sha256, status: "complete" };
}

describe("sync comparison contract", () => {
  it("proposes a selected vacant add", () => {
    expect(
      comparePath("a.mp3", { library: file("a.mp3", "a"), selected: true, managed: false }).status,
    ).toBe("add");
  });

  it("recognises a verified unchanged managed file", () => {
    const result = comparePath("a.mp3", {
      library: file("a.mp3", "a"),
      device: file("a.mp3", "a"),
      baseline: file("a.mp3", "a"),
      selected: true,
      managed: true,
    });
    expect(result.status).toBe("unchanged");
    expect(result.requiresApproval).toBe(false);
  });

  it("does not create outbound work when the device hash already matches", () => {
    const result = buildPlan({
      library: new Map([["a.mp3", file("a.mp3", "same")]]),
      device: new Map([["a.mp3", file("a.mp3", "same")]]),
      baseline: new Map(),
      managed: new Set(),
      rules: [{ relativePath: "", state: "include", scope: "folder" }],
    });
    expect(result.operations).toHaveLength(0);
    expect(result.comparisons[0].status).toBe("adopt");
  });

  it("distinguishes a library-only update from independent conflict", () => {
    const update = comparePath("a.mp3", {
      library: file("a.mp3", "new"),
      device: file("a.mp3", "old"),
      baseline: file("a.mp3", "old"),
      selected: true,
      managed: true,
    });
    const conflict = comparePath("a.mp3", {
      library: file("a.mp3", "new"),
      device: file("a.mp3", "device"),
      baseline: file("a.mp3", "old"),
      selected: true,
      managed: true,
    });
    expect(update.status).toBe("update");
    expect(conflict.status).toBe("conflict");
  });

  it("blocks matching files that both changed since the baseline", () => {
    const result = comparePath("a.mp3", {
      library: file("a.mp3", "new"),
      device: file("a.mp3", "new"),
      baseline: file("a.mp3", "old"),
      selected: true,
      managed: true,
    });
    expect(result.status).toBe("conflict");
  });

  it("never treats a missing master file as permission to delete the device copy", () => {
    const result = comparePath("a.mp3", {
      device: file("a.mp3", "old"),
      baseline: file("a.mp3", "old"),
      selected: false,
      managed: true,
    });
    expect(result.status).toBe("library-missing");
    expect(result.status).not.toBe("remove");
  });

  it("offers an explicit remove-or-unmanage choice for a missing managed source", () => {
    const result = buildPlan({
      library: new Map(),
      device: new Map([["album/track.mp3", file("album/track.mp3", "old")]]),
      baseline: new Map([["album/track.mp3", file("album/track.mp3", "old")]]),
      managed: new Set(["album/track.mp3"]),
      rules: [{ relativePath: "", state: "include", scope: "folder" }],
    });
    expect(result.blocked).toBe(false);
    expect(result.operations.map((operation) => operation.action)).toEqual(["remove", "unmanage"]);
    expect(result.operations[0].resolutionGroup).toBe(result.operations[1].resolutionGroup);
    expect(result.operations[0]).toMatchObject({
      sourceMissing: true,
      removeAndExclude: true,
      sourceSha256: "old",
      expectedDestinationSha256: "old",
    });
  });

  it("does not block automatic checks after an unmanaged orphan is retained", () => {
    const result = buildPlan({
      library: new Map(),
      device: new Map([["album/track.mp3", file("album/track.mp3", "device")]]),
      baseline: new Map(),
      managed: new Set(),
      unmanaged: new Set(["album/track.mp3"]),
      automatic: new Map(),
      rules: [{ relativePath: "", state: "include", scope: "folder" }],
    });
    expect(result).toMatchObject({ blocked: false, operations: [] });
  });

  it("accepts a managed path that has been removed from both roots", () => {
    const result = comparePath("album/track.mp3", {
      baseline: file("album/track.mp3", "old"),
      selected: true,
      managed: true,
    });
    expect(result).toMatchObject({
      status: "retain",
      requiresApproval: false,
    });
    expect(result.reason).toMatch(/absent from both/);
  });

  it("does not block a review when a managed path is absent from both roots", () => {
    const result = buildPlan({
      library: new Map(),
      device: new Map(),
      baseline: new Map([["album/track.mp3", file("album/track.mp3", "old")]]),
      managed: new Set(["album/track.mp3"]),
      rules: [{ relativePath: "", state: "include", scope: "folder" }],
    });
    expect(result.blocked).toBe(false);
    expect(result.operations).toHaveLength(0);
    expect(result.comparisons[0].status).toBe("retain");
  });

  it("keeps incoming imports opt-in and separate from outbound additions", () => {
    const result = buildPlan({
      library: new Map(),
      device: new Map([["device.mp3", file("device.mp3", "d")]]),
      baseline: new Map(),
      managed: new Set(),
      rules: [],
    });
    expect(result.comparisons[0].status).toBe("device-only");
    expect(result.operations).toHaveLength(0);
  });

  it("blocks case collisions and duplicate Unicode spellings within one side", () => {
    const result = buildPlan({
      library: new Map([
        ["Artist/Track.mp3", file("Artist/Track.mp3", "library")],
        ["Artist/Caf\u00e9.mp3", file("Artist/Caf\u00e9.mp3", "cafe")],
        ["Artist/Cafe\u0301.mp3", file("Artist/Cafe\u0301.mp3", "duplicate-cafe")],
      ]),
      device: new Map([["artist/track.mp3", file("artist/track.mp3", "device")]]),
      baseline: new Map(),
      managed: new Set(),
      rules: [],
    });
    expect(result.blocked).toBe(true);
    expect(result.blockReasons.some((reason) => reason.includes("case or Unicode"))).toBe(true);
  });

  it("matches NFC and NFD spellings across the library and device", () => {
    const libraryPath =
      "Sigur R\u00c3\u00b3s/Sigur Ro\u0301s - Me\u00f0 Su\u00f0 I\u0301 Eyrum Vi\u00f0 Spilum Endalaust/01 - Gobbledigook.mp3";
    const devicePath =
      "Sigur RA\u0303\u00b3s/Sigur Ro\u0301s - Me\u00f0 Su\u00f0 I\u0301 Eyrum Vi\u00f0 Spilum Endalaust/01 - Gobbledigook.mp3";
    const result = buildPlan({
      library: new Map([[libraryPath, file(libraryPath, "same")]]),
      device: new Map([[devicePath, file(devicePath, "same")]]),
      baseline: new Map([[libraryPath, file(libraryPath, "same")]]),
      managed: new Set([libraryPath]),
      rules: [{ relativePath: "", state: "include", scope: "folder" }],
    });
    expect(result.blocked).toBe(false);
    expect(result.comparisons).toHaveLength(1);
    expect(result.comparisons[0].status).toBe("unchanged");
    expect(result.operations).toHaveLength(0);
  });
});
