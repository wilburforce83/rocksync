import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "assets", "branding", "app-icon.svg");
const output = path.join(root, "assets", "branding", "generated");
const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];
const execFileAsync = promisify(execFile);

if (process.platform !== "darwin") {
  throw new Error(
    "Branding export requires the macOS sips/iconutil tools on this development host.",
  );
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const pngs = new Map();
for (const size of sizes) {
  const target = path.join(output, `rocksync-${size}.png`);
  await execFileAsync("sips", [
    "-s",
    "format",
    "png",
    "-z",
    String(size),
    String(size),
    source,
    "--out",
    target,
  ]);
  const png = await readFile(target);
  pngs.set(size, png);
}
await writeFile(path.join(output, "rocksync.png"), pngs.get(1024));

const icoEntries = sizes
  .filter((size) => size <= 256)
  .map((size) => ({ size, png: pngs.get(size) }));
const icoHeader = Buffer.alloc(6 + icoEntries.length * 16);
icoHeader.writeUInt16LE(0, 0);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(icoEntries.length, 4);
let offset = icoHeader.length;
const icoParts = [icoHeader];
icoEntries.forEach(({ size, png }, index) => {
  const base = 6 + index * 16;
  icoHeader.writeUInt8(size === 256 ? 0 : size, base);
  icoHeader.writeUInt8(size === 256 ? 0 : size, base + 1);
  icoHeader.writeUInt8(0, base + 2);
  icoHeader.writeUInt8(0, base + 3);
  icoHeader.writeUInt16LE(1, base + 4);
  icoHeader.writeUInt16LE(32, base + 6);
  icoHeader.writeUInt32LE(png.length, base + 8);
  icoHeader.writeUInt32LE(offset, base + 12);
  icoParts.push(png);
  offset += png.length;
});
await writeFile(path.join(output, "rocksync.ico"), Buffer.concat(icoParts));

if (process.platform === "darwin") {
  const iconset = path.join(output, "rocksync.iconset");
  await rm(iconset, { recursive: true, force: true });
  await mkdir(iconset, { recursive: true });
  for (const size of [16, 32, 128, 256, 512]) {
    await writeFile(path.join(iconset, `icon_${size}x${size}.png`), pngs.get(size));
    await writeFile(path.join(iconset, `icon_${size}x${size}@2x.png`), pngs.get(size * 2));
  }
  await execFileAsync("iconutil", [
    "-c",
    "icns",
    iconset,
    "-o",
    path.join(output, "rocksync.icns"),
  ]);
  await rm(iconset, { recursive: true, force: true });
}
console.log(
  `Generated ${sizes.length} RockSync PNG icons, ICO and ${process.platform === "darwin" ? "ICNS" : "no ICNS (non-macOS host)"} in ${output}`,
);
