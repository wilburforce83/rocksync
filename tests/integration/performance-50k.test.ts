import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanDirectory } from "../../src/filesystem/scan";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("synthetic scale benchmark", () => {
  it.skipIf(process.env.ROCKSYNC_RUN_50K !== "1")(
    "scans 50,000 supported files without losing entries",
    async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-50k-"));
      roots.push(root);
      const content = Buffer.from("synthetic-track");
      const batch: Promise<void>[] = [];
      for (let index = 0; index < 50_000; index += 1) {
        const directory = path.join(root, `Artist-${String(index % 100).padStart(3, "0")}`);
        batch.push(
          fs
            .mkdir(directory, { recursive: true })
            .then(() => fs.writeFile(path.join(directory, `Track-${index}.mp3`), content)),
        );
        if (batch.length === 100) await Promise.all(batch.splice(0));
      }
      await Promise.all(batch);

      const started = performance.now();
      const result = await scanDirectory(root, { rootKind: "library" });
      const elapsed = performance.now() - started;
      console.log(`50k scan: ${elapsed.toFixed(1)} ms`);
      expect(result.complete).toBe(true);
      expect(result.fileCount).toBe(50_000);
      expect(result.totalBytes).toBe(BigInt(content.length * 50_000));
    },
    120_000,
  );
});
