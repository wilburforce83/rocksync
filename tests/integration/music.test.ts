import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, expect, vi } from "vitest";
import { AppDatabase } from "../../src/db/database";
import { MusicCatalogue } from "../../src/music/catalogue";
import { scanDirectory } from "../../src/filesystem/scan";
import { readCredits } from "../../src/organise/tags";
import { possibleTagMatches } from "../../src/main/tag-matches";
import type { PlanOperation } from "../../src/shared/types";
import { tagged } from "../album-fixture.cjs";

async function fixture(test: (root: string, db: AppDatabase) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "music-index-"));
  const db = new AppDatabase(path.join(dir, "test.sqlite"));
  const root = path.join(dir, "music");
  try {
    await fs.mkdir(root);
    await test(root, db);
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
const scan = async (root: string) =>
  new MusicCatalogue(await scanDirectory(root, { rootKind: "library" }));
it("only suggests unambiguous tag matches without changing transfer choices", () =>
  fixture(async (root, db) => {
    const data = tagged("Artist", "", "Album", false, ["TITLE=One", "TRACKNUMBER=1"]);
    await fs.writeFile(path.join(root, "new.flac"), data);
    const catalogue = await scan(root);
    await catalogue.run(db.music);
    const player = path.join(root, "player");
    await fs.mkdir(player);
    await fs.writeFile(path.join(player, "old.flac"), data);
    const common = {
      reason: "fixture",
      requiresApproval: true,
      approved: false,
      bytes: BigInt(data.length),
    };
    const operations: PlanOperation[] = [
      { ...common, id: "1", action: "add", direction: "outbound", relativePath: "new.flac" },
      { ...common, id: "2", action: "import", direction: "inbound", relativePath: "old.flac" },
    ];
    const rows = catalogue.index.rows;
    const suggest = () =>
      possibleTagMatches(player, operations, rows, new AbortController().signal);
    expect(await suggest()).toEqual([{ library: "new.flac", device: "old.flac" }]);
    expect(operations.every((op) => !op.approved)).toBe(true);
    operations.push({ ...operations[0], id: "3", relativePath: "other.flac" });
    rows.push({ ...rows[0], relativePath: "other.flac" });
    expect(await suggest()).toEqual([]);
  }));
it("ranks partial, accented and field queries and incrementally reads only changed tracks", () =>
  fixture(async (root, db) => {
    const track = path.join(root, "one.flac");
    await fs.writeFile(
      track,
      tagged("DĴ Shadow", "Collective", "Black Sands", false, [
        "TITLE=Midnight",
        "GENRE=Trip-Hop",
        "DATE=1996",
      ]),
    );
    await fs.writeFile(path.join(root, "Midnight.flac"), tagged("Björk"));
    await fs.writeFile(path.join(root, "Broken.mp3"), "invalid");
    const first = await scan(root);
    await first.run(db.music);
    const query = (value: string) =>
      first.index.search(value).map((id) => first.index.rows[id].relativePath);
    for (const q of [
      "DJ shad",
      'artist:"DJ Shadow" album:"Black Sands"',
      'genre:"trip hop" year:1996',
      "collective format:flac",
      "midNIGHT black",
      "Shadow Sands",
    ])
      expect(query(q)).toEqual(["one.flac"]);
    expect(query("bjork")).toEqual(["Midnight.flac"]);
    expect(query("midnight")).toHaveLength(2);
    expect(query("broken")).toEqual(["Broken.mp3"]);
    const reader = vi.fn(readCredits);
    await (await scan(root)).run(db.music, reader);
    expect(reader).toHaveBeenCalledTimes(1);
    await fs.writeFile(track, tagged("Updated"));
    const updated = await scan(root);
    await updated.run(db.music, reader);
    expect(updated.index.search("Updated")).toHaveLength(1);
    expect(reader).toHaveBeenCalledTimes(3);
    const cancelled = await scan(root);
    cancelled.stop.abort();
    await cancelled.run(db.music, reader);
    expect(cancelled.page(0)).toMatchObject({ indexed: 0, state: "stopped" });
    await fs.rename(root, root + "-offline");
    await expect(scan(root)).rejects.toThrow();
  }));
it.skipIf(process.env.ROCKSYNC_SEARCH_BENCH !== "1")(
  "measures cold and warm tagged libraries",
  () =>
    fixture(async (root) => {
      let done = 0;
      for (const size of [10000, 50000, 100000]) {
        for (; done < size; done += 100) {
          const dir = path.join(root, "Artist " + (done % 3100), "Album " + done);
          await fs.mkdir(dir, { recursive: true });
          await Promise.all(
            Array.from({ length: 100 }, (_, i) =>
              fs.writeFile(
                path.join(dir, "Song " + i + ".flac"),
                tagged("Artist " + (done % 3100), "Ensemble", "Album " + done, false, [
                  "TITLE=Night " + i,
                  "GENRE=Trip-Hop",
                  "DATE=1996",
                ]),
              ),
            ),
          );
        }
        const db = new AppDatabase(root + "-" + size + ".sqlite");
        const library = await scan(root);
        const time = performance.now();
        await library.run(db.music);
        const cold = performance.now() - time;
        expect(library.page(0).indexed).toBe(size);
        await fs.writeFile(
          path.join(root, "Artist 0", "Album 0", "Song 0.flac"),
          tagged("New artist " + size),
        );
        const updated = await scan(root);
        const start = performance.now();
        await updated.run(db.music);
        const incremental = performance.now() - start;
        expect(updated.index.search("New artist " + size)).toHaveLength(1);
        const times = [];
        for (let i = 0; i < 40; i++) {
          const q = [
            "night 95",
            "artist:1200",
            "album 900",
            "Trip Hop",
            "missing",
            "artist 20 night",
            "year:1996",
            "ong 99",
          ][i % 8];
          const now = performance.now();
          updated.index.search(q);
          times.push(performance.now() - now);
        }
        times.sort((a, b) => a - b);
        console.log({ size, cold, incremental, median: times[19], p95: times[37] });
        db.close();
      }
    }),
  600000,
);
