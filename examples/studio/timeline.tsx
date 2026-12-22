import { useRef, useEffect } from "react";
import { Type, Film as Reel, Music } from "lucide-react";
import {
  type Film,
  type Player,
  lengthOf,
  timeline,
  time,
  waveform,
} from "./film";
export function Thumb({ player, id }: { player: Player | null; id: string }) {
  const m = player?.media.get(id);
  if (!m) return null;
  if (m.el instanceof HTMLAudioElement) return <Music />;
  if (m.el instanceof HTMLVideoElement)
    return <video muted src={m.url} preload="metadata" />;
  return <img src={m.url} draggable={false} />;
}
type Props = {
  f: Film;
  player: Player | null;
  t: number;
  zoom: number;
  id: string;
  seek: (n: number) => void;
  select: (id: string) => void;
  move: (a: number, b: number) => void;
};
export function Timeline({
  f,
  t,
  zoom,
  id,
  player,
  seek,
  select,
  move,
}: Props) {
  const spans = timeline(f),
    duration = spans.at(-1)?.end || 0,
    track = f.assets.find((a) => a.id === f.music);
  const pct = (n: number) => (100 * n) / (duration || 1) + "%";
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroll.current!;
    const x = (t / (duration || 1)) * el.scrollWidth;
    if (x > el.scrollLeft + el.clientWidth || x < el.scrollLeft)
      el.scrollLeft = x;
  }, [t]);
  function pointer(e: React.PointerEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    seek((duration * (e.clientX - r.left)) / r.width);
  }
  return (
    <div className="tracks">
      <div className="trackLabels">
        <Type />
        <Reel />
        <Music />
      </div>
      <div className="scroll fill" ref={scroll}>
        <div className="rail" style={{ width: zoom * 100 + "%" }}>
          <div
            className="ruler"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              pointer(e);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 1) pointer(e);
            }}
          >
            {Array.from({ length: Math.ceil(10 * zoom) }, (_, i) => (
              <span key={i}>
                {time((i * duration) / Math.ceil(10 * zoom)).slice(0, 5)}
              </span>
            ))}
          </div>
          <div className="subtitleRow">
            {f.captions.map((s) => (
              <button
                key={s.id}
                className={id === s.id ? "on" : ""}
                style={{ left: pct(s.start), width: pct(s.end - s.start) }}
                onClick={() => {
                  select(s.id);
                  seek(s.start + 0.03);
                }}
              >
                {s.text}
              </button>
            ))}
          </div>
          <div className="clipRow">
            {spans.map(({ start, c }, i) => (
              <button
                key={c.id}
                draggable
                style={{ width: pct(lengthOf(c)) }}
                className={id === c.id ? "on" : ""}
                onDragStart={(e) =>
                  e.dataTransfer.setData("application/positron-clip", String(i))
                }
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  const n = e.dataTransfer.getData("application/positron-clip");
                  if (n) move(+n, i);
                }}
                onClick={(e) => {
                  select(c.id);
                  const rect = e.currentTarget.getBoundingClientRect();
                  seek(
                    start +
                      (lengthOf(c) * (e.clientX - rect.left)) / rect.width,
                  );
                }}
              >
                {Array.from({ length: 7 }, (_, k) => (
                  <div key={k}>
                    <Thumb player={player} id={c.asset} />
                  </div>
                ))}
                <span>
                  {f.assets.find((a) => a.id === c.asset)?.name}　
                  {lengthOf(c).toFixed(1)}s
                </span>
              </button>
            ))}
          </div>
          <div className="audioRow">
            {track && (
              <button
                style={{ left: pct(f.musicStart), width: pct(track.duration) }}
                className={id === "music" ? "on" : ""}
                onClick={() => select("music")}
              >
                {track.name}
                {(track.name === "潮汐 · 原创配乐" ||
                  track.name === "Tide · Ambient Score") && (
                  <div className="wave">
                    {waveform.map((v, i) => (
                      <i key={i} style={{ height: v * 100 + "%" }} />
                    ))}
                  </div>
                )}
              </button>
            )}
          </div>
          <span className="head" style={{ left: pct(t) }} />
        </div>
      </div>
    </div>
  );
}
export function Range({
  label,
  value,
  min,
  max,
  step = 1,
  change,
  unit = "",
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  change: (n: number) => void;
  unit?: string;
}) {
  return (
    <label>
      <span className="line">
        {label}
        <span className="fill" />
        <output>
          {Number(value.toFixed(2))}
          {unit}
        </output>
      </span>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => change(+e.target.value)}
      />
    </label>
  );
}
