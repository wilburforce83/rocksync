import { useMemo } from "react";
import type { ScanEntry } from "../../shared/types";

interface TreeNode {
  name: string;
  relativePath: string;
  kind: "directory" | "file";
  bytes: bigint;
  children: TreeNode[];
}

function buildTree(entries: ScanEntry[]): TreeNode[] {
  const root: TreeNode = { name: "", relativePath: "", kind: "directory", bytes: 0n, children: [] };
  const directories = new Map<string, TreeNode>([["", root]]);
  for (const entry of entries) {
    const parts = entry.relativePath.split("/");
    let parent = root;
    parts.forEach((part, index) => {
      const relativePath = parts.slice(0, index + 1).join("/");
      let child =
        directories.get(relativePath) ??
        parent.children.find((item) => item.relativePath === relativePath);
      if (!child) {
        child = {
          name: part,
          relativePath,
          kind: index === parts.length - 1 && entry.kind === "file" ? "file" : "directory",
          bytes: index === parts.length - 1 ? entry.bytes : 0n,
          children: [],
        };
        parent.children.push(child);
        if (child.kind === "directory") directories.set(relativePath, child);
      }
      parent = child;
    });
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort(
      (a, b) =>
        Number(b.kind === "directory") - Number(a.kind === "directory") ||
        a.name.localeCompare(b.name),
    );
    nodes.forEach((node) => sort(node.children));
  };
  sort(root.children);
  return root.children;
}

function matches(node: TreeNode, search: string): boolean {
  if (!search) return true;
  const needle = search.toLocaleLowerCase();
  return (
    node.name.toLocaleLowerCase().includes(needle) ||
    node.children.some((child) => matches(child, search))
  );
}

function compactBytes(bytes: bigint): string {
  if (bytes >= 1024n * 1024n * 1024n) return `${bytes / (1024n * 1024n * 1024n)} GiB`;
  if (bytes >= 1024n * 1024n) return `${bytes / (1024n * 1024n)} MiB`;
  if (bytes >= 1024n) return `${bytes / 1024n} KiB`;
  return `${bytes} B`;
}

function DeviceTreeRow({ node, depth, search }: { node: TreeNode; depth: number; search: string }) {
  if (!matches(node, search)) return null;
  return (
    <>
      <div className="treeRow deviceTreeRow" role="treeitem" aria-level={depth + 1} tabIndex={0}>
        <span className="treeIndent" style={{ width: `${depth * 18}px` }} aria-hidden="true" />
        <span className="treeGlyph" aria-hidden="true">
          {node.kind === "directory" ? "▸" : "·"}
        </span>
        <span className="treeName" title={node.relativePath}>
          {node.name}
        </span>
        <span className="treeStatus">{node.kind === "directory" ? "Folder" : "Present"}</span>
        <span className="treeBytes">{compactBytes(node.bytes)}</span>
      </div>
      {node.children.map((child) => (
        <DeviceTreeRow key={child.relativePath} node={child} depth={depth + 1} search={search} />
      ))}
    </>
  );
}

export default function DeviceTree({ entries, search }: { entries: ScanEntry[]; search: string }) {
  const tree = useMemo(() => buildTree(entries), [entries]);
  if (tree.length === 0)
    return <div className="emptyTree">No supported music files found on this device.</div>;
  return (
    <div className="folderTree deviceTree" role="tree" aria-label="Actual device files">
      {tree.map((node) => (
        <DeviceTreeRow key={node.relativePath} node={node} depth={0} search={search} />
      ))}
    </div>
  );
}
