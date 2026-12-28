import { randomUUID } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import type { FileHandle } from "node:fs/promises";
import { openRegularFile } from "../filesystem/open";
import { resolveAuthorisedPath, assertNoLinkComponents } from "../filesystem/paths";
import { fileVersion } from "../filesystem/version";
import type { MusicCatalogue } from "./catalogue";

const formats: Record<string, string> = {
  ".flac": "audio/flac",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".aac": "audio/aac",
  ".m4a": "audio/mp4",
};
export const scheme = "rocksync-audio";
type Ticket = { url: string; music: MusicCatalogue; name: string; mime: string };
function byteRange(range: string | null, size: number) {
  if (!range) return [0, size - 1];
  const pair = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!pair || (!pair[1] && !pair[2])) return;
  const start = pair[1] ? Number(pair[1]) : Math.max(0, size - Number(pair[2]));
  const end = pair[1] && pair[2] ? Math.min(Number(pair[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || start > end) return;
  return [start, end];
}
export class LocalMedia {
  private active?: Ticket;
  private streams = new Set<Readable>();
  constructor(private readonly current: () => MusicCatalogue | undefined) {}
  revoke() {
    this.active = undefined;
    for (const stream of this.streams) stream.destroy();
    this.streams.clear();
  }
  issue(music: MusicCatalogue, name: unknown) {
    if (typeof name !== "string" || music !== this.current() || !music.files.has(name))
      throw new Error("Track unavailable. Scan the library again.");
    const mime = formats[path.extname(name).toLowerCase()];
    if (!mime) throw new Error("This audio format cannot be previewed.");
    this.revoke();
    const url = scheme + "://track/" + randomUUID();
    this.active = { music, name, url, mime };
    return url;
  }
  async respond(request: Request): Promise<Response> {
    const ticket = this.active;
    if (
      !ticket ||
      request.url !== ticket.url ||
      ticket.music !== this.current() ||
      !["GET", "HEAD"].includes(request.method)
    )
      return new Response(null, { status: 404 });
    const { music, name, mime } = ticket;
    const root = music.scan.root;
    const file = music.files.get(name)!;
    let handle: FileHandle | undefined;
    try {
      const filename = resolveAuthorisedPath(root, name);
      await assertNoLinkComponents(root, root, false);
      await assertNoLinkComponents(root, filename, false);
      handle = await openRegularFile(filename);
      const stat = await handle.stat();
      await assertNoLinkComponents(root, filename, false);
      if (
        !stat.size ||
        BigInt(stat.size) !== file.bytes ||
        stat.mtimeMs !== file.modifiedAtMs ||
        stat.ctimeMs !== file.changedAtMs ||
        fileVersion(stat) !== file.version ||
        ticket !== this.active ||
        music !== this.current()
      )
        return new Response(null, { status: 404 });
      const range = request.headers.get("Range");
      const result = byteRange(range, stat.size);
      if (!result)
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": "bytes */" + stat.size },
        });
      const [start, end] = result;
      const headers = new Headers({
        "Content-Type": mime,
        "Accept-Ranges": "bytes",
        "Content-Length": String(end - start + 1),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      if (range) headers.set("Content-Range", "bytes " + start + "-" + end + "/" + stat.size);
      const init = { status: range ? 206 : 200, headers };
      if (request.method === "HEAD") return new Response(null, init);
      const stream = handle.createReadStream({ start, end, autoClose: true });
      handle = undefined;
      this.streams.add(stream);
      stream.once("close", () => this.streams.delete(stream));
      return new Response(
        Readable.toWeb(stream, {
          strategy: { highWaterMark: 256 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
        }) as ReadableStream<Uint8Array>,
        init,
      );
    } catch {
      return new Response(null, { status: 404 });
    } finally {
      await handle?.close();
    }
  }
}
