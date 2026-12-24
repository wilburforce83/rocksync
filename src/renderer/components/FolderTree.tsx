import type { FolderPresence } from "../folder-presence";
import { useSyncExternalStore, useEffect, useMemo, useRef, useState } from "react";
import type { ScanEntry, SelectionRule } from "../../shared/types";
import { isSelected, type TriState } from "../../domain/selection";

interface TreeNode {
  name: string;
  relativePath: string;
  kind: "directory" | "file";
  entry?: ScanEntry;
  children: TreeNode[];
}

interface FolderTreeProps {
  presence?: FolderPresence;
  entries: ScanEntry[];
  rules: SelectionRule[];
  search: string;
  onToggle: (relativePath: string, state: "include" | "exclude", scope: "folder" | "file") => void;
  sort: "name" | "size";
  statusFilter: "all" | "selected" | "unselected";
}

function buildTree(entries: ScanEntry[], sort: "name" | "size"): TreeNode[] {
  const root: TreeNode = { name: "", relativePath: "", kind: "directory", children: [] };
  const directories = new Map<string, TreeNode>([["", root]]);
  for (const entry of entries) {
    const parts = entry.relativePath.split("/");
    let parent = root;
    parts.forEach((part, index) => {
      const relativePath = parts.slice(0, index + 1).join("/");
      let child = directories.get(relativePath);
      if (!child) {
        child = {
          name: part,
          relativePath,
          kind: index === parts.length - 1 && entry.kind === "file" ? "file" : "directory",
          children: [],
          entry: index === parts.length - 1 ? entry : undefined,
        };
        parent.children.push(child);
        directories.set(relativePath, child);
      }
      parent = child;
    });
  }
  const calculateDirectoryBytes = (node: TreeNode): bigint => {
    if (node.kind === "file") return node.entry?.bytes ?? 0n;
    node.entry = undefined;
    node.children.forEach((child) => calculateDirectoryBytes(child));
    const total = node.children.reduce((sum, child) => sum + calculateNodeBytes(child), 0n);
    node.entry = {
      relativePath: node.relativePath,
      kind: "directory",
      bytes: total,
      modifiedAtMs: 0,
      status: "complete",
    };
    return total;
  };
  const calculateNodeBytes = (node: TreeNode): bigint =>
    node.kind === "file" ? (node.entry?.bytes ?? 0n) : (node.entry?.bytes ?? 0n);
  root.children.forEach((node) => calculateDirectoryBytes(node));
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort(
      (a, b) =>
        (sort === "name"
          ? Number(b.kind === "directory") - Number(a.kind === "directory")
          : Number(b.entry?.bytes ?? 0n) > Number(a.entry?.bytes ?? 0n)
            ? 1
            : Number(b.entry?.bytes ?? 0n) < Number(a.entry?.bytes ?? 0n)
              ? -1
              : Number(b.kind === "directory") - Number(a.kind === "directory")) ||
        collator.compare(a.name, b.name),
    );
    nodes.forEach((node) => sortNodes(node.children));
  };
  sortNodes(root.children);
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

function nodeHasFilter(
  node: TreeNode,
  rules: SelectionRule[],
  filter: FolderTreeProps["statusFilter"],
): boolean {
  if (filter === "all") return true;
  if (node.kind === "file") {
    const selected = isSelected(node.relativePath, rules);
    return filter === "selected" ? selected : !selected;
  }
  return node.children.some((child) => nodeHasFilter(child, rules, filter));
}

