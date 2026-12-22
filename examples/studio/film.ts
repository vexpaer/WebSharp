import JSZip from "jszip";
import { uid } from "./common";
import { L } from "./i18n";
import { scene } from "./scenes";
export type Asset = {
  id: string;
  name: string;
  type: "video" | "image" | "audio";
  duration: number;
  file?: Blob;
  art?: number;
};
export type Clip = {
  id: string;
  asset: string;
  start: number;
  end: number;
  speed: number;
  volume: number;
  brightness: number;
  saturation: number;
  contrast: number;
  zoom: number;
  fade: number;
  fit: boolean;
};
export type Caption = {
  id: string;
  text: string;
  start: number;
  end: number;
  size: number;
  y: number;
  color: string;
};
export type Film = {
  title: string;
  ratio: string;
  assets: Asset[];
  clips: Clip[];
  captions: Caption[];
  music: string;
  volume: number;
  musicStart: number;
};
export const lengthOf = (c: Clip) => (c.end - c.start) / c.speed;
export function clip(a: Asset): Clip {
  return {
    id: uid(),
    asset: a.id,
    start: 0,
    end: a.type === "image" ? 4 : a.duration,
    speed: 1,
    volume: 1,
    brightness: 100,
    saturation: 100,
    contrast: 100,
    zoom: 1,
    fade: 0,
    fit: false,
  };
}
function tone() {
  const hz = 22050,
    n = hz * 12,
    b = new ArrayBuffer(44 + n * 2),
    v = new DataView(b);
  const str = (o: number, s: string) =>
    [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, n * 2 + 36, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, hz, true);
  v.setUint32(28, hz * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 2, true);
  const notes = [
    293.66, 440, 554.37, 659.25, 493.88, 369.99, 440, 554.37, 329.63, 493.88,
    659.25, 739.99, 440, 554.37, 369.99, 293.66,
  ];
  const levels: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / hz;
    let s = 0;
    for (
      let j = Math.max(0, Math.floor(t / 0.75) - 5);
      j <= Math.floor(t / 0.75);
      j++
    ) {
      const u = t - j * 0.75,
        w = 2 * Math.PI * notes[j] * u;
      s +=
        (Math.sin(w) + 0.38 * Math.sin(w * 2.001) + 0.3 * Math.sin(w / 2)) *
        Math.min(1, u * 90) *
        Math.exp(-1.7 * u);
    }
    const value = s * Math.min(1, 12 - t) * 6300;
    v.setInt16(44 + i * 2, value, true);
    const at = Math.floor((i / n) * 240);
    levels[at] = Math.max(levels[at] || 0, Math.abs(value) / 12000);
  }
  return { file: new Blob([b], { type: "audio/wav" }), levels };
}
const ambient = tone();
export const waveform = ambient.levels;
export const empty = (): Film => ({
  title: L("未命名影片", "Untitled Video"),
  assets: [],
  clips: [],
  music: "",
  musicStart: 0,
  volume: 0.45,
  captions: [],
  ratio: "16:9",
});
export function sample(): Film {
  const frames: Asset[] = [
    L("落日", "Sunset"),
    L("晨雾", "Morning Mist"),
    L("月升", "Moonrise"),
  ].map((name, art) => ({
    id: uid(),
    name,
    type: "image",
    art,
    duration: 60,
  }));
  const track: Asset = {
    id: uid(),
    name: L("潮汐 · 原创配乐", "Tide · Ambient Score"),
    duration: 12,
    type: "audio",
    file: ambient.file,
  };
  return {
    ...empty(),
    title: L("海岸十二秒", "Twelve Seconds at the Coast"),
    assets: [...frames, track],
    music: track.id,
    clips: frames.map((a) => ({ ...clip(a), fade: 0.28 })),
    captions: [
      L("落日入海", "Sunset into the sea"),
      L("雾在远山之间", "Mist across distant hills"),
      L("月光落在水面", "Moonlight on the water"),
    ].map((text, i) => ({
      id: uid(),
      text,
      start: i * 4 + 0.22,
      end: i * 4 + 3.7,
      size: 54,
      y: 78,
      color: "#ffffff",
    })),
  };
}
export const time = (n: number) =>
  [Math.floor(n / 60), Math.floor(n % 60), Math.floor((n * 100) % 100)]
    .map((v) => String(v).padStart(2, "0"))
    .join(":");
