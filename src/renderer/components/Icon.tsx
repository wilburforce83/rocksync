// Original small line symbols. Core commands also have visible text or a native label.
const paths = {
  play: "M5 3L16 10 5 17Z",
  pause: "M7 4v12M13 4v12",
  stop: "M4 4h12v12H4Z",
  previousTrack: "M4 4v12M16 4 7 10l9 6Z",
  nextTrack: "M16 4v12M4 4l9 6-9 6Z",
  warning: "M10 2 19 18H1ZM10 7v5M10 14v1",
  open: "M2 14V3.5h5L9 6h8v2M2 16l2.5-7H19l-2.5 7H2Z",
  scan: "M16.5 8A6.6 6.6 0 1 0 16 13M16.5 3.5V8H12",
  settings:
    "M2 6h3m4 0h9M2 14h9m4 0h3M5 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M11 14a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  help: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM7.8 7.4a2.4 2.4 0 1 1 4.2 1.6c-.8.8-2 1-2 2.5M10 14.4v.1",
  search: "M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 1 1 11 0ZM12 12l5.5 5.5",
  device: "M2 12l2-8h12l2 8v4H2ZM2 12h16M14 14h1",
  folder: "M1.5 16V4h6L10 6.5h8.5V16Z",
  file: "M4 2h8l4 4v12H4ZM11 2v5h5",
  expand: "m5 7 5-5 5 5M5 13l5 5 5-5",
  collapse: "m5 3 5 5 5-5M5 17l5-5 5 5",
  remove: "M3 5h14M8 5V3h4v2M5 5l1 12h8l1-12M8.5 8v6m3-6v6",
  next: "m7 4 6 6-6 6",
  up: "m4 13 6-6 6 6",
  down: "m4 7 6 6 6-6",
};

export default function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      className={"icon icon-" + name}
      viewBox="0 0 20 20"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
