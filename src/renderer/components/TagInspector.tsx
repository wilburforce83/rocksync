import { useEffect, useMemo, useState } from "react";
import {
  tagIssues,
  optionalTag,
  type TagReport,
  type TagProgress,
  type TagIssue,
} from "../../shared/metadata";
import { isSameOrDescendant } from "../../domain/selection";
import Modal from "./Modal";

const pageSize = 50;

export function tagWarnings(report?: TagReport) {
  const paths = new Map<string, number>();
  for (const finding of report?.findings ?? []) {
    if (finding.issues.every(optionalTag)) continue;
    const path = finding.relativePath;
    for (let end = path.length; end > 0; end = path.lastIndexOf("/", end - 1)) {
      const part = path.slice(0, end);
      paths.set(part, (paths.get(part) ?? 0) + 1);
    }
  }
  return paths;
}

function message(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+':\s*Error:\s*/, "")
    : "Could not check tags.";
}

interface Props {
  report?: TagReport;
  save: (result: TagReport) => void;
  scope: string;
  close: () => void;
}

export default function TagInspector({ report, save, scope, close }: Props) {
  const [checking, setChecking] = useState(!report);
  const [progress, setProgress] = useState<TagProgress>();
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState(scope);
  const [filter, setFilter] = useState("warnings");
  const [page, setPage] = useState(0);

  useEffect(() => {
    if (!checking) return;
    let active = true;
    const unsubscribe = window.rocksync.onTagProgress(setProgress);
    void Promise.resolve().then(async () => {
      if (!active) return;
      try {
        const result = await window.rocksync.checkTags();
        if (active) save(result);
      } catch (e) {
        if (active) setError(message(e));
      } finally {
        if (active) setChecking(false);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [checking, save]);

  async function stop() {
    setStopping(true);
    try {
      await window.rocksync.stopTagCheck();
    } catch (e) {
      setStopping(false);
      setError(message(e));
    }
  }
  async function reveal(path: string) {
    if (!report) return;
    setError("");
    try {
      await window.rocksync.revealTrack(report.generationId, path);
    } catch (e) {
      setError(message(e));
    }
  }

  const { counts, warnings, extras, folders } = useMemo(() => {
    const counts = new Map<TagIssue, number>();
    const folders = new Set<string>();
    let warnings = 0,
      extras = 0;
    for (const row of report?.findings ?? []) {
      for (const issue of row.issues) counts.set(issue, (counts.get(issue) ?? 0) + 1);
      if (row.issues.some(optionalTag)) extras++;
      if (row.issues.some((i) => !optionalTag(i))) {
        warnings++;
        if (row.folder !== ".") folders.add(row.folder);
      }
    }
    return { counts, warnings, extras, folders };
  }, [report]);

  const matches = useMemo(() => {
    const search = query.trim().normalize("NFC").toLowerCase();
    return (report?.findings ?? []).filter(
      (row) =>
        row.issues.some((issue) =>
          filter === "warnings"
            ? !optionalTag(issue)
            : filter === "optional"
              ? optionalTag(issue)
              : issue === filter,
        ) &&
        (scope && query === scope
          ? isSameOrDescendant(row.relativePath, scope)
          : !search ||
            (row.relativePath + " " + row.summary).normalize("NFC").toLowerCase().includes(search)),
    );
  }, [report, filter, query, scope]);
  const first = page * pageSize;
  const showOptional = filter === "optional" || optionalTag(filter as TagIssue);
  return (
    <Modal titleId="tag-title" onDismiss={checking ? undefined : close}>
      <section className="reviewPanel tagPanel">
        <header className="reviewHeader">
          <div>
            <h2 id="tag-title">Library tags</h2>
            <span>
              {checking
                ? "Reading the library’s current file list. No tags will change."
                : report
                  ? report.checked.toLocaleString() +
                    (report.checked === 1 ? " track checked · " : " tracks checked · ") +
                    warnings.toLocaleString() +
                    " flagged · " +
                    folders.size.toLocaleString() +
                    (folders.size === 1 ? " affected album folder" : " affected album folders")
                  : "Read-only metadata check"}
            </span>
          </div>
          {checking ? (
            <button type="button" onClick={() => void stop()} disabled={stopping}>
              {stopping ? "Stopping…" : "Stop"}
            </button>
          ) : (
            <button type="button" onClick={close}>
              Close
            </button>
          )}
        </header>
        {checking ? (
          <div className="albumNotice" role="status">
            <strong>
              {progress
                ? "Reading tags · " +
                  progress.current.toLocaleString() +
                  " of " +
                  progress.total.toLocaleString()
                : "Preparing tag check…"}
            </strong>
            <progress max={progress?.total || 1} value={progress?.current} />
            <span>{progress?.path}</span>
          </div>
        ) : (
          <div className="albumBody">
            {error && (
              <div role="alert" className="tagNote">
                {error}
                {report ? " Showing the last completed check." : ""}
              </div>
            )}
            {!report && !error && (
              <div className="albumNotice">
                The library listing has changed. Check again to refresh the report.
              </div>
            )}
            {report && (
              <>
                {report.skipped > 0 && (
                  <div className="tagNote">
                    Incomplete library scan · {report.skipped}{" "}
                    {report.skipped === 1 ? "path" : "paths"} skipped.
                  </div>
                )}
                <div className="albumTools tagTools">
                  <input
                    type="search"
                    aria-label="Search tag results"
                    placeholder="Search paths and tags"
                    value={query}
                    onChange={(e) => {
                      setPage(0);
                      setQuery(e.target.value);
                    }}
                  />
                  <select
                    aria-label="Filter tag issues"
                    value={filter}
                    onChange={(e) => {
                      setPage(0);
                      setFilter(e.target.value);
                    }}
                  >
                    <option value="warnings">Display and order ({warnings})</option>
                    <option value="optional">Optional tags ({extras})</option>
                    {(Object.keys(tagIssues) as TagIssue[]).map(
                      (issue) =>
                        counts.has(issue) && (
                          <option key={issue} value={issue}>
                            {tagIssues[issue][0]} ({counts.get(issue)})
                          </option>
                        ),
                    )}
                  </select>
                </div>
                <div className="albumList" key={JSON.stringify([filter, query, page])}>
                  {!matches.length && (
                    <div className="albumNotice">
                      {query
                        ? "No matching tracks."
                        : !report.checked
                          ? "No audio files found."
                          : showOptional
                            ? "No missing optional tags."
                            : filter === "warnings"
                              ? "No display or track order issues found."
                              : "No matching tracks."}
                    </div>
                  )}
                  {matches.slice(first, first + pageSize).map((row) => {
                    const issues = row.issues.filter(
                      (issue) => optionalTag(issue) === showOptional,
                    );
                    const slash = row.relativePath.lastIndexOf("/");
                    return (
                      <details key={row.relativePath} className="tagRow">
                        <summary>
                          <span>
                            <strong>{row.relativePath.slice(slash + 1)}</strong>
                            <small>
                              {slash < 0 ? "Library root" : row.relativePath.slice(0, slash)}
                            </small>
                          </span>
                          <span>{issues.map((i) => tagIssues[i][0]).join(" · ")}</span>
                        </summary>
                        <div>
                          {row.summary && <p>{row.summary}</p>}
                          {issues.map((issue) => (
                            <p key={issue}>{tagIssues[issue][1]}</p>
                          ))}
                          <button type="button" onClick={() => void reveal(row.relativePath)}>
                            Show in folder
                          </button>
                        </div>
                      </details>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
        <footer className="reviewFooter">
          <span>
            {checking
              ? "This check runs only when requested."
              : "Read-only · Expand a track for details. Check again after editing tags."}
          </span>
          {!checking && (
            <>
              {matches.length > pageSize && (
                <>
                  <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>
                    Previous
                  </button>
                  <small>
                    {first + 1}–{Math.min(first + pageSize, matches.length)} of {matches.length}
                  </small>
                  <button
                    type="button"
                    disabled={first + pageSize >= matches.length}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setProgress(undefined);
                  setStopping(false);
                  setPage(0);
                  setFilter("warnings");
                  setQuery("");
                  setChecking(true);
                }}
              >
                Check again
              </button>
            </>
          )}
        </footer>
      </section>
    </Modal>
  );
}
