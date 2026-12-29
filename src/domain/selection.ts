import type { ScanEntry, SelectionRule } from "../shared/types";

export function normaliseRelativePath(relativePath: string): string {
  const normalised = relativePath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!normalised || normalised === ".") {
    return "";
  }
  if (normalised.startsWith("/") || normalised.split("/").includes("..")) {
    throw new Error(`Unsafe relative path: ${relativePath}`);
  }
  return normalised
    .split("/")
    .filter((component) => Boolean(component) && component !== ".")
    .join("/")
    .normalize("NFC");
}

/** Canonical Unicode spelling used only to match equivalent path identities. */
export function pathIdentity(relativePath: string): string {
  return normaliseRelativePath(relativePath);
}

export function isSameOrDescendant(path: string, ancestor: string): boolean {
  const normalisedPath = normaliseRelativePath(path);
  const normalisedAncestor = normaliseRelativePath(ancestor);
  return (
    normalisedAncestor === "" ||
    normalisedPath === normalisedAncestor ||
    normalisedPath.startsWith(`${normalisedAncestor}/`)
  );
}

export function getSelectionRule(
  relativePath: string,
  rules: SelectionRule[],
): SelectionRule | undefined {
  const path = normaliseRelativePath(relativePath);
  return rules
    .filter(
      (rule) =>
        isSameOrDescendant(path, normaliseRelativePath(rule.relativePath)) &&
        (rule.scope === "folder" || path === normaliseRelativePath(rule.relativePath)),
    )
    .sort(
      (a, b) =>
        normaliseRelativePath(b.relativePath).length - normaliseRelativePath(a.relativePath).length,
    )[0];
}

export function isSelected(relativePath: string, rules: SelectionRule[]): boolean {
  return getSelectionRule(relativePath, rules)?.state === "include";
}

export type TriState = "checked" | "unchecked" | "mixed";

export function getTriState(
  relativePath: string,
  entries: ScanEntry[],
  rules: SelectionRule[],
): TriState {
  const path = normaliseRelativePath(relativePath);
  const descendants = entries.filter(
    (entry) => entry.kind === "file" && isSameOrDescendant(entry.relativePath, path),
  );
  if (descendants.length === 0) {
    return isSelected(path, rules) ? "checked" : "unchecked";
  }
  const selected = descendants.filter((entry) => isSelected(entry.relativePath, rules)).length;
  if (selected === 0) return "unchecked";
  if (selected === descendants.length) return "checked";
  return "mixed";
}

export function toggleRule(
  relativePath: string,
  rules: SelectionRule[],
  state: "include" | "exclude",
  scope: "folder" | "file" = "folder",
): SelectionRule[] {
  const path = normaliseRelativePath(relativePath);
  const next = rules.filter(
    (rule) => !(normaliseRelativePath(rule.relativePath) === path && rule.scope === scope),
  );
  next.push({ relativePath: path, state, scope });
  return next.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

// Compile once for a whole inventory. Each file only visits its own ancestors.
export function ruleStateLookup(rules: SelectionRule[]) {
  const folders = new Map<string, SelectionRule["state"]>();
  const files = new Map<string, SelectionRule["state"]>();
  for (const rule of rules)
    (rule.scope === "folder" ? folders : files).set(
      normaliseRelativePath(rule.relativePath),
      rule.state,
    );
  return (path: string) => {
    const normalisedPath = normaliseRelativePath(path);
    let state = files.get(normalisedPath) ?? folders.get(normalisedPath);
    for (
      let end = normalisedPath.lastIndexOf("/");
      state === undefined && end > 0;
      end = normalisedPath.lastIndexOf("/", end - 1)
    )
      state = folders.get(normalisedPath.slice(0, end));
    return state ?? folders.get("");
  };
}

export function selectionLookup(rules: SelectionRule[]) {
  const lookup = ruleStateLookup(rules);
  return (path: string) => lookup(path) === "include";
}

export function selectedBytes(entries: ScanEntry[], rules: SelectionRule[]): bigint {
  const selected = selectionLookup(rules);
  return entries.reduce(
    (total, entry) =>
      entry.kind === "file" && selected(entry.relativePath) ? total + entry.bytes : total,
    0n,
  );
}

// A deliberate click on a folder replaces its entire subtree. More specific
// choices made afterwards still override their parent, including for new songs.
export function selectSubtree(
  relativePath: string,
  rules: SelectionRule[],
  state: SelectionRule["state"],
  scope: SelectionRule["scope"],
) {
  const path = normaliseRelativePath(relativePath);
  return toggleRule(
    path,
    scope === "folder"
      ? rules.filter((rule) => !isSameOrDescendant(normaliseRelativePath(rule.relativePath), path))
      : rules,
    state,
    scope,
  );
}

export function selectFiles(
  paths: string[],
  rules: SelectionRule[],
  state: SelectionRule["state"],
) {
  const files = new Set(paths.map(pathIdentity));
  const next = rules.filter(
    (rule) => rule.scope !== "file" || !files.has(pathIdentity(rule.relativePath)),
  );
  for (const relativePath of files) next.push({ relativePath, state, scope: "file" });
  return next;
}

export function selectionStates(entries: ScanEntry[], rules: SelectionRule[]) {
  return summariseSelection(entries, selectionLookup(rules));
}

export function summariseSelection(entries: ScanEntry[], selected: (path: string) => boolean) {
  const results = new Map<string, TriState>();
  for (const entry of entries) {
    if (entry.kind !== "file") continue;
    const path = entry.relativePath;
    const value = selected(path) ? "checked" : "unchecked";
    results.set(path, value);
    for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
      const parent = path.slice(0, end);
      const other = results.get(parent);
      results.set(parent, other && other !== value ? "mixed" : value);
    }
  }
  for (const entry of entries)
    if (entry.kind === "directory" && !results.has(entry.relativePath))
      results.set(entry.relativePath, selected(entry.relativePath) ? "checked" : "unchecked");
  return results;
}
