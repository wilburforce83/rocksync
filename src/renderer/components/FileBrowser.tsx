import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { isSameOrDescendant, summariseSelection, type TriState } from "../../domain/selection";
import type { ScanEntry, SelectionRule } from "../../shared/types";
import {
  folderPaths,
  presenceFiles,
  matchingFiles,
  indexTree,
  visibleRows,
  type FileNode,
  type Filter,
  type Sort,
} from "../file-tree";
import type { FolderPresence } from "../folder-presence";
import { formatTransferSize } from "./TransferProgress";
import Icon from "./Icon";

interface BrowserProps {
  locate?: string;
  device?: boolean;
  entries: ScanEntry[];
  disabled: boolean;
  libraryFiles?: Set<string>;
  tagWarnings?: Map<string, number>;
  onTagWarning?: (path: string) => void;
  presence?: FolderPresence;
  states: Map<string, TriState>;
  imports?: Map<string, TriState>;
  removal?: {
    selected?: Set<string>;
    change: (paths?: Set<string>) => void;
    review: (paths: string[]) => void;
  };
  onToggle: (
    path: string,
    state: SelectionRule["state"],
    scope: SelectionRule["scope"],
    incoming: boolean,
  ) => void;
  onSelectMatches?: (paths: string[], state: SelectionRule["state"]) => void;
  onSelectAll?: () => void;
  onClear?: () => void;
}

function Checkbox({
  state,
  label,
  disabled,
  onChange,
}: {
  state: TriState;
  label: string;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      disabled={disabled}
      tabIndex={-1}
      checked={state === "checked"}
      ref={(input) => {
        if (input) input.indeterminate = state === "mixed";
      }}
      onChange={onChange}
    />
  );
}

function Status({
  node,
  state,
  device,
  incoming,
  presence,
}: {
  node: FileNode;
  state?: TriState;
  device?: boolean;
  incoming: boolean;
  presence?: FolderPresence;
}) {
  const status = useSyncExternalStore(
    (listener) => presence?.subscribe(node.path, listener) ?? (() => {}),
    () => presence?.status(node.path),
  );
  let label =
    status ??
    (state === "mixed"
      ? "Partial selection"
      : state === "checked"
        ? presence
          ? "Pending"
          : "Selected"
        : "");
  if (device) {
    switch (incoming ? "incoming" : node.comparison) {
      case "incoming":
        label =
          state === "checked"
            ? "Review import"
            : state === "mixed"
              ? "Some for import"
              : "Not in library";
        break;
      case "shared":
        label =
          state === "unchecked"
            ? "Not selected"
            : state === "mixed"
              ? "Partial selection"
              : "In library";
        break;
      case "mixed":
        label = "Mixed contents";
        break;
      default:
        label = node.folder && !node.children.length ? "No music" : "Uncompared";
    }
  }
  return (
    <span
      className="treeStatus"
      data-presence={status}
      data-attention={
        node.comparison === "incoming" || status === "Check file" || label === "Pending"
      }
      title={label}
    >
      {label}
    </span>
  );
}

const ROW = 28;
const OVERSCAN = 8;

