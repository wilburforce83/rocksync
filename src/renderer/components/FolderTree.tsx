import { useEffect, useMemo, useRef } from "react";
import type { ScanEntry, SelectionRule } from "../../shared/types";
import { getTriState, isSelected, type TriState } from "../../domain/selection";

interface TreeNode {
  name: string;
  relativePath: string;
  kind: "directory" | "file";
  entry?: ScanEntry;
  children: TreeNode[];
}

interface FolderTreeProps {
  entries: ScanEntry[];
  rules: SelectionRule[];
  search: string;
  onToggle: (relativePath: string, state: "include" | "exclude", scope: "folder" | "file") => void;
}

function buildTree(entries: ScanEntry[]): TreeNode[] {
  const root: TreeNode = { name: "", relativePath: "", kind: "directory", children: [] };
  const directories = new Map<string, TreeNode>([["", root]]);
  for (const entry of entries) {
    const parts = entry.relativePath.split("/");
    let parent = root;
    parts.forEach((part, index) => {
      const relativePath = parts.slice(0, index + 1).join("/");
      let child =
        directories.get(relativePath) ??
        parent.children.find((node) => node.relativePath === relativePath);
      if (!child) {
        child = {
          name: part,
          relativePath,
          kind: index === parts.length - 1 && entry.kind === "file" ? "file" : "directory",
          children: [],
          entry: index === parts.length - 1 ? entry : undefined,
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
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
    );
    nodes.forEach((node) => sort(node.children));
  };
  sort(root.children);
  return root.children;
}

function nodeMatches(node: TreeNode, search: string): boolean {
  if (!search) return true;
  const needle = search.toLocaleLowerCase();
  return (
    node.name.toLocaleLowerCase().includes(needle) ||
    node.children.some((child) => nodeMatches(child, search))
  );
}

function TreeCheckbox({
  state,
  label,
  onChange,
}: {
  state: TriState;
  label: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "mixed";
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === "checked"}
      aria-label={label}
      onChange={onChange}
    />
  );
}

function TreeRow({
  node,
  depth,
  entries,
  rules,
  search,
  onToggle,
}: FolderTreeProps & { node: TreeNode; depth: number }) {
  const visible = nodeMatches(node, search);
  if (!visible) return null;
  const state =
    node.kind === "directory"
      ? getTriState(node.relativePath, entries, rules)
      : isSelected(node.relativePath, rules)
        ? "checked"
        : "unchecked";
  const isFiltered =
    Boolean(search) && !node.name.toLocaleLowerCase().includes(search.toLocaleLowerCase());
  return (
    <>
      <div
        className={`treeRow ${isFiltered ? "treeRow--context" : ""}`}
        role="treeitem"
        aria-level={depth + 1}
      >
        <span className="treeIndent" style={{ width: `${depth * 18}px` }} aria-hidden="true" />
        <span className="treeGlyph" aria-hidden="true">
          {node.kind === "directory" ? "▸" : "·"}
        </span>
        <TreeCheckbox
          state={state}
          label={`${state === "checked" ? "Deselect" : "Select"} ${node.relativePath}`}
          onChange={() =>
            onToggle(
              node.relativePath,
              state === "checked" ? "exclude" : "include",
              node.kind === "directory" ? "folder" : "file",
            )
          }
        />
        <span className="treeName" title={node.relativePath}>
          {node.name}
        </span>
        {node.entry?.kind === "file" && (
          <span className="treeBytes">{formatCompactBytes(node.entry.bytes)}</span>
        )}
        {node.kind === "directory" && (
          <span className="treeStatus">
            {state === "mixed" ? "Partial" : state === "checked" ? "Included" : "Excluded"}
          </span>
        )}
      </div>
      {node.children.map((child) => (
        <TreeRow
          key={child.relativePath}
          {...{ entries, rules, search, onToggle, node: child, depth: depth + 1 }}
        />
      ))}
    </>
  );
}

function formatCompactBytes(bytes: bigint): string {
  if (bytes >= 1024n * 1024n * 1024n)
    return `${Number(bytes / (1024n * 1024n * 1024n))}.${Number((bytes % (1024n * 1024n * 1024n)) / (1024n * 1024n * 100n))} GiB`;
  if (bytes >= 1024n * 1024n) return `${Number(bytes / (1024n * 1024n))} MiB`;
  if (bytes >= 1024n) return `${Number(bytes / 1024n)} KiB`;
  return `${bytes} B`;
}

export default function FolderTree({ entries, rules, search, onToggle }: FolderTreeProps) {
  const tree = useMemo(() => buildTree(entries), [entries]);
  return (
    <div className="folderTree" role="tree" aria-label="Master library folders">
      {tree.length === 0 ? (
        <div className="emptyTree">No supported music files found in this scan.</div>
      ) : (
        tree.map((node) => (
          <TreeRow
            key={node.relativePath}
            {...{ entries, rules, search, onToggle, node, depth: 0 }}
          />
        ))
      )}
    </div>
  );
}