export type Media = {
  el: HTMLVideoElement | HTMLAudioElement | HTMLImageElement;
  url: string;
  source?: MediaElementAudioSourceNode;
  gain?: GainNode;
};
export async function getMedia(a: Asset): Promise<Media> {
  const url = a.file ? URL.createObjectURL(a.file) : scene(a.art ?? 0);
  const el = a.type === "image" ? new Image() : document.createElement(a.type);
  if (el instanceof HTMLImageElement) {
    el.src = url;
    await el.decode();
    if (!a.file) {
      const art = document.createElement("canvas");
      art.width = 1600;
      art.height = 900;
      art.getContext("2d")!.drawImage(el, 0, 0);
      el.src = art.toDataURL("image/png");
      await el.decode();
    }
  } else {
    el.preload = "auto";
    await new Promise<void>((resolve, reject) => {
      el.onloadeddata = () => resolve();
      el.onerror = () =>
        reject(Error(L("无法解码 ", "Could not decode ") + a.name));
      el.src = url;
    });
  }
  return { el, url };
}
export async function asset(file: File) {
  const type =
    file.type.startsWith("audio") || /\.(wav|mp3|m4a|aac|ogg)$/i.test(file.name)
      ? "audio"
      : file.type.startsWith("image") || /\.(png|jpe?g|webp)$/i.test(file.name)
        ? "image"
        : "video";
  const a: Asset = { id: uid(), name: file.name, type, duration: 60, file };
  const { el, url } = await getMedia(a);
  if (el instanceof HTMLMediaElement) {
    a.duration = el.duration;
    if (!Number.isFinite(a.duration)) {
      await new Promise<void>((resolve, reject) => {
        el.onseeked = () => resolve();
        el.currentTime = 1e9;
        setTimeout(
          () =>
            reject(
              Error(L("无法解析素材时长", "Could not determine media duration")),
            ),
          5000,
        );
      });
      a.duration = el.duration;
    }
  }
  URL.revokeObjectURL(url);
  if (!Number.isFinite(a.duration) || a.duration <= 0)
    throw Error(L("素材时长无效", "Invalid media duration"));
  return a;
}
export function timeline(f: Film) {
  let start = 0;
  return f.clips.map((c) => {
    const span = { c, start, end: start + lengthOf(c) };
    start = span.end;
    return span;
  });
}
export class Player {
  media = new Map<string, Media>();
  ctx?: AudioContext;
  output?: MediaStreamAudioDestinationNode;
  constructor(public canvas: HTMLCanvasElement) {}
  async sync(f: Film) {
    for (const [id, m] of this.media)
      if (!f.assets.some((a) => a.id === id)) {
        if (m.el instanceof HTMLMediaElement) m.el.pause();
        m.source?.disconnect();
        URL.revokeObjectURL(m.url);
        this.media.delete(id);
      }
    for (const a of f.assets)
      if (!this.media.has(a.id)) this.media.set(a.id, await getMedia(a));
  }
  async unlock() {
    this.ctx ??= new AudioContext();
    this.output ??= this.ctx.createMediaStreamDestination();
    await this.ctx.resume();
    for (const m of this.media.values())
      if (m.el instanceof HTMLMediaElement && !m.source) {
        m.source = this.ctx.createMediaElementSource(m.el);
        m.gain = this.ctx.createGain();
        m.source.connect(m.gain);
        m.gain.connect(this.ctx.destination);
        m.gain.connect(this.output);
      }
  }
  pause() {
    for (const { el } of this.media.values())
      if (el instanceof HTMLMediaElement) el.pause();
  }
  draw(f: Film, t: number, play: boolean) {
    const spans = timeline(f),
      span = spans.find((x) => t >= x.start && t < x.end) || spans.at(-1);
    const ctx = this.canvas.getContext("2d")!,
      { width: w, height: h } = this.canvas;
    const c = span?.c,
      m = c && this.media.get(c.asset);
    const local = t - (span?.start || 0);
    const fade = c?.fade
      ? Math.max(0, Math.min(1, local / c.fade, (lengthOf(c) - local) / c.fade))
      : 1;
    for (const [id, media] of this.media) {
      const el = media.el;
      if (!(el instanceof HTMLMediaElement)) continue;
      const music = id === f.music,
        at = music ? t - f.musicStart : c ? c.start + local * c.speed : 0;
      if ((!music && id !== c?.asset) || at < 0 || at >= el.duration) {
        if (!el.paused) el.pause();
        continue;
      }
      el.playbackRate = music ? 1 : c!.speed;
      if (media.gain)
        media.gain.gain.value = music ? f.volume : c!.volume * fade;
      if (Math.abs(el.currentTime - at) > (play ? 0.16 : 0.028) && !el.seeking)
        el.currentTime = at;
      if (play && el.paused) void el.play().catch(() => {});
      if (!play && !el.paused) el.pause();
    }
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    if (c && m && !(m.el instanceof HTMLAudioElement)) {
      const im = m.el,
        sourceW =
          im instanceof HTMLVideoElement ? im.videoWidth : im.naturalWidth,
        sourceH =
          im instanceof HTMLVideoElement ? im.videoHeight : im.naturalHeight;
      const k =
        (c.fit ? Math.min : Math.max)(w / sourceW, h / sourceH) *
        c.zoom *
        (f.assets.find((a) => a.id === c.asset)?.art !== undefined
          ? 1 + (0.08 * local) / lengthOf(c)
          : 1);
      ctx.save();
      ctx.globalAlpha = fade;
      if (c.brightness !== 100 || c.contrast !== 100 || c.saturation !== 100)
        ctx.filter =
          "brightness(" +
          c.brightness +
          "%) contrast(" +
          c.contrast +
          "%) saturate(" +
          c.saturation +
          "%)";
      ctx.drawImage(
        im,
        (w - sourceW * k) / 2,
        (h - sourceH * k) / 2,
        sourceW * k,
        sourceH * k,
      );
      ctx.restore();
    }
    for (const sub of f.captions)
      if (t >= sub.start && t < sub.end) {
        const px = (sub.size * Math.min(w, h)) / 720;
        ctx.save();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "600 " + px + 'px "Microsoft YaHei", sans-serif';
        ctx.shadowBlur = px * 0.22;
        ctx.shadowColor = "#0008";
        ctx.shadowOffsetY = px * 0.045;
        ctx.fillStyle = sub.color;
        const lines = sub.text.split("\n");
        lines.forEach((line, i) =>
          ctx.fillText(
            line,
            w / 2,
            (h * sub.y) / 100 + (i - (lines.length - 1) / 2) * px * 1.25,
            w * 0.94,
          ),
        );
        ctx.restore();
      }
  }
}
export async function pack(f: Film) {
  const zip = new JSZip();
  for (const a of f.assets) if (a.file) zip.file(a.id, a.file);
  zip.file(
    "film.json",
    JSON.stringify({
      ...f,
      assets: f.assets.map((a) => ({ ...a, file: a.file?.type })),
    }),
  );
  return zip.generateAsync({ type: "blob" });
}
export async function unpack(file: File) {
  const zip = await JSZip.loadAsync(file),
    f = JSON.parse(await zip.file("film.json")!.async("string")) as Film;
  if (
    !Array.isArray(f.assets) ||
    !Array.isArray(f.clips) ||
    !Array.isArray(f.captions) ||
    !["16:9", "9:16", "1:1"].includes(f.ratio)
  )
    throw Error(L("工程格式有误", "Invalid project file format"));
  for (const a of f.assets)
    if (typeof a.file === "string")
      a.file = new Blob([await zip.file(a.id)!.async("arraybuffer")], {
        type: a.file,
      });
  if (
    !f.clips.every(
      (c) =>
        f.assets.some((a) => a.id === c.asset) &&
        Number.isFinite(lengthOf(c)) &&
        lengthOf(c) > 0,
    )
  )
    throw Error(L("工程时间线无效", "Invalid project timeline"));
  return f;
}
