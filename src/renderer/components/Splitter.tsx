import { useLayoutEffect, useRef } from "react";

const storageKey = "rocksync.paneSplit";
const minimumWidth = 352;

export default function Splitter() {
  const ref = useRef<HTMLDivElement>(null);
  const preferred = useRef(50);
  function resize(percent?: number) {
    const divider = ref.current!;
    const host = divider.parentElement!;
    if (percent !== undefined) preferred.current = Math.min(80, Math.max(20, percent));
    const min = Math.min(50, Math.max(20, (100 * minimumWidth) / host.clientWidth));
    const width = Math.max(min, Math.min(100 - min, preferred.current));
    host.style.setProperty("--split", width + "%");
    divider.setAttribute("aria-valuemin", String(Math.round(min)));
    divider.setAttribute("aria-valuemax", String(Math.round(100 - min)));
    divider.setAttribute("aria-valuenow", String(Math.round(width)));
    return width;
  }
  function save(percent?: number) {
    preferred.current = resize(percent);
    localStorage.setItem(storageKey, String(preferred.current));
  }
  useLayoutEffect(() => {
    resize(Number(localStorage.getItem(storageKey)) || 50);
    const observer = new ResizeObserver(() => resize());
    observer.observe(ref.current!.parentElement!);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="paneSplitter"
      role="separator"
      tabIndex={0}
      aria-label="Resize library and device panes"
      aria-orientation="vertical"
      title="Drag to resize, double-click to centre"
      onDoubleClick={() => save(50)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
        resize((100 * (event.clientX - bounds.left)) / bounds.width);
      }}
      onLostPointerCapture={() => save()}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") save(resize() - 2);
        else if (event.key === "ArrowRight") save(resize() + 2);
        else if (event.key === "Home") save(0);
        else if (event.key === "End") save(100);
        else if (event.key === "Enter") save(50);
        else return;
        event.preventDefault();
      }}
    />
  );
}
