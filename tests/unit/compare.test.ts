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
});
