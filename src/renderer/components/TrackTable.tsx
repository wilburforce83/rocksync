import { useState, useRef, useLayoutEffect } from "react";
import type { Track } from "../../shared/music";
import { clock, fields, type SortField } from "../playlist-order";
type Column = SortField | "position" | "device";
export const labels: Record<Column, string> = {
  position: "#",
  title: "Title",
  artist: "Artist",
  album: "Album",
  duration: "Time",
  format: "Format",
  device: "Device",
  year: "Year",
  genre: "Genre",
  albumArtist: "Album artist",
  disc: "Disc",
  track: "Track",
  relativePath: "File",
};
const widths: Partial<Record<Column, number>> = {
  position: 40,
  title: 156,
  artist: 115,
  album: 122,
  duration: 57,
  format: 60,
  relativePath: 250,
};
const height = 26;
interface Props {
  name: string;
  count: number;
  row: (index: number) => { track?: Track; label: string; device?: string };
  selection: Set<number>;
  select: (next: Set<number>) => void;
  sort?: (column: SortField) => void;
  menu: (x: number, y: number) => void;
  activate: (index: number) => void;
  remove?: () => void;
  drag: (selected: Set<number>) => void;
  drop?: (before: number) => void;
}
export default function TrackTable({
  name,
  count,
  row,
  selection,
  select,
  sort,
  activate,
  menu,
  remove,
  drag,
  drop,
}: Props) {
  const [sizes, resize] = useState(widths);
  const [visible, show] = useState<Column[]>(
    sort
      ? ["title", "artist", "album", "duration", "format"]
      : ["position", "title", "artist", "album", "duration", "device"],
  );
  const columns: Column[] = sort ? [...fields] : ["position", ...fields, "device"];
  const [settings, configure] = useState(false);
  const [start, scroll] = useState(0);
  const [page, setPage] = useState(30);
  const pane = useRef<HTMLDivElement>(null);
  const anchor = useRef(0);
  const cursor = useRef(0);
  const width = visible.reduce((sum, key) => sum + (sizes[key] ?? 90), 0);
  useLayoutEffect(() => {
    const el = pane.current!;
    const watch = new ResizeObserver(() => setPage(Math.ceil(el.clientHeight / height) + 3));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  function choose(i: number, shift = false, toggle = false) {
    cursor.current = i;
    const next = toggle ? new Set(selection) : new Set<number>();
    if (shift) {
      const from = Math.min(anchor.current, count - 1);
      for (let n = Math.min(i, from); n <= Math.max(i, from); n++) next.add(n);
    } else {
      anchor.current = i;
      if (!next.delete(i)) next.add(i);
    }
    select(next);
  }
  return (
    <>
      <div
        className="trackTable"
        role="grid"
        aria-label={name}
        aria-multiselectable
        tabIndex={0}
        ref={pane}
        onScroll={(event) =>
          scroll(Math.max(0, Math.floor(event.currentTarget.scrollTop / height) - 1))
        }
        onKeyDown={(e) => {
          if (!count || e.target !== e.currentTarget) return;
          const i = Math.min(cursor.current, count - 1);
          const move = (
            {
              ArrowUp: i - 1,
              ArrowDown: i + 1,
              Home: 0,
              End: count - 1,
              PageUp: i - page + 3,
              PageDown: i + page - 3,
            } as Record<string, number>
          )[e.key];
          if (move !== undefined) {
            const to = Math.max(0, Math.min(count - 1, move));
            choose(to, e.shiftKey);
            const el = e.currentTarget;
            if (to * height < el.scrollTop) el.scrollTop = to * height;
            else if ((to + 2) * height > el.clientHeight + el.scrollTop)
              el.scrollTop = (to + 2) * height - el.clientHeight;
          } else if ((e.ctrlKey || e.metaKey) && e.key === "a")
            select(new Set(Array.from({ length: count }, (_, n) => n)));
          else if (e.key === "Delete" || e.key === "Backspace") remove?.();
          else if (e.key === "Enter") activate(i);
          else if (e.key === "F10" && e.shiftKey) {
            const r = e.currentTarget.getBoundingClientRect();
            if (!selection.has(i)) choose(i);
            menu(r.x + 30, r.y + 40);
          } else return;
          e.preventDefault();
        }}
        onDragOver={(e) => {
          if (drop) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          drop?.(count);
        }}
      >
        <div
          className="trackHead"
          role="row"
          style={{ minWidth: width }}
          onContextMenu={(e) => {
            e.preventDefault();
            configure(true);
          }}
        >
          {visible.map((key) => (
            <span role="columnheader" key={key} style={{ width: sizes[key] ?? 90 }}>
              <button tabIndex={sort ? 0 : -1} onClick={() => sort?.(key as SortField)}>
                {labels[key]}
              </button>
              <i
                title="Drag to resize"
                onPointerDown={(e) => {
                  const grip = e.currentTarget;
                  grip.setPointerCapture(e.pointerId);
                  const initial = sizes[key] ?? 90;
                  const x = e.clientX;
                  grip.onpointermove = (event) => {
                    if (grip.hasPointerCapture(event.pointerId))
                      resize({ ...sizes, [key]: Math.max(35, initial + event.clientX - x) });
                  };
                }}
              />
            </span>
          ))}
        </div>
        <div style={{ position: "relative", height: count * height, minWidth: width }}>
          {Array.from({ length: Math.max(0, Math.min(page, count - start)) }, (_, n) => {
            const i = start + n;
            const { track, label, device } = row(i);
            return (
              <div
                role="row"
                key={i}
                className="trackRow"
                style={{ top: i * height }}
                aria-selected={selection.has(i)}
                draggable
                onClick={(e) => {
                  pane.current?.focus({ preventScroll: true });
                  choose(i, e.shiftKey, e.ctrlKey || e.metaKey);
                }}
                onDoubleClick={() => activate(i)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (!selection.has(i)) choose(i);
                  menu(e.clientX, e.clientY);
                }}
                onDragStart={(e) => {
                  const set = selection.has(i) ? selection : new Set([i]);
                  select(set);
                  drag(set);
                  e.dataTransfer.setData("application/x-rocksync", "tracks");
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  drop?.(
                    i +
                      Number(e.clientY - e.currentTarget.getBoundingClientRect().top > height / 2),
                  );
                }}
              >
                {visible.map((key) => {
                  const text =
                    key === "position"
                      ? i + 1
                      : key === "device"
                        ? device
                        : key === "duration"
                          ? clock(track?.duration)
                          : key === "title"
                            ? track?.title || label
                            : track?.[key];
                  return (
                    <span
                      role="gridcell"
                      key={key}
                      title={key === "title" ? label : String(text ?? "")}
                      style={{ width: sizes[key] ?? 90 }}
                    >
                      {text || "—"}
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
        {!count && <p className="muted">No tracks</p>}
      </div>
      <button
        className="columnOptions"
        aria-label={name + " columns"}
        title="Choose columns"
        onClick={() => configure(!settings)}
      >
        ⋯
      </button>
      {settings && (
        <div className="columnChoices">
          {columns.map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={visible.includes(key)}
                disabled={key === "title"}
                onChange={() =>
                  show(visible.includes(key) ? visible.filter((c) => c !== key) : [...visible, key])
                }
              />
              {labels[key]}
            </label>
          ))}
          <button onClick={() => configure(false)}>Done</button>
        </div>
      )}
    </>
  );
}
