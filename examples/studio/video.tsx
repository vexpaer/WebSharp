import { useEffect, useRef, useState } from "react";
import {
  Plus,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Scissors,
  Copy,
  Trash2,
  Type,
  ArrowLeft,
  ArrowRight,
  SlidersHorizontal,
  FolderPlus,
  Maximize,
  X,
  Download,
} from "lucide-react";
import {
  mount,
  Files,
  Header,
  History,
  Icon,
  Dialog,
  useApp,
  useProject,
  choose,
  download,
  editing,
  uid,
  nativeFile,
} from "./common";
import { L, useLang } from "./i18n";
import {
  Player,
  empty,
  sample,
  pack,
  unpack,
  time,
  timeline,
  lengthOf,
  asset,
  clip,
  type Asset,
  type Clip,
  type Caption,
} from "./film";
import { Timeline, Thumb, Range } from "./timeline";
import { render } from "./render";
import { encode } from "./encode";
import "./video.css";

function Video() {
  const native = useRef<AbortController | null>(null);
  const h = useProject("studio.video.1", sample),
    f = h.data,
    { run, notice, rt } = useApp(),
    { t: tr } = useLang();
  const [id, select] = useState(""),
    [t, position] = useState(0.85),
    [playing, play] = useState(false),
    [zoom, scale] = useState(1),
    [version, reload] = useState(0),
    [exporting, record] = useState(false),
    [dialog, options] = useState(false),
    [quality, resolution] = useState(720),
    [mobile, tab] = useState<"素材" | "画面" | "属性">("画面");
  const canvas = useRef<HTMLCanvasElement>(null),
    player = useRef<Player | null>(null),
    frame = useRef(0),
    rec = useRef<MediaRecorder | null>(null),
    cancel = useRef(false);
  const spans = timeline(f),
    duration = spans.at(-1)?.end || 0;
  const current = spans.find((x) => x.c.id === id),
    index = current ? spans.indexOf(current) : -1,
    c = current?.c;
  const caption = f.captions.find((x) => x.id === id),
    picked = f.assets.find((a) => a.id === c?.asset),
    music = f.assets.find((a) => a.id === f.music);
  const w = f.ratio === "16:9" ? (quality * 16) / 9 : quality,
    hgt = f.ratio === "9:16" ? (quality * 16) / 9 : quality;
  useEffect(() => {
    player.current = new Player(canvas.current!);
    return () => {
      cancelAnimationFrame(frame.current);
      player.current?.pause();
    };
  }, []);
  useEffect(() => {
    if (!h.ready) return;
    let alive = true;
    run(async () => {
      const p = player.current!;
      await p.sync(f);
      if (!alive) return;
      for (const m of p.media.values())
        if (m.el instanceof HTMLVideoElement)
          m.el.onseeked = () => reload((i) => i + 1);
      reload((i) => i + 1);
    });
    return () => {
      alive = false;
    };
  }, [h.ready, f.assets]);
  useEffect(() => {
    if (!playing && !exporting) player.current?.draw(f, t, false);
  }, [version, t, f, playing, quality, exporting]);
  function stop() {
    cancelAnimationFrame(frame.current);
    player.current?.pause();
    play(false);
    if (rec.current?.state === "recording") rec.current.stop();
  }
  function seek(n: number) {
    if (exporting) return;
    stop();
    position(Math.max(0, Math.min(duration, n)));
  }
  useEffect(() => {
    if (t > duration && !playing) position(duration);
    if (!id && h.ready && f.clips.length) select(f.clips[0].id);
  }, [duration, h.ready]);
  async function nativeRender() {
    if (!rt) return;
    const ctrl = new AbortController();
    native.current = ctrl;
    record(true);
    position(0);
    options(false);
    try {
      const path = await render(rt, f, w, hgt, ctrl.signal, position);
      notice(L("已保存 ", "Saved ") + path);
    } finally {
      record(false);
      native.current = null;
    }
  }
  async function exportMp4() {
    const ctrl = new AbortController();
    native.current = ctrl;
    record(true);
    position(0);
    options(false);
    try {
      const blob = await encode(f, w, hgt, ctrl.signal, position);
      download(blob, f.title + ".mp4");
      notice(L("影片已导出", "Video exported"));
    } finally {
      native.current = null;
      record(false);
    }
  }
  async function start(render = false) {
    if (playing) {
      stop();
      return;
    }
    const p = player.current!;
    await p.unlock();
    await p.sync(f);
    const from = render || t >= duration - 0.01 ? 0 : t;
    p.draw(f, from, false);
    await Promise.all(
      [...p.media.values()].map(({ el }) =>
        el instanceof HTMLVideoElement && el.seeking
          ? new Promise<void>((ok) => {
              el.addEventListener("seeked", () => ok(), { once: true });
              setTimeout(ok, 1500);
            })
          : Promise.resolve(),
      ),
    );
    if (render) {
      const format = [
        "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
        "video/webm;codecs=vp9,opus",
        "video/webm",
      ].find((x) => MediaRecorder.isTypeSupported(x));
      if (!format)
        throw Error(
          L(
            "此浏览器没有可用的录制编码器",
            "No supported recording codec in this browser",
          ),
        );
      const stream = canvas.current!.captureStream(30);
      for (const track of p.output!.stream.getAudioTracks())
        stream.addTrack(track);
      const r = new MediaRecorder(stream, {
        mimeType: format,
        videoBitsPerSecond: quality === 1080 ? 9500000 : 5500000,
      });
      const parts: Blob[] = [];
      r.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      r.onerror = () => {
        cancel.current = true;
        stop();
        record(false);
        notice(
          L(
            "编码失败，请尝试较低分辨率",
            "Encoding failed; try a lower resolution",
          ),
        );
      };
      r.onstop = () => {
        stream.getVideoTracks().forEach((x) => x.stop());
        record(false);
        rec.current = null;
        if (!cancel.current && parts.length) {
          download(
            new Blob(parts, { type: format }),
            f.title + (format.includes("mp4") ? ".mp4" : ".webm"),
          );
          notice(L("影片已导出", "Video exported"));
        }
      };
      rec.current = r;
      cancel.current = false;
      r.start(500);
      record(true);
      options(false);
    }
    play(true);
    const epoch = performance.now();
    function tick(now: number) {
      const at = Math.min(duration, from + Math.max(0, now - epoch) / 1000);
      position(at);
      p.draw(f, at, true);
      if (at >= duration) stop();
      else frame.current = requestAnimationFrame(tick);
    }
    frame.current = requestAnimationFrame(tick);
  }
  async function files(input: File[]) {
    stop();
    for (const file of input) {
      const a = await asset(file);
      h.change((x) => ({ ...x, assets: [...x.assets, a] }));
      add(a);
    }
  }
  function add(a: Asset) {
    stop();
    if (a.type === "audio") {
      h.change((x) => ({ ...x, music: a.id, musicStart: 0 }));
      select("music");
      return;
    }
    const entry = clip(a);
    h.change((x) => ({ ...x, clips: [...x.clips, entry] }));
    select(entry.id);
    position(duration);
  }
  function patch(props: Partial<Clip>) {
    stop();
    h.change((x) => ({
      ...x,
      clips: x.clips.map((y) => (y.id === id ? { ...y, ...props } : y)),
    }));
  }
  function sub(props: Partial<Caption>) {
    stop();
    h.change((x) => ({
      ...x,
      captions: x.captions.map((y) => (y.id === id ? { ...y, ...props } : y)),
    }));
  }
  function remove() {
    stop();
    h.change((x) => ({
      ...x,
      clips: x.clips.filter((y) => y.id !== id),
      captions: x.captions.filter((y) => y.id !== id),
      music: id === "music" ? "" : x.music,
    }));
    select("");
  }
  function move(a: number, b: number) {
    if (b < 0 || b >= spans.length || a < 0) return;
    stop();
    const clips = [...f.clips];
    clips.splice(b, 0, ...clips.splice(a, 1));
    h.change({ ...f, clips });
    select(clips[b].id);
    position(clips.slice(0, b).reduce((n, c) => n + lengthOf(c), 0));
  }
  function split() {
    const i = spans.findIndex((x) => t > x.start + 0.08 && t < x.end - 0.08);
    if (i < 0) {
      notice(
        L(
          "请将播放头移到片段中间",
          "Move the playhead inside a clip to split",
        ),
      );
      return;
    }
    stop();
    const { c, start } = spans[i],
      at = c.start + (t - start) * c.speed,
      clips = [...f.clips],
      second = { ...c, start: at, id: uid() };
    clips.splice(i, 1, { ...c, end: at }, second);
    h.change({ ...f, clips });
    select(second.id);
  }
  function addText() {
    const start = Math.max(0, Math.min(duration - 0.3, t)),
      s = {
        id: uid(),
        text: L("输入字幕", "Subtitle text"),
        start,
        end: Math.min(start + 3, duration),
        size: 42,
        color: "#ffffff",
        y: 80,
      };
    h.change({ ...f, captions: [...f.captions, s] });
    select(s.id);
    tab("属性");
    seek(start);
  }
  function duplicate() {
    if (!current) return;
    const clips = [...f.clips],
      copy = { ...current.c, id: uid() };
    clips.splice(index + 1, 0, copy);
    h.change({ ...f, clips });
    seek(current.end);
    select(copy.id);
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (editing(e) || exporting || dialog) return;
      if (e.code === "Space" && duration) {
        e.preventDefault();
        run(() => start());
      } else if (e.key === "Delete" && id) remove();
      else if (e.key === "ArrowRight") seek(t + 1 / 30);
      else if (e.key === "ArrowLeft") seek(t - 1 / 30);
      else if (e.key.toLowerCase() === "s" && !e.ctrlKey) split();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <div
      className="shell"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (!exporting && e.dataTransfer.files.length)
          run(() => files([...e.dataTransfer.files]));
      }}
    >
      <Header
        title={f.title}
        rename={(title) => h.change({ ...f, title }, false)}
        leading={
          <>
            <Files
              accept=".pfilm"
              open={async (file) => {
                const film = await unpack(file);
                stop();
                h.change(film);
                position(0);
                select(film.clips[0]?.id || "");
              }}
              reset={() => {
                if (
                  confirm(
                    tr(
                      "新建空白影片，替换当前工程？",
                      "Create a blank video and replace the current project?",
                    ),
                  )
                ) {
                  stop();
                  h.change(empty());
                  select("");
                  position(0);
                }
              }}
              extra={
                <>
                  <button
                    onClick={() =>
                      run(async () =>
                        download(await pack(f), f.title + ".pfilm"),
                      )
                    }
                  >
                    {tr("保存工程与素材", "Save Project & Media")}
                  </button>
                  <button
                    onClick={() => {
                      stop();
                      h.change(sample());
                      select("");
                      position(0.85);
                    }}
                  >
                    {tr("载入示例", "Load Sample")}
                  </button>
                </>
              }
            />
            <History history={h} />
          </>
        }
      >
        <select
          aria-label={tr("画面比例", "Aspect Ratio")}
          value={f.ratio}
          onChange={(e) => h.change({ ...f, ratio: e.target.value })}
        >
          {["16:9", "9:16", "1:1"].map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <button
          className="primary"
          disabled={!duration || exporting}
          onClick={() => {
            stop();
            options(true);
          }}
        >
          <Download />
          {tr("导出", "Export")}
        </button>
      </Header>
      <div className="mobileTabs">
        {(
          [
            ["素材", tr("素材", "Media")],
            ["画面", tr("画面", "Preview")],
            ["属性", tr("属性", "Inspector")],
          ] as const
        ).map(([k, label]) => (
          <button key={k} aria-pressed={mobile === k} onClick={() => tab(k)}>
            {label}
          </button>
        ))}
      </div>
      <div className="filmDesk fill" data-tab={mobile}>
        <aside className="pane library">
          <div className="line">
            <h3>{tr("素材库", "Media Library")}</h3>
            <span className="fill" />
            <small>{f.assets.length}</small>
          </div>
          <button
            className="import"
            onClick={() =>
              run(async () =>
                files(await choose("video/*,image/*,audio/*", true)),
              )
            }
          >
            <FolderPlus />
            {tr("导入素材", "Import Media")}
          </button>
          {rt && (
            <button
              onClick={() => run(async () => files([await nativeFile(rt)]))}
            >
              {tr("从 Web# 导入", "Import via Web#")}
            </button>
          )}
          <div className="assets">
            {f.assets.map((a) => (
              <div key={a.id}>
                <button
                  title={tr("添加到时间线 · ", "Add to timeline · ") + a.name}
                  onClick={() => add(a)}
                >
                  <div>
                    <Thumb player={player.current} id={a.id} />
                    <Plus className="add" />
                  </div>
                  <span>{a.name}</span>
                </button>
                {!f.clips.some((c) => c.asset === a.id) && f.music !== a.id && (
                  <Icon
                    label={tr("移除素材", "Remove Media")}
                    onClick={() =>
                      h.change({
                        ...f,
                        assets: f.assets.filter((x) => x !== a),
                      })
                    }
                  >
                    <X />
                  </Icon>
                )}
              </div>
            ))}
          </div>
        </aside>
        <div className="viewer">
          <div className="monitor">
            <canvas
              ref={canvas}
              width={w}
              height={hgt}
              style={{
                aspectRatio: w + "/" + hgt,
                width: "min(100cqw," + (100 * w) / hgt + "cqh)",
              }}
              onClick={() => {
                if (duration && !exporting) run(() => start());
              }}
            />
            {!duration && (
              <p>
                {tr(
                  "导入或拖入视频、图片开始剪辑",
                  "Import or drop videos and images to start editing",
                )}
              </p>
            )}
          </div>
          <div className="transport">
            <span className="mono">
              {time(t)} <small>／ {time(duration)}</small>
            </span>
            <div className="line">
              <Icon label={tr("回到开头", "Jump to Start")} onClick={() => seek(0)}>
                <SkipBack />
              </Icon>
              <Icon
                label={playing ? tr("暂停", "Pause") : tr("播放", "Play")}
                disabled={!duration}
                onClick={() => run(() => start())}
              >
                {playing ? (
                  <Pause fill="currentColor" />
                ) : (
                  <Play fill="currentColor" />
                )}
              </Icon>
              <Icon
                label={tr("下个片段", "Next Clip")}
                onClick={() =>
                  seek(spans.find((x) => x.start > t + 0.01)?.start ?? duration)
                }
              >
                <SkipForward />
              </Icon>
            </div>
            <Icon
              label={tr("全屏预览", "Fullscreen Preview")}
              onClick={() => void canvas.current?.requestFullscreen()}
            >
              <Maximize />
            </Icon>
          </div>
        </div>
        <aside className="pane right stack grading">
          <div className="line">
            <SlidersHorizontal />
            <h3>
              {caption
                ? tr("字幕", "Subtitle")
                : id === "music"
                  ? tr("音频", "Audio")
                  : tr("片段属性", "Clip Properties")}
            </h3>
          </div>
          {c && picked ? (
            <>
              <small>
                {picked.name} · {lengthOf(c).toFixed(2)} {tr("秒", "s")}
              </small>
              <Range
                label={tr("入点", "In Point")}
                min={0}
                max={Math.max(0, c.end - 0.1)}
                step={0.01}
                value={c.start}
                change={(start) => {
                  patch({ start });
                  seek(current!.start);
                }}
                unit="s"
              />
              <Range
                label={tr("出点", "Out Point")}
                min={c.start + 0.1}
                max={picked.duration}
                step={0.01}
                value={c.end}
                change={(end) => patch({ end })}
                unit="s"
              />
              <Range
                label={tr("速度", "Speed")}
                value={c.speed}
                min={0.25}
                max={4}
                step={0.05}
                change={(speed) => patch({ speed })}
                unit="×"
              />
              {picked.type === "video" && (
                <Range
                  label={tr("原声音量", "Clip Volume")}
                  min={0}
                  max={2}
                  step={0.01}
                  value={c.volume}
                  change={(volume) => patch({ volume })}
                />
              )}
              <Range
                label={tr("缩放", "Zoom")}
                min={0.5}
                max={3}
                step={0.01}
                value={c.zoom}
                change={(zoom) => patch({ zoom })}
                unit="×"
              />
              <button
                aria-pressed={c.fit}
                onClick={() => patch({ fit: !c.fit })}
              >
                {c.fit
                  ? tr("完整画面", "Fit Frame")
                  : tr("填满画面", "Fill Frame")}
              </button>
              {(["brightness", "contrast", "saturation"] as const).map(
                (k, i) => (
                  <Range
                    key={k}
                    label={
                      [
                        tr("亮度", "Brightness"),
                        tr("对比度", "Contrast"),
                        tr("饱和度", "Saturation"),
                      ][i]
                    }
                    min={0}
                    max={200}
                    value={c[k]}
                    change={(v) => patch({ [k]: v })}
                    unit="%"
                  />
                ),
              )}
              <Range
                label={tr("淡入淡出", "Fade In/Out")}
                min={0}
                max={2}
                step={0.01}
                value={c.fade}
                change={(fade) => patch({ fade })}
                unit="s"
              />
              <button onClick={() => patch({ ...clip(picked), id: c.id })}>
                {tr("还原片段", "Reset Clip")}
              </button>
            </>
          ) : caption ? (
            <>
              <textarea
                aria-label={tr("字幕内容", "Subtitle text")}
                value={caption.text}
                onChange={(e) => sub({ text: e.target.value })}
              />
              <Range
                label={tr("开始", "Start")}
                min={0}
                max={caption.end - 0.1}
                step={0.01}
                value={caption.start}
                change={(start) => sub({ start })}
              />
              <Range
                label={tr("结束", "End")}
                min={caption.start + 0.1}
                max={Math.max(duration, caption.start + 0.1)}
                step={0.01}
                value={caption.end}
                change={(end) => sub({ end })}
              />
              <Range
                label={tr("字号", "Font Size")}
                min={16}
                max={120}
                value={caption.size}
                change={(size) => sub({ size })}
              />
              <Range
                label={tr("垂直位置", "Vertical Pos")}
                min={5}
                max={95}
                value={caption.y}
                change={(y) => sub({ y })}
              />
              <label className="line">
                {tr("颜色", "Color")}
                <input
                  type="color"
                  value={caption.color}
                  onChange={(e) => sub({ color: e.target.value })}
                />
              </label>
            </>
          ) : id === "music" && music ? (
            <>
              <small>{music.name}</small>
              <Range
                label={tr("配乐音量", "Music Volume")}
                value={f.volume}
                min={0}
                max={2}
                step={0.01}
                change={(volume) => h.change({ ...f, volume })}
              />
              <Range
                label={tr("开始时间", "Start Time")}
                value={f.musicStart}
                min={0}
                max={duration}
                step={0.01}
                change={(musicStart) => h.change({ ...f, musicStart })}
              />
            </>
          ) : (
            <small>
              {tr(
                "在时间线选择片段、字幕或音频。",
                "Select a clip, subtitle, or audio track on the timeline.",
              )}
            </small>
          )}
        </aside>
      </div>
      <div className="cutBottom">
        <div className="toolbar">
          <Icon
            label={tr("分割 (S)", "Split (S)")}
            disabled={!duration}
            onClick={split}
          >
            <Scissors />
          </Icon>
          <Icon
            label={tr("复制片段", "Duplicate Clip")}
            disabled={!c}
            onClick={duplicate}
          >
            <Copy />
          </Icon>
          <Icon
            label={tr("删除选中项", "Delete Selected")}
            disabled={!id}
            onClick={remove}
          >
            <Trash2 />
          </Icon>
          <div className="divider" />
          <button onClick={addText} disabled={!duration}>
            <Type />
            {tr("添加字幕", "Add Subtitle")}
          </button>
          <Icon
            label={tr("片段前移", "Move Clip Left")}
            disabled={index <= 0}
            onClick={() => move(index, index - 1)}
          >
            <ArrowLeft />
          </Icon>
          <Icon
            label={tr("片段后移", "Move Clip Right")}
            disabled={index < 0 || index === spans.length - 1}
            onClick={() => move(index, index + 1)}
          >
            <ArrowRight />
          </Icon>
          <div className="fill" />
          <small>{h.status}</small>
          <input
            type="range"
            aria-label={tr("时间线缩放", "Timeline zoom")}
            min="1"
            max="8"
            step=".1"
            value={zoom}
            onChange={(e) => scale(+e.target.value)}
          />
        </div>
        <Timeline
          f={f}
          player={player.current}
          t={t}
          zoom={zoom}
          id={id}
          seek={seek}
          select={select}
          move={move}
        />
      </div>
      {dialog && (
        <Dialog title={tr("导出影片", "Export Video")} close={() => options(false)}>
          <p>
            {f.title} · {time(duration)} · 30 fps
          </p>
          <label>
            {tr("分辨率", "Resolution")}
            <select
              value={quality}
              onChange={(e) => resolution(+e.target.value)}
            >
              <option value={720}>720p</option>
              <option value={1080}>1080p</option>
            </select>
          </label>
          <p>
            {tr(
              "逐帧导出 MP4。如设备不支持，可选择实时录制，录制时请保持页面在前台。",
              "Frame-by-frame MP4 export. If unsupported on this device, use Realtime Record and keep this tab in the foreground.",
            )}
          </p>
          <button className="primary" onClick={() => run(exportMp4)}>
            {tr("开始导出", "Start Export")}
          </button>
          <button onClick={() => run(() => start(true))}>
            {tr("实时录制", "Realtime Record")}
          </button>
          {rt && (
            <button onClick={() => run(nativeRender)}>
              {tr(
                "用本机 FFmpeg 逐帧导出 MP4…",
                "Export MP4 via Native FFmpeg…",
              )}
            </button>
          )}
        </Dialog>
      )}
      {exporting && (
        <div className="record">
          <h2>
            {tr("正在导出影片　", "Exporting Video ")}
            {Math.round((t / duration) * 100)}%
          </h2>
          <progress value={t} max={duration} />
          <button
            onClick={() => {
              if (native.current) native.current.abort();
              else {
                cancel.current = true;
                stop();
              }
            }}
          >
            {tr("取消导出", "Cancel Export")}
          </button>
        </div>
      )}
    </div>
  );
}
mount("video", Video);
