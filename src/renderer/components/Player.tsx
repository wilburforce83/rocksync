import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { Track } from "../../shared/music";
import { clock, shuffled } from "../playlist-order";
import Icon from "./Icon";

export interface PlayerHandle {
  play: (tracks: Track[], position?: number) => void;
}
interface Props {
  ref: Ref<PlayerHandle>;
  generation: string;
  tracks: Track[];
  preview?: Track;
}
export default function Player({ ref, generation, tracks, preview }: Props) {
  const audio = useRef<HTMLAudioElement>(null);
  const request = useRef(0);
  const [queue, replace] = useState<Track[]>([]);
  const [position, go] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, report] = useState("");
  const [elapsed, time] = useState(0);
  const [total, duration] = useState(0);
  const [shuffle, mix] = useState(false);
  const [repeat, loop] = useState(false);
  const [volume, adjust] = useState(0.65);
  const track = queue[position];
  function failed() {
    setPlaying(false);
    report("Cannot play this track. Check the format, file and library connection.");
  }
  function stop() {
    request.current++;
    const element = audio.current!;
    element.pause();
    element.removeAttribute("src");
    element.load();
    time(0);
    duration(0);
    setPlaying(false);
    report("");
    void window.rocksync.audition(generation).catch(() => {});
  }
  function start(items: Track[], i = 0) {
    if (!items[i]) return;
    stop();
    const id = request.current;
    replace(items);
    go(i);
    void window.rocksync
      .audition(generation, items[i].relativePath)
      .then(async (url) => {
        if (id !== request.current || !url || !audio.current) return;
        const element = audio.current;
        element.volume = volume;
        element.src = url;
        await element.play();
      })
      .catch(() => {
        if (id === request.current) failed();
      });
  }
  function play(items: Track[], i = 0) {
    if (!items[i]) return;
    if (shuffle) start([items[i], ...shuffled(items.filter((_, j) => i !== j))]);
    else start(items, i);
  }
  useImperativeHandle(ref, () => ({ play }));
  function step(delta: number, ended = false) {
    if (!queue.length) return;
    let next = position + delta;
    if (next >= queue.length || next < 0) {
      if (ended && !repeat) {
        stop();
        go(0);
        return;
      }
      next = next < 0 ? queue.length - 1 : 0;
    }
    start(queue, next);
  }
  function toggle() {
    const el = audio.current!;
    if (playing) el.pause();
    else if (el.hasAttribute("src") && !error) void el.play().catch(failed);
    else if (track) start(queue, position);
    else if (preview) play([preview]);
    else play(tracks);
  }
  useEffect(() => {
    const el = audio.current!;
    return () => {
      request.current++;
      el.pause();
      el.removeAttribute("src");
      el.load();
      void window.rocksync.audition(generation).catch(() => {});
    };
  }, [generation]);
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        document.querySelector("dialog[open]") ||
        (event.target instanceof Element && event.target.closest("input,select,button"))
      )
        return;
      if (event.key === " " || event.key === "MediaPlayPause") toggle();
      else if (event.key === "MediaTrackPrevious" || (event.altKey && event.key === "ArrowLeft"))
        step(-1);
      else if (event.key === "MediaTrackNext" || (event.altKey && event.key === "ArrowRight"))
        step(1);
      else if (event.key === "MediaStop" || event.key === "Escape") stop();
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  return (
    <section className="trackTools playerBar" aria-label="Local playback">
      <audio
        ref={audio}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={() => {
          if (audio.current?.hasAttribute("src")) failed();
        }}
        onTimeUpdate={(e) => time(e.currentTarget.currentTime)}
        onDurationChange={(e) =>
          duration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)
        }
        onEnded={() => step(1, true)}
      />
      <div className="toolbarActions">
        <button
          title="Previous (Alt + Left)"
          aria-label="Previous"
          disabled={!track}
          onClick={() => step(-1)}
        >
          <Icon name="previousTrack" />
        </button>
        <button
          title="Play or pause (Space)"
          aria-label={playing ? "Pause" : "Play"}
          disabled={!track && !preview && !tracks.length}
          onClick={toggle}
        >
          <Icon name={playing ? "pause" : "play"} />
        </button>
        <button title="Stop (Esc)" aria-label="Stop" disabled={!track} onClick={stop}>
          <Icon name="stop" />
        </button>
        <button
          title="Next (Alt + Right)"
          aria-label="Next"
          disabled={!track}
          onClick={() => step(1)}
        >
          <Icon name="nextTrack" />
        </button>
      </div>
      <button disabled={!tracks.length} onClick={() => play(shuffle ? shuffled(tracks) : tracks)}>
        Play playlist
      </button>
      <span className={error ? "blocked" : "nowPlaying"} title={error || track?.relativePath}>
        {error ||
          (track
            ? [track.title, track.artist].filter(Boolean).join(" · ")
            : "Double-click a track to listen")}
      </span>
      <label>
        {clock(elapsed)}{" "}
        <input
          type="range"
          aria-label="Seek"
          min={0}
          max={total}
          disabled={!total}
          step={0.1}
          value={Math.min(elapsed, total)}
          onChange={(e) => (audio.current!.currentTime = Number(e.target.value))}
        />{" "}
        {clock(total)}
      </label>
      <label>
        Volume{" "}
        <input
          type="range"
          aria-label="Volume"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => {
            audio.current!.volume = Number(e.target.value);
            adjust(audio.current!.volume);
          }}
        />
      </label>
      <button
        aria-pressed={shuffle}
        onClick={() => {
          mix(!shuffle);
          if (!shuffle && track)
            replace([...queue.slice(0, position + 1), ...shuffled(queue.slice(position + 1))]);
        }}
      >
        Shuffle
      </button>
      <button aria-pressed={repeat} onClick={() => loop(!repeat)}>
        Repeat
      </button>
    </section>
  );
}