function directoryPaths(nodes: TreeNode[]): string[] {
  return nodes.flatMap((node) =>
    node.kind === "directory"
      ? [node.relativePath, ...directoryPaths(node.children)]
      : directoryPaths(node.children),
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

function FolderBadge({
  path,
  presence,
  state,
}: {
  path: string;
  presence?: FolderPresence;
  state: TriState;
}) {
  const status = useSyncExternalStore(
    (listener) => presence?.subscribe(path, listener) ?? (() => {}),
    () => presence?.status(path),
  );
  return (
    <span className="treeStatus" data-presence={status}>
      {status ?? (state === "mixed" ? "Partial" : state === "checked" ? "Included" : "Excluded")}
    </span>
  );
}

function TreeRow({
  states,
  presence,
  node,
  depth,
  entries,
  rules,
  search,
  onToggle,
  collapsed,
  onToggleCollapsed,
  sort,
  statusFilter,
}: FolderTreeProps & {
  states: Map<string, TriState>;
  node: TreeNode;
  depth: number;
  collapsed: Set<string>;
  onToggleCollapsed: (relativePath: string) => void;
}) {
  const visible = nodeMatches(node, search) && nodeHasFilter(node, rules, statusFilter);
  if (!visible) return null;
  const state = states.get(node.relativePath)!;
  const isFiltered =
    Boolean(search) && !node.name.toLocaleLowerCase().includes(search.toLocaleLowerCase());
  const isCollapsed = node.kind === "directory" && collapsed.has(node.relativePath);
  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      onToggle(
        node.relativePath,
        state === "checked" ? "exclude" : "include",
        node.kind === "directory" ? "folder" : "file",
      );
    } else if (node.kind === "directory" && event.key === "ArrowRight" && isCollapsed) {
      event.preventDefault();
      onToggleCollapsed(node.relativePath);
    } else if (node.kind === "directory" && event.key === "ArrowLeft" && !isCollapsed) {
      event.preventDefault();
      onToggleCollapsed(node.relativePath);
    }
  }
  return (
    <>
      <div
        className={`treeRow ${isFiltered ? "treeRow--context" : ""}`}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={node.kind === "directory" ? !isCollapsed : undefined}
        tabIndex={0}
        onKeyDown={handleKeyDown}
      >
        <span className="treeIndent" style={{ width: `${depth * 18}px` }} aria-hidden="true" />
        {node.kind === "directory" ? (
          <button
            type="button"
            className="treeCollapseButton"
            aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${node.relativePath}`}
            aria-expanded={!isCollapsed}
            onClick={() => onToggleCollapsed(node.relativePath)}
          >
            {isCollapsed ? "▸" : "▾"}
          </button>
        ) : (
          <span className="treeGlyph" aria-hidden="true">
            ·
          </span>
        )}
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
          <FolderBadge path={node.relativePath} presence={presence} state={state} />
        )}
      </div>
      {!isCollapsed &&
        node.children.map((child) => (
          <TreeRow
            key={child.relativePath}
            {...{
              entries,
              states,
              presence,
              rules,
              search,
              onToggle,
              node: child,
              depth: depth + 1,
              collapsed,
              onToggleCollapsed,
              sort,
              statusFilter,
            }}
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

export default function FolderTree({
  presence,
  entries,
  rules,
  search,
  onToggle,
  sort,
  statusFilter,
}: FolderTreeProps) {
  const tree = useMemo(() => buildTree(entries, sort), [entries, sort]);
  const states = useMemo(() => {
    const result = new Map<string, TriState>();
    function count(node: TreeNode): [number, number] {
      let total = Number(node.kind === "file");
      let selected = total && isSelected(node.relativePath, rules) ? 1 : 0;
      for (const child of node.children) {
        const [files, checked] = count(child);
        total += files;
        selected += checked;
      }
      result.set(
        node.relativePath,
        selected && selected < total
          ? "mixed"
          : selected || (!total && isSelected(node.relativePath, rules))
            ? "checked"
            : "unchecked",
      );
      return [total, selected];
    }
    tree.forEach(count);
    return result;
  }, [tree, rules]);
  const allDirectoryPaths = useMemo(() => directoryPaths(tree), [tree]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(allDirectoryPaths));
  useEffect(() => {
    setCollapsed(new Set(allDirectoryPaths));
  }, [allDirectoryPaths]);
  const onToggleCollapsed = (relativePath: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(relativePath)) next.delete(relativePath);
      else next.add(relativePath);
      return next;
    });
  };
  return (
    <div className="folderTree" role="tree" aria-label="Master library folders">
      {tree.length === 0 ? (
        <div className="emptyTree">No supported music files found in this scan.</div>
      ) : (
        tree.map((node) => (
          <TreeRow
            key={node.relativePath}
            {...{
              entries,
              states,
              presence,
              rules,
              search,
              onToggle,
              node,
              depth: 0,
              collapsed,
              onToggleCollapsed,
              sort,
              statusFilter,
            }}
          />
        ))
      )}
    </div>
  );
}
