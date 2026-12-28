import type { Track } from "../shared/music";

const fields = [
  "title",
  "artist",
  "albumartist",
  "album",
  "genre",
  "year",
  "format",
  "path",
] as const;
const fold = (s: string) =>
  s
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
function terms(query: string) {
  return Array.from(
    query.matchAll(
      /(?:(title|artist|albumartist|album|genre|year|format|path):)?(?:"([^"]+)"|(\S+))/gi,
    ),
    (match) => ({
      field: fields.findIndex((field) => field === match[1]?.toLowerCase()),
      value: fold(match[2] ?? match[3]),
    }),
  ).filter((term) => term.value);
}

// Postings contain offsets into one live inventory, never filesystem capabilities.
// Pick the smallest posting then check the complete terms, including short words.
export class TrackIndex {
  readonly rows: Track[] = [];
  private readonly values: string[][] = [];
  private readonly grams = new Map<string, number[]>();
  add(row: Track) {
    const id = this.rows.length;
    const values = [
      row.title,
      row.artist,
      row.albumArtist,
      row.album,
      row.genre,
      String(row.year ?? ""),
      row.format,
      row.relativePath,
    ].map(fold);
    this.values.push(values);
    this.rows.push(row);
    for (const value of values)
      for (let i = 0; i <= value.length - 3; i++) {
        const key = value.slice(i, i + 3);
        const ids = this.grams.get(key);
        if (!ids) this.grams.set(key, [id]);
        else if (ids.at(-1) !== id) ids.push(id);
      }
  }
  search(query: string) {
    const parts = terms(query);
    let candidates: number[] | undefined;
    for (const { value } of parts)
      for (let i = 0; i <= value.length - 3; i++) {
        const ids = this.grams.get(value.slice(i, i + 3));
        if (!ids) return [];
        if (!candidates || ids.length < candidates.length) candidates = ids;
      }
    const matches: { id: number; score: number }[] = [];
    outer: for (const id of candidates ?? this.rows.keys()) {
      const values = this.values[id];
      let score = 0;
      for (const { field, value } of parts) {
        let best = 0;
        for (let i = 0; i < values.length; i++) {
          if (field !== -1 && field !== i) continue;
          const at = values[i].indexOf(value);
          if (at < 0) continue;
          best = Math.max(
            best,
            (i === 0 ? 5 : i === 7 ? 1 : 3) + (values[i] === value ? 8 : at === 0 ? 4 : 0),
          );
        }
        if (!best) continue outer;
        score += best;
      }
      matches.push({ id, score });
    }
    return matches.sort((a, b) => b.score - a.score).map((m) => m.id);
  }
}
