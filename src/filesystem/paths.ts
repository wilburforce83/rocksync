import { promises as fs } from "node:fs";
import path from "node:path";
import { assertContained, validateRelativePath } from "./path-guard";

export async function assertNoLinkComponents(
  root: string,
  candidate: string,
  allowMissingLeaf = true,
): Promise<void> {
  const rootResolved = path.resolve(root);
  const candidateResolved = path.resolve(candidate);
  assertContained(rootResolved, candidateResolved);
  const relative = path.relative(rootResolved, candidateResolved);
  if (!relative) {
    const rootStat = await fs.lstat(rootResolved);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory())
      throw new Error("The authorised root is not a real directory.");
    return;
  }
  const components = relative ? relative.split(path.sep) : [];
  let current = rootResolved;
  for (let index = 0; index < components.length; index += 1) {
    current = path.join(current, components[index]);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink())
        throw new Error("Symbolic links and reparse points are not allowed.");
      if (index < components.length - 1 && !stat.isDirectory())
        throw new Error("A path component is not a directory.");
    } catch (error) {
      if (allowMissingLeaf && (error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

export function resolveAuthorisedPath(root: string, relativePath: string): string {
  const check = validateRelativePath(relativePath);
  if (!check.ok) throw new Error(check.reason);
  const candidate = path.resolve(root, ...check.path.split("/"));
  assertContained(root, candidate);
  return candidate;
}
