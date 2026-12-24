import { useEffect, useMemo, useState } from "react";
import type { ScanEntry, SelectionRule } from "../../shared/types";
import { TreeCheckbox } from "./FolderTree";
import { selectionLookup, type TriState } from "../../domain/selection";

type DeviceSyncState = "in-library" | "not-selected" | "not-in-library" | "mixed" | "unknown";

interface TreeNode {
  name: string;
  relativePath: string;
  kind: "directory" | "file";
  bytes: bigint;
  children: TreeNode[];
  syncState: DeviceSyncState;
}

function getFileState(
  relativePath: string,
  libraryFiles: Set<string>,
  selected: (path: string) => boolean,
  hasLibraryScan: boolean,
): DeviceSyncState {
  if (!hasLibraryScan) return "unknown";
  if (!libraryFiles.has(relativePath)) return "not-in-library";
  return selected(relativePath) ? "in-library" : "not-selected";
}

function buildTree(
  entries: ScanEntry[],
  sort: "name" | "size",
  libraryEntries: ScanEntry[] | undefined,
  rules: SelectionRule[],
): TreeNode[] {
  const root: TreeNode = {
    name: "",
    relativePath: "",
    kind: "directory",
    bytes: 0n,
    children: [],
    syncState: "unknown",
  };
  const directories = new Map<string, TreeNode>([["", root]]);
  const libraryFiles = new Set(
    (libraryEntries ?? [])
      .filter((entry) => entry.kind === "file")
      .map((entry) => entry.relativePath),
  );
  const selected = selectionLookup(rules);
  const hasLibraryScan = libraryEntries !== undefined;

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
          bytes: index === parts.length - 1 ? entry.bytes : 0n,
          children: [],
          syncState:
            index === parts.length - 1 && entry.kind === "file"
              ? getFileState(relativePath, libraryFiles, selected, hasLibraryScan)
              : "unknown",
        };
        parent.children.push(child);
        directories.set(relativePath, child);
      }
      parent = child;
    });
  }

  function deriveDirectoryState(node: TreeNode): DeviceSyncState {
    if (node.kind === "file") return node.syncState;
    const states = node.children.map(deriveDirectoryState);
    const uniqueStates = new Set(states);
    node.bytes = node.children.reduce((total, child) => total + child.bytes, 0n);
    node.syncState =
      !hasLibraryScan || states.length === 0
        ? "unknown"
        : uniqueStates.size === 1
          ? states[0]
          : "mixed";
    return node.syncState;
  }

  root.children.forEach(deriveDirectoryState);
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort(
      (a, b) =>
        (sort === "name"
          ? Number(b.kind === "directory") - Number(a.kind === "directory")
          : b.bytes > a.bytes
            ? 1
            : b.bytes < a.bytes
              ? -1
              : Number(b.kind === "directory") - Number(a.kind === "directory")) ||
        collator.compare(a.name, b.name),
    );
    nodes.forEach((node) => sortNodes(node.children));
  };
  sortNodes(root.children);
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

function directoryPaths(nodes: TreeNode[]): string[] {
  return nodes.flatMap((node) =>
    node.kind === "directory"
      ? [node.relativePath, ...directoryPaths(node.children)]
      : directoryPaths(node.children),
  );
}

function compactBytes(bytes: bigint): string {
  if (bytes >= 1024n * 1024n * 1024n) return `${bytes / (1024n * 1024n * 1024n)} GiB`;
  if (bytes >= 1024n * 1024n) return `${bytes / (1024n * 1024n)} MiB`;
  if (bytes >= 1024n) return `${bytes / 1024n} KiB`;
  return `${bytes} B`;
}

function stateLabel(state: DeviceSyncState): string {
  switch (state) {
    case "in-library":
      return "In library";
    case "not-selected":
      return "In library · not selected";
    case "not-in-library":
      return "Not in library";
    case "mixed":
      return "Mixed";
    case "unknown":
      return "Uncompared";
  }
}

