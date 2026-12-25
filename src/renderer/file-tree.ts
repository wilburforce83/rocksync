import type { FolderPresence } from "./folder-presence";
import type { ScanEntry } from "../shared/types";
import type { TriState } from "../domain/selection";

export type Sort = { by: "name" | "size"; descending: boolean };
export type Filter =
  | "all"
  | "selected"
  | "unselected"
  | "shared"
  | "incoming"
  | "missing"
  | "pending"
  | "present";
export interface FileNode {
  path: string;
  name: string;
  folder: boolean;
  children: FileNode[];
  bytes: bigint;
  comparison?: "shared" | "incoming" | "mixed";
}

export function indexTree(entries: ScanEntry[], sort: Sort, library?: Set<string>) {
  const roots: FileNode[] = [];
  const nodes = new Map<string, FileNode>();
  for (const entry of entries) {
    let siblings = roots;
    let path = "";
    for (const name of entry.relativePath.split("/")) {
      path = path ? path + "/" + name : name;
      let node = nodes.get(path);
      if (!node) {
        const folder = path !== entry.relativePath || entry.kind === "directory";
        node = { path, name, folder, children: [], bytes: folder ? 0n : entry.bytes };
        if (library && !folder) node.comparison = library.has(path) ? "shared" : "incoming";
        nodes.set(path, node);
        siblings.push(node);
      }
      siblings = node.children;
    }
  }
  const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  function finish(siblings: FileNode[]) {
    for (const node of siblings) {
      if (!node.children.length) continue;
      finish(node.children);
      for (const child of node.children) {
        node.bytes += child.bytes;
        if (child.comparison) {
          node.comparison ??= child.comparison;
          if (node.comparison !== child.comparison) node.comparison = "mixed";
        }
      }
    }
    siblings.sort((a, b) => {
      if (sort.by === "name" && a.folder !== b.folder) return a.folder ? -1 : 1;
      const order =
        sort.by === "size" && a.bytes !== b.bytes
          ? a.bytes > b.bytes
            ? 1
            : -1
          : compare(a.name, b.name);
      return sort.descending ? -order : order;
    });
  }
  finish(roots);
  return roots;
}

export function matchingFiles(entries: ScanEntry[], search: string) {
  const query = search.trim().toLocaleLowerCase();
  return query
    ? entries.filter((file) =>
        file.relativePath.split("/").some((name) => name.toLocaleLowerCase().includes(query)),
      )
    : entries;
}

// Filter files before indexing. This keeps ancestors, folder sizes, sorting
// and bulk actions consistent even with partially synced nested albums.
export function presenceFiles(
  entries: ScanEntry[],
  states: Map<string, TriState>,
  filter: Filter,
  presence?: Pick<FolderPresence, "status">,
) {
  if (!presence || (filter !== "missing" && filter !== "pending" && filter !== "present"))
    return entries;
  return entries.filter((entry) => {
    if (entry.kind !== "file") return false;
    const present = presence.status(entry.relativePath) === "On device";
    return (
      present === (filter === "present") &&
      (filter !== "pending" || states.get(entry.relativePath) === "checked")
    );
  });
}

export function folderPaths(nodes: FileNode[], paths = new Set<string>()) {
  for (const node of nodes) {
    if (node.children.length) {
      paths.add(node.path);
      folderPaths(node.children, paths);
    }
  }
  return paths;
}

export type TreeRow = { node: FileNode; depth: number; parent: number; expanded?: boolean };

// Keep ancestors of search results, including when a selection filter is active.
// Searches have their own disclosure state so clearing a query restores the tree.
export function visibleRows(
  roots: FileNode[],
  states: Map<string, TriState>,
  filter: Filter,
  search: string,
  expanded: Set<string>,
  foldedResults: Set<string>,
) {
  const rows: TreeRow[] = [];
  const query = search.trim().toLocaleLowerCase();
  function visit(node: FileNode, depth: number, parent: number, ancestorMatched: boolean) {
    const state = states.get(node.path);
    if (
      (filter === "selected" && state === "unchecked") ||
      (filter === "unselected" && state === "checked") ||
      (filter === "shared" && node.comparison === "incoming") ||
      (filter === "incoming" && node.comparison === "shared")
    )
      return;
    const matches = ancestorMatched || node.name.toLocaleLowerCase().includes(query);
    const index = rows.length;
    const open = node.children.length
      ? query
        ? !foldedResults.has(node.path)
        : expanded.has(node.path)
      : undefined;
    rows.push({ node, depth, parent, expanded: open });
    if (open || !matches) {
      for (const child of node.children) visit(child, depth + 1, index, matches);
      if (!matches && rows.length === index + 1) rows.pop();
      else if (!open) rows.length = index + 1;
    }
  }
  for (const node of roots) visit(node, 0, -1, !query);
  return rows;
}
