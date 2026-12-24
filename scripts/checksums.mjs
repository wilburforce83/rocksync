import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const target = process.argv[2];
if (!target) throw new Error("Usage: npm run checksums -- <packaged-directory>");
const root = path.resolve(target);
if (!(await stat(root)).isDirectory()) throw new Error(`Not a directory: ${root}`);

async function filesIn(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesIn(absolute)));
    else if (entry.isFile() && entry.name !== "SHA256SUMS.txt") files.push(absolute);
  }
  return files;
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

const files = (await filesIn(root)).sort();
const lines = [];
for (const file of files) lines.push(`${await sha256(file)}  ${path.relative(root, file)}`);
await writeFile(path.join(root, "SHA256SUMS.txt"), `${lines.join("\n")}\n`);
console.log(`Wrote ${lines.length} SHA-256 checksums to ${path.join(root, "SHA256SUMS.txt")}`);
