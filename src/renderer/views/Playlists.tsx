import Player, { type PlayerHandle } from "../components/Player";
import PlaylistDevices from "../components/PlaylistDevices";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MusicPage, Track, Playlist, PlaylistEntry, PlaylistEdit } from "../../shared/music";
import type { AppSnapshot, ScanResult } from "../../shared/types";
import { clock, compare, moveRows, shuffled, fields, type SortField } from "../playlist-order";
import TrackTable, { labels } from "../components/TrackTable";
import Modal from "../components/Modal";
import Splitter from "../components/Splitter";
import "../styles/playlists.css";

type Prompt = "New" | "New from selection" | "Rename" | "Duplicate" | "Delete";
const api = window.rocksync;
const indices = (set: Set<number>) => [...set].sort((a, b) => a - b);
function group(track: Track, by: string) {
  if (by === "Artists") return track.artist || "Unknown artist";
  if (by === "Albums")
    return [track.albumArtist || track.artist, track.album || "Unknown album"]
      .filter(Boolean)
      .join(" — ");
  return track.relativePath.split("/").slice(0, -1).join("/");
}
function useTracks(generation: string) {
  const [tracks, set] = useState<Track[]>([]);
  const [progress, report] = useState<MusicPage>();
  const [error, fail] = useState("");
  useEffect(() => {
    if (!generation) return;
    let alive = true;
    let timer: number;
    const rows: Track[] = [];
    async function read() {
      try {
        let value: MusicPage;
        do {
          value = await api.musicPage(generation, rows.length);
          if (!alive) return;
          rows.push(...value.rows);
        } while (rows.length < value.indexed);
        set(rows.slice());
        report(value);
        if (value.state === "indexing") timer = window.setTimeout(read, 400);
      } catch {
        if (alive) fail("Library unavailable. Scan again.");
      }
    }
    void read();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [generation]);
  return { tracks, progress, error };
}

export default function Playlists({
  snapshot,
  device,
  locate,
  onEdit,
}: {
  onEdit: () => void;
  snapshot: AppSnapshot;
  device?: ScanResult;
  locate: (name: string) => void;
}) {
  const player = useRef<PlayerHandle>(null);
  const generation = snapshot.scan?.generationId ?? "";
  const { tracks, progress, error } = useTracks(generation);
  const [lists, update] = useState<Playlist[]>([]);
  const [current, change] = useState(() => localStorage.getItem("rocksync.lastPlaylist") ?? "");
  const [query, search] = useState("");
  const [matches, found] = useState<number[]>();
  const [browse, mode] = useState("Tracks");
  const [scope, filter] = useState("");
  const [field, sort] = useState<SortField>();
  const [descending, reverse] = useState(false);
  const [selection, setSelection] = useState(new Set<string>());
  const [right, select] = useState(new Set<number>());
  const [devices, configure] = useState(false);
  const [prompt, ask] = useState<Prompt>();
  const [message, notify] = useState("");
  const [context, menu] = useState<{ x: number; y: number; editor: boolean }>();
  const [inspect, details] = useState<Track>();
  const [past, undo] = useState<PlaylistEntry[][]>([]);
  const [future, redo] = useState<PlaylistEntry[][]>([]);
  const drag = useRef<{ entries?: PlaylistEntry[]; indices?: Set<number> } | undefined>(undefined);
  const playlist = lists.find((item) => item.id === current) ?? lists[0];
  const entries = playlist?.entries ?? [];
  const lookup = useMemo(() => new Map(tracks.map((t) => [t.relativePath, t])), [tracks]);
  const available = useMemo(
    () => new Set(device?.entries.filter((e) => e.kind === "file").map((e) => e.relativePath)),
    [device],
  );
  const inventory = useMemo(
    () =>
      new Set(snapshot.scan?.entries.filter((e) => e.kind === "file").map((e) => e.relativePath)),
    [snapshot.scan],
  );
  function fail(e: unknown) {
    notify(e instanceof Error ? e.message : "Unable to save playlist.");
  }
  useEffect(() => {
    if (snapshot.library) void api.playlists().then(update, fail);
  }, [snapshot.library]);
  useEffect(() => {
    if (!query.trim() || !generation) {
      found(undefined);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void api.searchMusic(generation, query).then((ids) => {
        if (alive) found(ids);
      }, fail);
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, generation, tracks]);
  const groups = useMemo(() => {
    const names = new Set<string>();
    if (browse !== "Tracks")
      for (const track of tracks) {
        let value = group(track, browse);
        while (value && !names.has(value)) {
          names.add(value);
          if (browse !== "Folders") break;
          value = value.substring(0, value.lastIndexOf("/"));
        }
      }
    return [...names].sort();
  }, [tracks, browse]);
  const results = useMemo(() => {
    let rows = matches ? matches.map((i) => tracks[i]).filter(Boolean) : tracks;
    if (scope)
      rows = rows.filter((t) =>
        browse === "Folders" ? t.relativePath.startsWith(scope + "/") : group(t, browse) === scope,
      );
    return field ? rows.slice().sort((a, b) => compare(field, a, b) * (descending ? -1 : 1)) : rows;
  }, [matches, tracks, scope, browse, field, descending]);
  const left = useMemo(() => {
    const set = new Set<number>();
    if (selection.size)
      results.forEach((track, i) => {
        if (selection.has(track.relativePath)) set.add(i);
      });
    return set;
  }, [selection, results]);
  function pick(ids: Set<number>) {
    setSelection(new Set([...ids].flatMap((i) => (results[i] ? [results[i].relativePath] : []))));
  }
  useEffect(() => {
    setSelection(new Set());
    menu(undefined);
  }, [query, scope, browse]);
  const selected = (set = left) =>
    indices(set).flatMap((i) => (results[i] ? [{ path: results[i].relativePath }] : []));
  const first = results[left.values().next().value ?? -1];
  function focus(id: string) {
    change(id);
    localStorage.setItem("rocksync.lastPlaylist", id);
    select(new Set());
    undo([]);
    redo([]);
  }
  async function save(command: PlaylistEdit, history?: "edit" | "undo" | "redo") {
    try {
      const id = await api.editPlaylist(generation, command);
      onEdit();
      update(await api.playlists());
      notify("");
      ask(undefined);
      if (!history) focus(id);
      else {
        select(new Set());
        undo(history === "undo" ? past.slice(0, -1) : [...past.slice(-19), entries]);
        redo(
          history === "undo" ? [...future, entries] : history === "redo" ? future.slice(0, -1) : [],
        );
      }
    } catch (e) {
      fail(e);
    }
  }
  function edit(next: PlaylistEntry[], action: "edit" | "undo" | "redo" = "edit") {
    if (playlist) void save({ kind: "save", playlist: { ...playlist, entries: next } }, action);
  }
  function add(items: PlaylistEntry[], at = entries.length) {
    if (!playlist) return ask("New from selection");
    edit([...entries.slice(0, at), ...items, ...entries.slice(at)]);
  }
  function confirm(name: string) {
    if (prompt === "Delete")
      return void save({ kind: "delete", id: playlist.id, modified: playlist.modified });
    const next =
      prompt === "Rename"
        ? playlist
        : prompt === "Duplicate"
          ? { ...playlist, id: "" }
          : { id: "", modified: 0, entries: prompt === "New" ? [] : selected() };
    void save({
      kind: "save",
      playlist: { ...next, name },
      duplicateOf: prompt === "Duplicate" ? playlist.id : undefined,
    });
  }
  function remove() {
    if (right.size) edit(entries.filter((_, i) => !right.has(i)));
  }
  function showMenu(x: number, y: number, editor = false) {
    menu({ x: Math.min(x, innerWidth - 205), y: Math.min(y, innerHeight - 215), editor });
  }
  const playable = entries.flatMap((e) => {
    const t = lookup.get(e.path ?? "");
    return t ? [t] : [];
  });
  const unresolved = entries.filter((e) => !e.path || !inventory.has(e.path)).length;
  async function exchange(value: string) {
    try {
      const [action, id] = value.split(":");
      const volume = snapshot.volumes.find(
        (v) => v.volumeIdentity === snapshot.deviceProfiles.find((p) => p.id === id)?.volumeId,
      );
      const imported = await api.exchangePlaylist(
        generation,
        action === "import"
          ? { kind: "import", profile: id, volume: volume?.id }
          : { kind: "export", profile: id, id: playlist.id, modified: playlist.modified },
      );
      if (imported) {
        update(await api.playlists());
        focus(imported);
      }
      notify("");
    } catch (error) {
      fail(error);
    }
  }
  const duration = entries.reduce((sum, e) => sum + (lookup.get(e.path ?? "")?.duration ?? 0), 0);
  const incomplete = entries.some((e) => !lookup.get(e.path ?? "")?.duration);
  return (
    <>
      <section
        className="workbench playlists"
        aria-label="Playlists"
        onDragEnd={() => (drag.current = undefined)}
        onKeyDown={(e) => {
          if (e.target instanceof HTMLInputElement) return;
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
            e.preventDefault();
            if (e.shiftKey && future.length) edit(future.at(-1)!, "redo");
            else if (!e.shiftKey && past.length) edit(past.at(-1)!, "undo");
          }
        }}
      >
        <section className="pane libraryPane">
          <header className="paneHeader">
            <h1>Music library</h1>
            <span className="paneStats">{results.length.toLocaleString()} tracks</span>
          </header>
          <div className="paneTools">
            <select
              aria-label="Browse"
              value={browse}
              onChange={(e) => {
                mode(e.target.value);
                filter("");
              }}
            >
              {["Tracks", "Artists", "Albums", "Folders"].map((label) => (
                <option key={label}>{label}</option>
              ))}
            </select>
            <input
              type="search"
              placeholder="Search music"
              aria-label="Search music"
              maxLength={256}
              value={query}
              onChange={(e) => {
                search(e.target.value);
                sort(undefined);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  pick(new Set([0]));
                  document.querySelector<HTMLElement>(".trackTable")?.focus();
                }
              }}
            />
            <button
              onClick={() => {
                search("");
                filter("");
                mode("Tracks");
                sort(undefined);
              }}
            >
              Clear
            </button>
          </div>
          {browse !== "Tracks" && (
            <div className="paneTools">
              <select
                className="groupChoice"
                aria-label={browse}
                value={scope}
                onChange={(e) => filter(e.target.value)}
              >
                <option value="">All {browse.toLowerCase()}</option>
                {groups.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
              <button
                disabled={!results.length || !playlist}
                onClick={() => add(results.map((t) => ({ path: t.relativePath })))}
              >
                Add all
              </button>
            </div>
          )}
          <div className="trackHost">
            <TrackTable
              name="Library tracks"
              count={results.length}
              row={(i) => ({ track: results[i], label: results[i].relativePath })}
              selection={left}
              select={pick}
              sort={(key) => {
                sort(key);
                reverse(key === field && !descending);
              }}
              menu={showMenu}
              activate={(i) => player.current?.play([results[i]])}
              drag={(set) => (drag.current = { entries: selected(set) })}
            />
          </div>
          <div className="trackTools">
            {progress?.state === "indexing" ? (
              <>
                <span>
                  Indexing {progress.indexed} / {progress.total}
                </span>
                <button onClick={() => void api.stopIndex(generation)}>Stop</button>
              </>
            ) : (
              <span>
                {!generation
                  ? "Scan a library to begin"
                  : error ||
                    (progress?.state === "stopped"
                      ? "Stopped · Scan to resume"
                      : progress?.state === "unavailable"
                        ? "Index unavailable"
                        : left.size + " selected")}
              </span>
            )}
            <button disabled={!first} onClick={() => details(first)}>
              Details…
            </button>
            <button disabled={!first} onClick={() => add(selected())}>
              {playlist ? "Add to playlist" : "New playlist…"}
            </button>
          </div>
        </section>
        <Splitter />
        <section className="pane devicePaneWrap">
          <header className="paneHeader">
            <h1>Playlists</h1>
            <span className="paneStats">
              {entries.length} tracks ·{" "}
              {duration ? clock(duration) + (incomplete ? " + unknown" : "") : "—"}
            </span>
          </header>
          <div className="paneTools">
            <select
              className="groupChoice"
              aria-label="Current playlist"
              value={playlist?.id ?? ""}
              onChange={(e) => focus(e.target.value)}
            >
              {!lists.length && <option value="">No playlists</option>}
              {lists.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button disabled={!snapshot.library} onClick={() => configure(true)}>
              Devices…
            </button>
            <button disabled={!generation} onClick={() => ask("New")}>
              New…
            </button>
            <select
              aria-label="Playlist actions"
              disabled={!generation}
              value=""
              onChange={(e) => {
                const value = e.target.value;
                if (value.startsWith("import") || value.startsWith("export")) void exchange(value);
                else ask(value as Prompt);
              }}
            >
              <option value="" disabled>
                Playlist…
              </option>
              {["Rename", "Duplicate", "Delete"].map((action) => (
                <option key={action} disabled={!playlist}>
                  {action}
                </option>
              ))}
              <optgroup label="Import">
                <option value="import">From computer…</option>
                {snapshot.deviceProfiles.map((p) => (
                  <option
                    key={p.id}
                    value={"import:" + p.id}
                    disabled={!snapshot.volumes.some((v) => v.volumeIdentity === p.volumeId)}
                  >
                    From {p.label}…
                  </option>
                ))}
              </optgroup>
              <optgroup disabled={!playlist} label="Export to computer">
                <option value="export">Desktop M3U8…</option>
                {snapshot.deviceProfiles.map((p) => (
                  <option key={p.id} value={"export:" + p.id}>
                    Rockbox for {p.label}…
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          <div className="trackHost">
            <TrackTable
              name="Playlist tracks"
              count={entries.length}
              row={(i) => {
                const e = entries[i];
                const path = e.path ?? "";
                return {
                  track: lookup.get(path),
                  label: inventory.has(path) ? path : "Unresolved · " + (path || e.unmatched),
                  device: !inventory.has(path)
                    ? "Unresolved"
                    : !device
                      ? "Offline"
                      : available.has(path)
                        ? "Present"
                        : device.complete
                          ? "Missing"
                          : "Unknown",
                };
              }}
              selection={right}
              select={select}
              remove={remove}
              menu={(x, y) => showMenu(x, y, true)}
              activate={(i) => {
                if (lookup.has(entries[i].path ?? ""))
                  player.current?.play(
                    playable,
                    entries.slice(0, i).filter((e) => lookup.has(e.path ?? "")).length,
                  );
              }}
              drag={(set) => (drag.current = { indices: set })}
              drop={(before) => {
                const value = drag.current;
                drag.current = undefined;
                if (value?.indices) edit(moveRows(entries, value.indices, before));
                else if (value?.entries) add(value.entries, before);
              }}
            />
          </div>
          {unresolved > 0 && (
            <div className="trackTools">
              <span>{unresolved} unresolved · select a missing entry and its library track</span>
              <button
                disabled={
                  !first || right.size !== 1 || inventory.has(entries[[...right][0]]?.path ?? "")
                }
                onClick={() =>
                  edit(
                    entries.map((entry, i) =>
                      right.has(i) ? { path: first.relativePath } : entry,
                    ),
                  )
                }
              >
                Relink
              </button>
            </div>
          )}
          <div className="trackTools">
            <button disabled={!past.length} onClick={() => edit(past.at(-1)!, "undo")}>
              Undo
            </button>
            <button disabled={!future.length} onClick={() => edit(future.at(-1)!, "redo")}>
              Redo
            </button>
            <select
              aria-label="Sort playlist"
              disabled={!entries.length}
              value=""
              onChange={(e) =>
                edit(
                  entries
                    .slice()
                    .sort((a, b) =>
                      compare(
                        e.target.value as SortField,
                        lookup.get(a.path ?? ""),
                        lookup.get(b.path ?? ""),
                      ),
                    ),
                )
              }
            >
              <option value="" disabled>
                Sort by…
              </option>
              {fields.map((f) => (
                <option value={f} key={f}>
                  {labels[f]}
                </option>
              ))}
            </select>
            <button disabled={entries.length < 2} onClick={() => edit(shuffled(entries))}>
              Shuffle
            </button>
            <button disabled={!right.size} onClick={remove}>
              Remove
            </button>
          </div>
        </section>
      </section>
      <Player ref={player} generation={generation} tracks={playable} preview={first} />
      {devices && (
        <PlaylistDevices
          snapshot={snapshot}
          playlist={playlist}
          close={() => {
            configure(false);
            onEdit();
          }}
        />
      )}
      {message && (
        <div className="trackTools blocked" role="alert">
          {message}
          <button onClick={() => notify("")}>Dismiss</button>
        </div>
      )}
      {context && (
        <div
          className="trackBackdrop"
          onClick={() => menu(undefined)}
          onKeyDown={(e) => {
            if (e.key === "Escape") menu(undefined);
          }}
        >
          <div role="menu" className="trackMenu" style={{ left: context.x, top: context.y }}>
            {context.editor ? (
              <>
                <button onClick={remove}>Remove from playlist</button>
                <button onClick={() => edit(moveRows(entries, right, 0))}>Move to start</button>
                <button onClick={() => edit(moveRows(entries, right, entries.length))}>
                  Move to end
                </button>
              </>
            ) : (
              <>
                <button disabled={!playlist} onClick={() => add(selected())}>
                  Add to current playlist
                </button>
                <button onClick={() => ask("New from selection")}>Add to new playlist…</button>
                <button onClick={() => details(first)}>Track details…</button>
                <button disabled={!first} onClick={() => locate(first.relativePath)}>
                  Locate in library tree
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {inspect && (
        <Modal titleId="details" onDismiss={() => details(undefined)}>
          <section>
            <header className="reviewHeader">
              <h2 id="details">Track details</h2>
            </header>
            <dl className="trackDetails">
              {fields.map((key) => (
                <div key={key}>
                  <dt>{labels[key]}</dt>
                  <dd>{key === "duration" ? clock(inspect.duration) : inspect[key] || "—"}</dd>
                </div>
              ))}
            </dl>
            <p className="reviewFooter">
              {inspect.status === "unreadable"
                ? "Could not read tags"
                : inspect.missing.length
                  ? "Missing tags · " + inspect.missing.join(", ")
                  : "Indexed"}
              <button onClick={() => details(undefined)}>Close</button>
            </p>
          </section>
        </Modal>
      )}
      {prompt && (
        <Modal titleId="playlistPrompt" onDismiss={() => ask(undefined)}>
          <section>
            <header className="reviewHeader">
              <h2 id="playlistPrompt">{prompt} playlist</h2>
            </header>
            {message && <p className="reviewFooter blocked">{message}</p>}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                confirm(String(new FormData(e.currentTarget).get("name") ?? "").trim());
              }}
            >
              <div className="reviewFooter">
                {prompt === "Delete" ? (
                  <p>
                    Delete “{playlist.name}” from RockSync? Audio files and device copies will stay
                    in place.
                  </p>
                ) : (
                  <input
                    aria-label="Playlist name"
                    name="name"
                    required
                    pattern=".*\S.*"
                    maxLength={120}
                    defaultValue={
                      prompt === "Rename"
                        ? playlist.name
                        : prompt === "Duplicate"
                          ? playlist.name + " copy"
                          : ""
                    }
                  />
                )}
              </div>
              <footer className="reviewFooter">
                <button type="button" onClick={() => ask(undefined)}>
                  Cancel
                </button>
                <button className={prompt === "Delete" ? "destructiveButton" : "syncButton"}>
                  {prompt === "Delete" ? "Delete" : "Save"}
                </button>
              </footer>
            </form>
          </section>
        </Modal>
      )}
    </>
  );
}
