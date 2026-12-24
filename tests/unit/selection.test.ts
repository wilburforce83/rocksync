import { describe, expect, it } from "vitest";
import {
  getTriState,
  isSelected,
  selectedBytes,
  toggleRule,
  selectSubtree,
  selectionStates,
} from "../../src/domain/selection";
import type { ScanEntry, SelectionRule } from "../../src/shared/types";

const entries: ScanEntry[] = [
  {
    relativePath: "Artist/Album/track.flac",
    kind: "file",
    bytes: 10n,
    modifiedAtMs: 1,
    status: "complete",
  },
  {
    relativePath: "Artist/Album/second.flac",
    kind: "file",
    bytes: 20n,
    modifiedAtMs: 1,
    status: "complete",
  },
  {
    relativePath: "Artist/Other/track.mp3",
    kind: "file",
    bytes: 30n,
    modifiedAtMs: 1,
    status: "complete",
  },
];

describe("hierarchical selection rules", () => {
  it("allows a root folder rule to select every library file", () => {
    const rootRule: SelectionRule[] = [{ relativePath: "", state: "include", scope: "folder" }];
    expect(isSelected("Artist/Album/track.flac", rootRule)).toBe(true);
    expect(getTriState("Artist", entries, rootRule)).toBe("checked");
    expect(selectedBytes(entries, rootRule)).toBe(60n);
  });

  it("inherits a folder include and honours a more-specific file exclusion", () => {
    const rules: SelectionRule[] = [
      { relativePath: "Artist", state: "include", scope: "folder" },
      { relativePath: "Artist/Album/second.flac", state: "exclude", scope: "file" },
    ];
    expect(isSelected("Artist/Album/track.flac", rules)).toBe(true);
    expect(isSelected("Artist/Album/second.flac", rules)).toBe(false);
    expect(getTriState("Artist", entries, rules)).toBe("mixed");
    expect(selectedBytes(entries, rules)).toBe(40n);
  });

  it("replaces only the exact rule and retains child exclusions", () => {
    const rules = toggleRule(
      "Artist",
      [{ relativePath: "Artist/Album", state: "exclude", scope: "folder" }],
      "include",
    );
    expect(rules).toEqual([
      { relativePath: "Artist", state: "include", scope: "folder" },
      { relativePath: "Artist/Album", state: "exclude", scope: "folder" },
    ]);
  });
});
it("selects a whole artist, an album exception, individual tracks and future nested discs", () => {
  let rules = selectSubtree("Artist", [], "include", "folder");
  rules = selectSubtree("Artist/Album", rules, "exclude", "folder");
  rules = selectSubtree("Artist/Album/second.flac", rules, "include", "file");
  expect(selectionStates(entries, rules).get("Artist/Album")).toBe("mixed");
  expect(selectedBytes(entries, rules)).toBe(50n);
  expect(isSelected("Artist/Album/Disc 2/new.flac", rules)).toBe(false);
  rules = selectSubtree("Artist", rules, "include", "folder");
  expect(selectionStates(entries, rules).get("Artist")).toBe("checked");
  expect(isSelected("Artist/Album/Disc 2/new.flac", rules)).toBe(true);
  expect(isSelected("Artists/Other/track.flac", rules)).toBe(false);
});