export interface DeviceSelection {
  library: Map<string, TriState>;
  incoming: Map<string, TriState>;
  toggle: (
    path: string,
    state: "include" | "exclude",
    scope: "folder" | "file",
    incoming: boolean,
  ) => void;
}
function DeviceTreeRow({
  selection,
  node,
  depth,
  search,
  collapsed,
  onToggleCollapsed,
}: {
  node: TreeNode;
  selection?: DeviceSelection;
  depth: number;
  search: string;
  collapsed: Set<string>;
  onToggleCollapsed: (relativePath: string) => void;
}) {
  if (!matches(node, search)) return null;
  const isCollapsed = node.kind === "directory" && !search && collapsed.has(node.relativePath);
  const incoming = node.syncState === "not-in-library";
  const state = (incoming ? selection?.incoming : selection?.library)?.get(node.relativePath);
  function toggle() {
    if (state)
      selection?.toggle(
        node.relativePath,
        state === "checked" ? "exclude" : "include",
        node.kind === "file" ? "file" : "folder",
        incoming,
      );
  }
  return (
    <>
      <div
        className="treeRow deviceTreeRow"
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={node.kind === "directory" ? !isCollapsed : undefined}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === " ") {
            event.preventDefault();
            toggle();
          } else if (
            node.kind === "directory" &&
            (event.key === "Enter" ||
              (event.key === "ArrowLeft" && !isCollapsed) ||
              (event.key === "ArrowRight" && isCollapsed))
          ) {
            event.preventDefault();
            onToggleCollapsed(node.relativePath);
          }
        }}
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
        {state && (
          <TreeCheckbox
            state={state}
            label={`${state === "checked" ? "Deselect" : "Select"} ${node.relativePath} for ${incoming ? "import" : "sync"}`}
            onChange={toggle}
          />
        )}
        <span className="treeName" title={node.relativePath}>
          {node.name}
        </span>
        <span className="treeStatus">
          {incoming && state
            ? state === "checked"
              ? "Review import"
              : state === "mixed"
                ? "Some for import"
                : "Not in library · import?"
            : stateLabel(node.syncState)}
        </span>
        <span className="treeBytes">{compactBytes(node.bytes)}</span>
      </div>
      {!isCollapsed &&
        node.children.map((child) => (
          <DeviceTreeRow
            key={child.relativePath}
            selection={selection}
            node={child}
            depth={depth + 1}
            search={
              node.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()) ? "" : search
            }
            collapsed={collapsed}
            onToggleCollapsed={onToggleCollapsed}
          />
        ))}
    </>
  );
}

export default function DeviceTree({
  selection,
  entries,
  search,
  sort,
  libraryEntries,
  rules,
}: {
  selection?: DeviceSelection;
  entries: ScanEntry[];
  search: string;
  sort: "name" | "size";
  libraryEntries?: ScanEntry[];
  rules: SelectionRule[];
}) {
  const tree = useMemo(
    () => buildTree(entries, sort, libraryEntries, rules),
    [entries, sort, libraryEntries, rules],
  );
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(directoryPaths(tree)));
  useEffect(() => {
    setCollapsed(new Set(directoryPaths(tree)));
  }, [entries]);
  const onToggleCollapsed = (relativePath: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(relativePath)) next.delete(relativePath);
      else next.add(relativePath);
      return next;
    });
  };
  if (tree.length === 0)
    return <div className="emptyTree">No supported music files found on this device.</div>;
  return (
    <div className="folderTree deviceTree" role="tree" aria-label="Actual device files">
      {tree.map((node) => (
        <DeviceTreeRow
          key={node.relativePath}
          node={node}
          selection={selection}
          depth={0}
          search={search}
          collapsed={collapsed}
          onToggleCollapsed={onToggleCollapsed}
        />
      ))}
    </div>
  );
}
