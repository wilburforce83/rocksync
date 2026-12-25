import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Mounts } from "../../src/devices/mounts";
import { confirmVolumes, listMountedVolumes } from "../../src/devices/volumes";
import { copyVerifiedFile } from "../../src/sync/copy";
import type { MountedVolume } from "../../src/shared/types";

const { macMount, execFile, list } = vi.hoisted(() => ({
  macMount: vi.fn(),
  execFile: vi.fn(() => {
    throw new Error("diskutil timed out");
  }),
  list: vi.fn(),
}));
vi.mock("node:child_process", () => ({ execFile }));
vi.mock("drivelist", () => ({ list }));
vi.mock("../../src/sync/io", async (original) => ({
  ...(await original<typeof import("../../src/sync/io")>()),
  readMacMount: macMount,
}));

const uuid = "CAFEBABE-1234-1234-1234-123456789ABC";
const name = "track.flac";
let root: string, player: string, library: string;
let volume: MountedVolume;
const data = Buffer.alloc(1024 * 1024 + 13, 42);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-mounts-"));
  player = path.join(root, "player");
  library = path.join(root, "library");
  await fs.mkdir(player);
  await fs.mkdir(library);
  await fs.writeFile(path.join(library, name), data);
  volume = {
    id: "uuid:" + uuid + ":" + player,
    volumeIdentity: "uuid:" + uuid,
    identityConfidence: "high",
    mountPath: player,
    label: "Test player",
    isRemovable: true,
    isReadOnly: false,
    isSystem: false,
    rockboxIndicator: "not-found",
  };
});

afterEach(async () => {
  vi.clearAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

// Reproduce the background poll between a successful stage flush and publication.
// The fallback command would time out on both the first attempt and the retry.
it.runIf(process.platform === "darwin")(
  "keeps a busy Mac player verified without diskutil during a staged restore",
  async () => {
    list.mockResolvedValue([
      { device: "fixture", mountpoints: [{ path: player }], isReadOnly: false },
    ]);
    macMount.mockResolvedValue({ uuid: uuid.toLowerCase(), readOnly: false });
    const mounts = new Mounts();
    mounts.observe([volume]);
    const check = await mounts.bind(volume, player, library);
    await copyVerifiedFile(library, player, name, {
      method: "staged",
      assertCurrentDevice: check,
      async onCheckpoint(copy) {
        if (copy.step !== "flushed") return;
        const fresh = await confirmVolumes([volume], await listMountedVolumes());
        mounts.observe(fresh);
      },
    });
    expect(macMount).toHaveBeenCalledWith(player);
    expect(execFile).not.toHaveBeenCalled();
    expect((await fs.readFile(path.join(player, name))).equals(data)).toBe(true);
    expect(await fs.readdir(player)).toEqual([name]);

    macMount.mockResolvedValue({ uuid, readOnly: true });
    expect((await listMountedVolumes())[0].isReadOnly).toBe(true);
    macMount.mockResolvedValueOnce(undefined);
    expect(await listMountedVolumes()).toEqual([]);
    expect(execFile).not.toHaveBeenCalled();
    macMount.mockResolvedValue({ readOnly: false });
    const weak = await confirmVolumes([volume], await listMountedVolumes());
    expect(execFile).toHaveBeenCalledTimes(2);
    mounts.observe(weak);
    await expect(check()).rejects.toThrow(/could not verify the device ID/);
  },
);

it.each([
  ["unplug", /mount changed/],
  ["swap", /different volume/],
  ["read-only", /read-only/],
  ["duplicate", /ambiguous/],
  ["unverified", /verify the device ID/],
  ["lookup failure", /could not check mounted devices/],
] as const)(
  "stops a staged copy on %s even if the original identity subsequently returns",
  async (scenario, message) => {
    const mounts = new Mounts();
    mounts.observe([volume]);
    const check = await mounts.bind(volume, player, library);
    const observations: Record<typeof scenario, MountedVolume[] | undefined> = {
      unplug: [],
      swap: [{ ...volume, id: "other", volumeIdentity: "uuid:different" }],
      "read-only": [{ ...volume, isReadOnly: true }],
      duplicate: [volume, { ...volume, id: "clone", mountPath: player + "-other" }],
      unverified: [{ ...volume, identityConfidence: "medium" }],
      "lookup failure": undefined,
    };
    await expect(
      copyVerifiedFile(library, player, name, {
        method: "staged",
        assertCurrentDevice: check,
        async onCheckpoint(copy) {
          if (copy.step !== "flushed") return;
          mounts.observe(observations[scenario]);
          mounts.observe([volume]);
        },
      }),
    ).rejects.toThrow(message);
    await expect(fs.stat(path.join(player, name))).rejects.toMatchObject({ code: "ENOENT" });
    const [stage] = await fs.readdir(player);
    expect(stage).toMatch(/^\.rocksync-tmp-/);
    expect((await fs.readFile(path.join(library, name))).equals(data)).toBe(true);
  },
);

it("waits for an in-flight recheck and accepts changes to free space", async () => {
  let pending: Promise<void> | undefined;
  const mounts = new Mounts(() => pending);
  mounts.observe([volume]);
  const check = await mounts.bind(volume, player, library);
  let resume!: () => void;
  pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const done = vi.fn();
  const result = check().then(done);
  await new Promise((resolve) => setImmediate(resolve));
  expect(done).not.toHaveBeenCalled();
  mounts.observe([{ ...volume, freeBytes: 12345n }]);
  resume();
  await result;
  expect(done).toHaveBeenCalledOnce();
  await fs.rename(library, library + "-previous");
  await fs.mkdir(library);
  await expect(check()).rejects.toThrow(/library mount changed/);
});
