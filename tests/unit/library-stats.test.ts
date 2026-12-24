import { describe, expect, it } from "vitest";
import { getCollectionStats } from "../../src/domain/library-stats";

describe("library collection statistics", () => {
  it("counts audio files as songs and containing folders as albums", () => {
    const stats = getCollectionStats([
      {
        relativePath: "Artist/Album/01 - Song.flac",
        kind: "file",
        bytes: 10n,
        modifiedAtMs: 0,
        status: "complete",
      },
      {
        relativePath: "Artist/Album/cover.jpg",
        kind: "file",
        bytes: 2n,
        modifiedAtMs: 0,
        status: "complete",
      },
      {
        relativePath: "Artist/Album/02 - Song.mp3",
        kind: "file",
        bytes: 8n,
        modifiedAtMs: 0,
        status: "complete",
      },
      {
        relativePath: "Other/Record/01 - Song.m4a",
        kind: "file",
        bytes: 6n,
        modifiedAtMs: 0,
        status: "complete",
      },
    ]);

    expect(stats).toEqual({ songs: 3, albums: 2 });
  });

  it("counts root-level songs as one album folder", () => {
    expect(
      getCollectionStats([
        {
          relativePath: "song.ogg",
          kind: "file",
          bytes: 1n,
          modifiedAtMs: 0,
          status: "complete",
        },
      ]),
    ).toEqual({ songs: 1, albums: 1 });
  });
});
