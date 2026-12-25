import { useEffect, useState } from "react";
import type { AlbumPreview, AlbumProgress, AlbumResult, AlbumScope } from "../../shared/organise";
import Modal from "./Modal";

export interface AlbumTarget {
  label: string;
  scope?: AlbumScope;
}

interface Props {
  target: AlbumTarget;
  close: () => void;
  reviewOther: () => void;
  refresh: (result: AlbumResult) => Promise<void>;
}

function failure(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+':\s*Error:\s*/, "")
    : "Could not check the album folders. Close and try again.";
}

export default function AlbumOrganiser({ target, close, reviewOther, refresh }: Props) {
  const [plan, setPlan] = useState<AlbumPreview>();
  const [selected, setSelected] = useState(new Set<string>());
  const [showSkipped, setShowSkipped] = useState(false);
  const [error, setError] = useState("");
  const [activity, setActivity] = useState("Checking folders…");
  const [stopping, setStopping] = useState(false);
  const [progress, setProgress] = useState<AlbumProgress>();
  const device = Boolean(target.scope);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.rocksync.onAlbumProgress(setProgress);
    // Start only if still mounted after React's development effect check.
    void Promise.resolve().then(async () => {
      if (!active) return;
      try {
        const preview = await window.rocksync.previewAlbums(target.scope);
        if (!active) return;
        const ready = preview.rows.filter((row) => !row.blocked);
        setSelected(new Set(ready.map((row) => row.id)));
        setShowSkipped(!ready.length);
        setPlan(preview);
      } catch (e) {
        if (active) setError(failure(e));
      } finally {
        if (active) setActivity("");
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [target]);

  function dismiss() {
    // Discard the main-process preview when the user cancels without applying.
    if (plan && !error) void window.rocksync.stopAlbums().catch(() => {});
    close();
  }
  async function apply() {
    if (!plan || activity || !selected.size) return;
    setProgress(undefined);
    setActivity("Checking selected albums…");
    try {
      const result = await window.rocksync.applyAlbums(plan.id, [...selected]);
      setProgress(undefined);
      setActivity("Refreshing folders…");
      await refresh(result);
      if (result.stopped) setError(result.completed + " completed. " + result.stopped);
      else close();
    } catch (e) {
      setError(failure(e));
    } finally {
      setActivity("");
    }
  }

  async function stop() {
    setStopping(true);
    try {
      await window.rocksync.stopAlbums();
    } catch (e) {
      setError(failure(e));
      setStopping(false);
    }
  }

  const rows = plan?.rows ?? [];
  const ready = rows.filter((row) => !row.blocked);
  const skipped = rows.length - ready.length;
  return (
    <Modal titleId="album-title" onDismiss={activity ? undefined : dismiss}>
      <section className="reviewPanel albumPanel">
        <header className="reviewHeader">
          <div>
            <h2 id="album-title">
              {device ? "Match album folders on " + target.label : "Organise library by artist"}
            </h2>
            <span>
              {device
                ? "Only verified RockSync copies can move. Other albums stay pending."
                : "Use Artist for consistent credits and Album Artist for guests and compilations."}
            </span>
            {!device && (
              <div className="panePath" title={target.label}>
                {target.label}
              </div>
            )}
          </div>
          {activity ? (
            <button
              type="button"
              disabled={stopping || activity === "Refreshing folders…"}
              onClick={() => void stop()}
            >
              {stopping ? "Stopping…" : "Stop"}
            </button>
          ) : (
            <button type="button" onClick={dismiss}>
              Close
            </button>
          )}
        </header>
        {activity ? (
          <div className="albumNotice" role="status">
            <strong>{stopping ? "Stopping…" : (progress?.phase ?? activity)}</strong>
            <progress
              max={progress?.total || 1}
              value={progress?.total ? progress.current : undefined}
            />
            {progress && (
              <span>
                {progress.total
                  ? progress.current + " of " + progress.total + " · " + progress.path
                  : progress.current + " files found"}
              </span>
            )}
          </div>
        ) : error ? (
          <div className="albumNotice" role="alert">
            {error}
          </div>
        ) : (
          <div className="albumBody">
            <div className="albumTools">
              <strong>
                {selected.size} of {ready.length} selected
              </strong>
              <button
                type="button"
                disabled={!ready.length}
                onClick={() => setSelected(new Set(ready.map((row) => row.id)))}
              >
                Select all
              </button>
              <button
                type="button"
                disabled={!selected.size}
                onClick={() => setSelected(new Set())}
              >
                Clear
              </button>
              {skipped > 0 && (
                <label>
                  <input
                    type="checkbox"
                    checked={showSkipped}
                    disabled={!ready.length}
                    onChange={(e) => setShowSkipped(e.target.checked)}
                  />{" "}
                  Show skipped ({skipped})
                </label>
              )}
            </div>
            <div className="albumList">
              {!rows.length && (
                <div className="albumNotice">
                  {device ? "No pending folders." : "No albums found in this library."}
                </div>
              )}
              {rows.map((row) =>
                row.blocked && !showSkipped ? null : (
                  <label key={row.id} className="albumRow">
                    <input
                      type="checkbox"
                      disabled={!!row.blocked}
                      checked={selected.has(row.id)}
                      onChange={() =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (next.has(row.id)) next.delete(row.id);
                          else next.add(row.id);
                          return next;
                        })
                      }
                    />
                    <span>{row.from === "." ? "Loose tracks" : row.from}</span>
                    <span aria-hidden="true">{row.blocked ? "" : "→"}</span>
                    {row.blocked ? (
                      <span className="albumSkipped">{row.blocked}</span>
                    ) : (
                      <span>
                        {row.to}
                        <small>{row.reason}</small>
                      </span>
                    )}
                    <span>
                      {row.tracks} {row.tracks === 1 ? "track" : "tracks"}
                    </span>
                  </label>
                ),
              )}
            </div>
          </div>
        )}
        <footer className="reviewFooter">
          <span>
            {device
              ? "RockSync reads each player copy to verify it before moving. Review other files leaves pending albums in place."
              : "Moves whole folders, including artwork and other files. Tags stay intact. External playlists may need updating. Review player moves separately."}
          </span>
          {device && !activity && (
            <button type="button" onClick={reviewOther}>
              Review other files
            </button>
          )}
          {!activity && !error && ready.length > 0 && (
            <button
              type="button"
              className="syncButton"
              disabled={!selected.size}
              onClick={() => void apply()}
            >
              {device ? "Apply to device" : "Move in library"} ({selected.size})
            </button>
          )}
        </footer>
      </section>
    </Modal>
  );
}
