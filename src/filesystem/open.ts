import { constants, promises as fs, type Stats } from "node:fs";

function isSameIdentity(first: Stats, second: Stats): boolean {
  return first.dev === second.dev && first.ino === second.ino;
}

export async function openRegularFile(filePath: string): Promise<fs.FileHandle> {
  const before = await fs.lstat(filePath);
  if (!before.isFile() || before.isSymbolicLink())
    throw new Error("The path is not a regular file.");
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, noFollow ? constants.O_RDONLY | noFollow : "r");
    const after = await fs.lstat(filePath);
    const opened = await handle.stat();
    if (
      after.isSymbolicLink() ||
      !after.isFile() ||
      (before.dev !== 0 && before.ino !== 0 && !isSameIdentity(after, opened))
    ) {
      throw new Error("The file changed or became a link while it was opened.");
    }
    return handle;
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw error;
  }
}
