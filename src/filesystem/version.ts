import type { Stats } from "node:fs";

// Cache evidence is only a read optimisation. FAT clocks, zero IDs and systems
// where ctime can describe creation rather than change are unsuitable.
export function fileVersion(stat: Stats) {
  if (
    process.platform === "win32" ||
    !stat.ino ||
    !stat.dev ||
    !stat.birthtimeMs ||
    !stat.ctimeMs ||
    Number.isInteger(stat.ctimeMs)
  )
    return undefined;
  return [stat.dev, stat.ino, stat.birthtimeMs, stat.size, stat.mtimeMs, stat.ctimeMs].join("/");
}
