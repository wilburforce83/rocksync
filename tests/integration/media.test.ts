import { it, expect } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanDirectory } from "../../src/filesystem/scan";
import { MusicCatalogue } from "../../src/music/catalogue";
import { LocalMedia } from "../../src/music/media";
it("serves bounded ranges for the current track only and rejects forged, changed and unavailable sources", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-media-"));
  const file = path.join(root, "a.wav");
  try {
    await fs.writeFile(file, "synthetic-data");
    await fs.writeFile(path.join(root, "b.ape"), "unsupported");
    await fs.writeFile(path.join(root, "cover.jpg"), "sidecar");
    const music = new MusicCatalogue(await scanDirectory(root, { rootKind: "library" }));
    let current: MusicCatalogue | undefined = music;
    const media = new LocalMedia(() => current);
    for (const bad of ["../a.wav", file, "cover.jpg", "b.ape", "unknown.wav"])
      expect(() => media.issue(music, bad)).toThrow();
    const url = media.issue(music, "a.wav");
    const request = (range: string) =>
      media.respond(new Request(url, { headers: { Range: range } }));
    const response = await request("bytes=2-5");
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe("bytes 2-5/14");
    expect(await response.text()).toBe("nthe");
    expect(await (await request("bytes=-4")).text()).toBe("data");
    expect((await request("bytes=30-")).status).toBe(416);
    expect((await media.respond(new Request(url + "?extra"))).status).toBe(404);
    current = undefined;
    expect((await request("bytes=0-")).status).toBe(404);
    current = music;
    await fs.writeFile(file, "changed");
    expect((await request("bytes=0-")).status).toBe(404);
    await fs.unlink(file);
    if (process.platform !== "win32") await fs.symlink("b.ape", file);
    expect((await request("bytes=0-")).status).toBe(404);
    media.revoke();
    expect((await request("bytes=0-")).status).toBe(404);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
