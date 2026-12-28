import type { Track } from "../shared/music";
export function moveRows<T>(rows: T[], indices: Set<number>, before: number) {
  const moved = rows.filter((_, i) => indices.has(i));
  const rest = rows.filter((_, i) => !indices.has(i));
  const position = before - [...indices].filter((i) => i < before).length;
  return [...rest.slice(0, position), ...moved, ...rest.slice(position)];
}
export function shuffled<T>(rows: T[]) {
  const result = rows.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
export const fields = [
  "title",
  "artist",
  "album",
  "duration",
  "format",
  "year",
  "genre",
  "albumArtist",
  "disc",
  "track",
  "relativePath",
] as const;
export type SortField = (typeof fields)[number];
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export function compare(field: SortField, a?: Track, b?: Track) {
  return collator.compare(String(a?.[field] ?? ""), String(b?.[field] ?? ""));
}
export function clock(seconds?: number) {
  if (!Number.isFinite(seconds)) return "—";
  const n = Math.max(0, Math.floor(seconds!));
  return (
    (n >= 3600 ? Math.floor(n / 3600) + ":" : "") +
    String(Math.floor(n / 60) % 60).padStart(2, "0") +
    ":" +
    String(n % 60).padStart(2, "0")
  );
}