export default function FileBrowser({
  locate,
  device,
  entries,
  libraryFiles,
  tagWarnings,
  onTagWarning,
  disabled,
  states,
  imports,
  removal,
  presence,
  onToggle,
  onSelectMatches,
  onSelectAll,
  onClear,
}: BrowserProps) {
  const [sort, setSort] = useState<Sort>({ by: "name", descending: false });
  const [search, setSearch] = useState("");
  const [view, setFilter] = useState<Filter>("all");
  const removing = removal?.selected !== undefined;
  const filter =
    removing || (!presence && ["pending", "missing", "present"].includes(view)) ? "all" : view;
  const supportsRemoval = !!removal;
  const eligible = useMemo(
    () =>
      supportsRemoval && libraryFiles
        ? entries.filter(
            (entry) =>
              entry.kind === "file" && entry.managed && libraryFiles.has(entry.relativePath),
          )
        : [],
    [entries, libraryFiles, supportsRemoval],
  );
  const removalMatches = useMemo(() => matchingFiles(eligible, search), [eligible, search]);
  const marked = removal?.selected;
  const chosen = useMemo(
    () => (marked ? eligible.filter((file) => marked.has(file.relativePath)) : []),
    [eligible, marked],
  );
  const removalStates = useMemo(
    () => (marked ? summariseSelection(removalMatches, (path) => marked.has(path)) : undefined),
    [removalMatches, marked],
  );
  const [expanded, setExpanded] = useState(
    () =>
      new Set(
        locate
          ?.split("/")
          .slice(0, -1)
          .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
      ),
  );
  const [folded, setFolded] = useState(new Set<string>());
  const [active, setActive] = useState("");
  const [start, setStart] = useState(0);
  const [page, setPage] = useState(24);
  const tree = useRef<HTMLDivElement>(null);
  const id = useId();
  const files = useMemo(() => {
    const filtered = presenceFiles(entries, states, filter, presence);
    return filtered === entries ? entries : matchingFiles(filtered, search);
  }, [entries, states, filter, presence, presence?.revision, search]);
  const filtered = files !== entries;
  const displayedStates = useMemo(
    () => (filtered ? summariseSelection(files, (path) => states.get(path) === "checked") : states),
    [filtered, files, states],
  );
  const roots = useMemo(() => indexTree(files, sort, libraryFiles), [files, sort, libraryFiles]);
  const rows = useMemo(
    () => visibleRows(roots, states, filter, search, expanded, folded),
    [roots, states, filter, search, expanded, folded],
  );
  const cursor = useMemo(
    () =>
      Math.max(
        0,
        rows.findIndex((row) => row.node.path === active),
      ),
    [rows, active],
  );
  useLayoutEffect(() => {
    const element = tree.current!;
    const observer = new ResizeObserver(() => {
      setPage(Math.max(1, Math.floor(element.clientHeight / ROW)));
      element.parentElement?.style.setProperty(
        "--scrollbar",
        element.offsetWidth - element.clientWidth + "px",
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    tree.current!.scrollTop = 0;
    setStart(0);
    setActive("");
  }, [filter, search, sort]);

  useLayoutEffect(() => {
    if (locate) {
      navigate(rows.findIndex((r) => r.node.path === locate));
      tree.current?.focus();
    }
  }, [locate]);
  const collapse = rows.some((row) => row.expanded === true);
  function discloseAll() {
    const paths = folderPaths(roots);
    if (search.trim()) setFolded(collapse ? paths : new Set());
    else setExpanded(collapse ? new Set() : paths);
    tree.current!.scrollTop = 0;
    setStart(0);
    setActive("");
  }
  function markNode(node: FileNode) {
    if (!removal || disabled) return;
    const next = new Set(marked);
    const clear = removalStates?.get(node.path) === "checked";
    for (const entry of removalMatches) {
      if (!isSameOrDescendant(entry.relativePath, node.path)) continue;
      if (clear) next.delete(entry.relativePath);
      else next.add(entry.relativePath);
    }
    if (marked || next.size) removal.change(next);
  }
  function forImport(node: FileNode) {
    return node.comparison === "incoming" || (node.comparison === "mixed" && filter === "incoming");
  }
  function stateFor(node: FileNode) {
    if (device && node.folder && !node.children.length) return undefined;
    if (removalStates) return removalStates.get(node.path);
    if (forImport(node)) return imports?.get(node.path);
    if (node.comparison === "mixed" && filter === "all") return undefined;
    return displayedStates.get(node.path);
  }
  function toggle(node: FileNode) {
    const state = stateFor(node);
    if (!state || disabled) return;
    if (removing) return markNode(node);
    if (filtered && node.folder)
      return onSelectMatches?.(
        files
          .filter((file) => isSameOrDescendant(file.relativePath, node.path))
          .map((file) => file.relativePath),
        state === "checked" ? "exclude" : "include",
      );
    onToggle(
      node.path,
      state === "checked" ? "exclude" : "include",
      node.folder ? "folder" : "file",
      forImport(node),
    );
  }
  function disclose(node: FileNode) {
    if (!node.children.length) return;
    const change = search.trim() ? setFolded : setExpanded;
    change((previous) => {
      const next = new Set(previous);
      if (!next.delete(node.path)) next.add(node.path);
      return next;
    });
  }
  function navigate(index: number) {
    const el = tree.current!;
    const next = Math.max(0, Math.min(rows.length - 1, index));
    if (!rows[next]) return;
    setActive(rows[next].node.path);
    if (next * ROW < el.scrollTop) el.scrollTop = next * ROW;
    if ((next + 1) * ROW > el.scrollTop + el.clientHeight)
      el.scrollTop = (next + 1) * ROW - el.clientHeight;
    setStart(Math.floor(el.scrollTop / ROW));
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.metaKey || event.ctrlKey || !rows.length) return;
    const { node, expanded: open, parent } = rows[cursor];
    switch (event.key) {
      case "Escape":
        if (!removing || disabled) return;
        removal?.change();
        break;
      case "Delete":
      case "Backspace":
        if (!device || disabled || filter === "incoming") return;
        markNode(node);
        break;
      case "Home":
        navigate(0);
        break;
      case "End":
        navigate(rows.length - 1);
        break;
      case "PageDown":
        navigate(cursor + page);
        break;
      case "PageUp":
        navigate(cursor - page);
        break;
      case "ArrowUp":
        navigate(cursor - 1);
        break;
      case "ArrowDown":
        navigate(cursor + 1);
        break;
      case "ArrowLeft":
        if (open) disclose(node);
        else if (parent >= 0) navigate(parent);
        break;
      case "ArrowRight":
        if (open === false) disclose(node);
        else if (rows[cursor + 1]?.parent === cursor) navigate(cursor + 1);
        break;
      case "Enter":
        if (node.folder) disclose(node);
        else toggle(node);
        break;
      case " ":
        toggle(node);
        break;
      default:
        return;
    }
    event.preventDefault();
  }
  function sortButton(by: Sort["by"], label: string) {
    const current = sort.by === by;
    return (
      <button
        type="button"
        className={"sortButton sort-" + by}
        aria-label={`Sort by ${label}${current ? (sort.descending ? ", descending" : ", ascending") : ""}`}
        onClick={() => setSort({ by, descending: current ? !sort.descending : by === "size" })}
      >
        {label}
        {current && <Icon name={sort.descending ? "down" : "up"} />}
      </button>
    );
  }
  const first = Math.max(0, Math.min(start, Math.max(0, rows.length - page)) - OVERSCAN);
  const end = Math.min(rows.length, first + page + 2 * OVERSCAN + 2);
  function renderRow(index: number) {
    const { node, depth, expanded: open } = rows[index];
    const state = stateFor(node);
    const incoming = forImport(node);
    const flagged = tagWarnings?.get(node.path) ?? 0;
    const warningLabel =
      "Check tags for " +
      node.path +
      " · " +
      flagged +
      " flagged " +
      (flagged === 1 ? "track" : "tracks");
    const label =
      (state === "checked" ? "Deselect " : "Select ") +
      node.path +
      (removing ? " for removal" : device ? (incoming ? " for import" : " for sync") : "");
    return (
      <div
        key={node.path}
        id={id + index}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={open}
        aria-checked={
          state === undefined ? undefined : state === "mixed" ? "mixed" : state === "checked"
        }
        aria-disabled={!node.folder && (disabled || !state)}
        data-current={index === cursor}
        data-stripe={index % 2 === 1}
        className="treeRow"
        style={{ top: index * ROW, height: ROW }}
        onMouseDown={(event) => {
          event.preventDefault();
          tree.current?.focus({ preventScroll: true });
          setActive(node.path);
        }}
        onClick={(event) => {
          if (
            node.folder &&
            event.detail < 2 &&
            (event.target as Element).closest(".treeName,.icon-folder")
          )
            disclose(node);
        }}
        onDoubleClick={(event) => {
          if (!(event.target as Element).closest("input,button,.treeName,.icon-folder"))
            disclose(node);
        }}
      >
        <div className="treeItem">
          <span className="treeIndent" style={{ width: depth * 15 }} />
          {open !== undefined ? (
            <button
              className="treeCollapseButton"
              type="button"
              tabIndex={-1}
              aria-expanded={open}
              aria-label={(open ? "Collapse " : "Expand ") + node.path}
              onClick={(event) => {
                if (event.detail < 2) disclose(node);
              }}
            >
              <Icon name={open ? "down" : "next"} />
            </button>
          ) : (
            <span className="treeLeaf" />
          )}
          {state && (
            <Checkbox
              state={state}
              disabled={disabled}
              label={label}
              onChange={() => toggle(node)}
            />
          )}
          <Icon name={node.folder ? "folder" : "file"} />
          <span className="treeName" title={node.path}>
            {node.name}
          </span>
          {flagged > 0 && (
            <button
              type="button"
              tabIndex={-1}
              className="treeTagWarning"
              disabled={!onTagWarning}
              title={warningLabel}
              aria-label={warningLabel}
              onClick={() => onTagWarning?.(node.path)}
            >
              <Icon name="warning" />
            </button>
          )}
        </div>
        {removing ? (
          <span className={"treeStatus" + (state && state !== "unchecked" ? " removalText" : "")}>
            {!state
              ? "Protected"
              : state === "checked"
                ? "Remove"
                : state === "mixed"
                  ? "Remove some"
                  : "Keep"}
          </span>
        ) : (
          <Status
            node={node}
            incoming={incoming}
            state={state}
            device={device}
            presence={presence}
          />
        )}
        <span className="treeBytes">{formatTransferSize(node.bytes)}</span>
      </div>
    );
  }

  return (
    <>
      <div className="paneTools">
        <label className="searchField">
          <Icon name="search" />
          <input
            type="search"
            value={search}
            aria-label={device ? "Search device files" : "Search library folders"}
            placeholder={device ? "Search device" : "Search library"}
            onChange={(event) => {
              setSearch(event.target.value);
              setFolded(new Set());
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "Enter") {
                event.preventDefault();
                tree.current?.focus();
                navigate(0);
              }
            }}
          />
        </label>
        <button
          type="button"
          className="discloseAll"
          disabled={!rows.some((row) => row.expanded !== undefined)}
          title={collapse ? "Collapse all folders" : "Expand all folders"}
          aria-label={collapse ? "Collapse all folders" : "Expand all folders"}
          onClick={discloseAll}
        >
          <Icon name={collapse ? "collapse" : "expand"} />
        </button>
        {!removing && (
          <select
            value={filter}
            aria-label={device ? "Filter device files" : "Filter library status"}
            onChange={(event) => {
              setFilter(event.target.value as Filter);
              setFolded(new Set());
            }}
          >
            <option value="all">All files</option>
            {device ? (
              <>
                <option value="shared">In library</option>
                <option value="incoming">Device only</option>
              </>
            ) : (
              <>
                <option value="missing" disabled={!presence}>
                  Not on device
                </option>
                <option value="pending" disabled={!presence}>
                  Pending sync
                </option>
                <option value="present" disabled={!presence}>
                  On device
                </option>
                <option value="selected">Selected</option>
                <option value="unselected">Unselected</option>
              </>
            )}
          </select>
        )}
        {removal && !removing && filter !== "incoming" && (
          <button
            type="button"
            className="removeTool"
            disabled={disabled || !eligible.length}
            title={
              eligible.length
                ? "Choose managed copies to remove from the device"
                : "Only managed copies with library originals can be removed"
            }
            onClick={() => removal.change(new Set())}
          >
            <Icon name="remove" />
            Remove…
          </button>
        )}
        {removal && removing && (
          <>
            <button type="button" disabled={disabled} onClick={() => removal.change()}>
              Cancel
            </button>
            <button
              type="button"
              className="removalText"
              disabled={disabled || !chosen.length}
              onClick={() => removal.review(chosen.map((entry) => entry.relativePath))}
            >
              Review removal…
            </button>
          </>
        )}
        {(!device || filter === "incoming") && (
          <div className="selectionTools">
            <button
              type="button"
              onClick={
                filtered
                  ? () =>
                      onSelectMatches?.(
                        files.map((file) => file.relativePath),
                        "include",
                      )
                  : onSelectAll
              }
              disabled={disabled || (device ? !imports?.size : !files.length)}
              aria-label={device ? "Select all device-only files for import" : undefined}
              title={
                device
                  ? "Mark all device-only files for import review, including hidden search results"
                  : filtered
                    ? "Select matching files, including collapsed folders"
                    : "Select the entire library, including hidden files in this view"
              }
            >
              Select all
            </button>
            <button
              type="button"
              onClick={
                filtered
                  ? () =>
                      onSelectMatches?.(
                        files.map((file) => file.relativePath),
                        "exclude",
                      )
                  : onClear
              }
              disabled={disabled || (device ? !imports?.size : !files.length)}
              aria-label={device ? "Clear import selection" : undefined}
              title={
                device
                  ? "Clear all import selections"
                  : filtered
                    ? "Clear matching files only"
                    : "Clear the entire library selection"
              }
            >
              Clear
            </button>
          </div>
        )}
      </div>
      {removing && (
        <div className="removalBar" role="status">
          {chosen.length
            ? `${chosen.length.toLocaleString()} selected · ${formatTransferSize(chosen.reduce((total, file) => total + file.bytes, 0n))} ·`
            : "Select device copies to remove."}{" "}
          {search.trim()
            ? "Folder ticks affect matching files only."
            : "Folders include all managed files."}{" "}
          Library originals stay.
        </div>
      )}
      <div className="columnHead">
        {sortButton("name", "Name")}
        <span>Status</span>
        {sortButton("size", "Size")}
      </div>
      <div
        className={"folderTree" + (device ? " deviceTree" : "")}
        role="tree"
        ref={tree}
        aria-label={device ? "Actual device files" : "Master library folders"}
        tabIndex={0}
        aria-activedescendant={rows.length ? id + cursor : undefined}
        onKeyDown={keyboard}
        onScroll={(event) => setStart(Math.floor(event.currentTarget.scrollTop / ROW))}
      >
        {rows.length ? (
          <div className="treeContent" role="presentation" style={{ height: rows.length * ROW }}>
            {Array.from({ length: end - first }, (_, i) => renderRow(i + first))}
            {(cursor < first || cursor >= end) && renderRow(cursor)}
          </div>
        ) : (
          <div className="emptyTree">
            {!entries.length
              ? "No supported files found"
              : !search.trim() && filter === "pending"
                ? "All selected files are on the device"
                : !search.trim() && filter === "missing"
                  ? "All library files are on the device"
                  : "No matching files"}
          </div>
        )}
      </div>
    </>
  );
}
