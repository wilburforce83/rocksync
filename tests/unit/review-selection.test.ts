import { describe, expect, it } from "vitest";
import type { PlanOperation } from "../../src/shared/types";
import { createImmutablePlan } from "../../src/domain/plan";
import { isSafeAutomaticAddPlan } from "../../src/domain/autosync";
import {
  groupReview,
  initialReviewSelection,
  reviewLevel,
  reviewTotals,
  setReviewSelection,
} from "../../src/renderer/review-selection";

function operation(
  action: PlanOperation["action"],
  path: string,
  unavailable?: string,
): PlanOperation {
  return {
    id: action + ":" + path,
    action,
    direction:
      action === "import"
        ? "inbound"
        : action === "remove" || action === "adopt" || action === "unmanage"
          ? "device"
          : "outbound",
    relativePath: path,
    reason: "Synthetic review",
    requiresApproval: true,
    bytes: 1024n,
    unavailable,
  };
}

function preview(operations: PlanOperation[], blocked = false) {
  return createImmutablePlan({
    id: "preview",
    profileId: "player",
    libraryRoot: "library",
    deviceMusicRoot: "device",
    libraryScanGeneration: "library-1",
    deviceScanGeneration: "device-1",
    operations,
    blocked,
    blockReasons: blocked ? ["Blocked"] : [],
  });
}

describe("bulk change review", () => {
  it("selects 1,764 missing files without automatic approval and supports single file exceptions", () => {
    const plan = preview(
      Array.from({ length: 1764 }, (_, i) =>
        operation("restore", "Artist/Album " + Math.floor(i / 14) + "/" + i + ".flac"),
      ),
    );
    const initial = initialReviewSelection(plan, new Map());
    expect(initial.size).toBe(0);
    expect(isSafeAutomaticAddPlan(plan)).toBe(false);
    const all = setReviewSelection(initial, plan.operations, true);
    expect(initial.size).toBe(0);
    expect(all.size).toBe(1764);
    expect(plan.operations.every((op) => !op.approved)).toBe(true);
    const artist = reviewLevel(plan.operations, "").folders.get("Artist/")!;
    const albums = reviewLevel(artist, "Artist/");
    expect(albums.folders.size).toBe(126);
    const album = albums.folders.get("Artist/Album 1/")!;
    const partial = setReviewSelection(all, album, false);
    expect(partial.size).toBe(1750);
    expect(partial.has("restore:Artist/Album 10/140.flac")).toBe(true);
    const track = reviewLevel(album, "Artist/Album 1/").files[0];
    const withOne = setReviewSelection(partial, [track], true);
    expect(reviewTotals(album, withOne)).toEqual({
      available: 14,
      count: 1,
      bytes: 14336n,
      selectedBytes: 1024n,
    });
    expect(setReviewSelection(withOne, plan.operations, false).size).toBe(0);
  });

  it("keeps action groups independent, including previous import choices and unavailable files", () => {
    const operations = (["restore", "add", "update", "adopt", "import", "remove"] as const).flatMap(
      (action) => [
        operation(action, action + ".mp3"),
        operation(action, action + "-blocked.mp3", "Unavailable"),
      ],
    );
    const groups = groupReview(operations);
    const plan = preview(operations);
    expect([...initialReviewSelection(plan, new Map())]).toEqual([
      "add:add.mp3",
      "remove:remove.mp3",
    ]);
    const selected = initialReviewSelection(plan, new Map([["import.mp3", "checked"]]));
    expect([...selected]).toEqual(["add:add.mp3", "import:import.mp3", "remove:remove.mp3"]);
    for (const [action, group] of groups) {
      const id = action + ":" + action + ".mp3";
      const result = setReviewSelection(selected, group, true);
      expect(result).toEqual(new Set([...selected, id]));
      expect(reviewTotals(group, result).available).toBe(1);
      expect(setReviewSelection(result, group, false)).toEqual(
        new Set([...selected].filter((item) => item !== id)),
      );
    }
    expect(
      initialReviewSelection(preview(operations, true), new Map([["import.mp3", "checked"]])).size,
    ).toBe(0);
  });

  it("keeps missing-source resolution choices mutually exclusive", () => {
    const operations = [
      {
        ...operation("remove", "missing.flac"),
        sourceMissing: true,
        resolutionGroup: "missing:missing.flac",
      },
      {
        ...operation("unmanage", "missing.flac"),
        sourceMissing: true,
        resolutionGroup: "missing:missing.flac",
      },
    ];
    const remove = setReviewSelection(new Set(), [operations[0]], true, operations);
    expect([...remove]).toEqual([operations[0].id]);
    const keep = setReviewSelection(remove, [operations[1]], true, operations);
    expect([...keep]).toEqual([operations[1].id]);
  });
});
