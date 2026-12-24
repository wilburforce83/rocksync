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
    .join("/");
}

export function isSameOrDescendant(path: string, ancestor: string): boolean {
  return ancestor === "" || path === ancestor || path.startsWith(`${ancestor}/`);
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

export function selectedBytes(entries: ScanEntry[], rules: SelectionRule[]): bigint {
  return entries.reduce(
    (total, entry) =>
      entry.kind === "file" && isSelected(entry.relativePath, rules) ? total + entry.bytes : total,
    0n,
  );
}
