import type { Session, Job } from "@positron/sdk";
import { type Film, Player, timeline } from "./film";
import { uid } from "./common";
import { L } from "./i18n";

async function output(job: Job) {
  const result = await job.wait();
  let text = "";
  for await (const e of job.output()) text += new TextDecoder().decode(e.bytes);
  if (result.exitCode !== 0)
    throw Error(
      text.slice(-400) || L("本地编码器异常退出", "Local encoder exited abnormally"),
    );
  return text;
}
function speed(rate: number) {
  if (rate < 0.5) return "atempo=0.5,atempo=" + rate * 2;
  if (rate > 2) return "atempo=2,atempo=" + rate / 2;
  return "atempo=" + rate;
}
// Feed frame-accurate images through the authenticated binary stdin channel.
// FFmpeg only sees generated local filenames and validated numeric options.
export async function render(
  rt: Session,
  film: Film,
  w: number,
  h: number,
  signal: AbortSignal,
  onProgress: (t: number) => void,
) {
  const { path } = await rt.fs.select({
    kind: "directory",
    access: "create",
  });
  if (!path) throw Error(L("请选择输出目录", "Please select an output folder"));
  const exe = await rt.environment.resolve("ffmpeg");
  if (!exe.available)
    throw Error(
      L(
        "找不到 FFmpeg，请安装并加入 PATH 后重启 Web#。",
        "FFmpeg not found. Install it, add to PATH, and restart Web#.",
      ),
    );
  const sep = path.includes("\\") ? "\\" : "/";
  const baseDir = path.replace(/[\\/]+$/, "");
  const dir = baseDir + sep + "Positron-" + uid();
  const filename =
    film.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 90) ||
    L("影片", "video");
  const out = baseDir + sep + filename + "-" + uid().slice(0, 6) + ".mp4";
  const tmp: string[] = [];
  const spans = timeline(film),
    duration = spans.at(-1)!.end;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const player = new Player(canvas);
  let job: Job | undefined;
  const cancel = () => {
    void job?.stop({ force: true }).catch(() => {});
  };
  signal.addEventListener("abort", cancel);
  await rt.fs.mkdir({ path: dir });
  try {
    await player.sync(film);
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-n",
      "-f",
      "image2pipe",
      "-framerate",
      "30",
      "-vcodec",
      "mjpeg",
      "-i",
      "pipe:0",
    ];
    const filters: string[] = [],
      labels: string[] = [];
    const audioFiles = new Map<string, string>();
    for (const a of film.assets) {
      signal.throwIfAborted();
      if (
        !a.file ||
        a.type === "image" ||
        !(
          film.music === a.id ||
          film.clips.some((c) => c.asset === a.id && c.volume > 0)
        )
      )
        continue;
      const file = "track" + tmp.length + ".media";
      const source = dir + sep + file;
      await a.file
        .stream()
        .pipeTo(
          await rt.fs.write({ path: source }, { mode: "create", signal }),
        );
      tmp.push(source);
      if (a.type === "video") {
        const probe = await rt.process.spawn({
          executable: "ffprobe",
          args: [
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=index",
            "-of",
            "csv=p=0",
            file,
          ],
          cwd: dir,
          lifetime: "session",
        });
        if (!(await output(probe)).trim()) continue;
      }
      audioFiles.set(a.id, file);
    }
    function audio(
      id: string,
      at: number,
      start: number,
      end: number,
      rate: number,
      volume: number,
      fade = 0,
    ) {
      const file = audioFiles.get(id);
      if (!file || at >= duration || !volume) return;
      if (
        ![at, start, end, rate, volume, fade].every(Number.isFinite) ||
        rate < 0.25 ||
        rate > 4
      )
        throw Error(L("无效音轨参数", "Invalid audio track parameters"));
      args.push("-i", file);
      const label = "a" + labels.length;
      const ramp = Math.min(fade, (end - start) / rate / 2);
      const fades =
        ramp > 0
          ? ",afade=in:d=" +
            ramp +
            ",afade=out:st=" +
            ((end - start) / rate - ramp) +
            ":d=" +
            ramp
          : "";
      filters.push(
        "[" +
          (labels.length + 1) +
          ":a:0]atrim=start=" +
          start +
          ":end=" +
          end +
          ",asetpts=PTS-STARTPTS," +
          speed(rate) +
          ",volume=" +
          volume +
          fades +
          ",adelay=" +
          Math.round(at * 1000) +
          ":all=1[" +
          label +
          "]",
      );
      labels.push("[" + label + "]");
    }
    for (const { c, start } of spans)
      audio(c.asset, start, c.start, c.end, c.speed, c.volume, c.fade);
    if (film.music)
      audio(film.music, film.musicStart, 0, duration, 1, film.volume);
    args.push("-map", "0:v:0");
    if (labels.length) {
      filters.push(
        labels.join("") +
          "amix=inputs=" +
          labels.length +
          ":normalize=0,apad,atrim=duration=" +
          duration +
          "[mix]",
      );
      args.push(
        "-filter_complex",
        filters.join(";"),
        "-map",
        "[mix]",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
      );
    }
    args.push(
      "-pix_fmt",
      "yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-movflags",
      "+faststart",
      "render.mp4",
    );
    signal.throwIfAborted();
    job = await rt.process.spawn({
      executable: exe.resolvedPath || "ffmpeg",
      args,
      cwd: dir,
      lifetime: "session",
      stdin: "pipe",
    });
    tmp.push(dir + sep + "render.mp4");
    const writer = (await job.openStdin(signal)).getWriter();
    for (let n = 0; n < Math.ceil(duration * 30); n++) {
      signal.throwIfAborted();
      const t = n / 30;
      player.draw(film, t, false);
      const span = spans.find((x) => x.start <= t && t < x.end);
      const el = span && player.media.get(span.c.asset)?.el;
      if (el instanceof HTMLVideoElement && el.seeking) {
        await new Promise<void>((ok, no) => {
          const timer = setTimeout(
            () => no(Error(L("视频定位超时", "Video seek timed out"))),
            8000,
          );
          el.addEventListener(
            "seeked",
            () => {
              clearTimeout(timer);
              ok();
            },
            { once: true },
          );
        });
        player.draw(film, t, false);
      }
      const jpeg = await new Promise<Blob>((ok, no) =>
        canvas.toBlob(
          (b) =>
            b
              ? ok(b)
              : no(Error(L("无法生成画面", "Failed to render video frame"))),
          "image/jpeg",
          0.95,
        ),
      );
      await writer.write(new Uint8Array(await jpeg.arrayBuffer()));
      onProgress(t);
    }
    await writer.close();
    await job.closeStdin();
    await output(job);
    signal.throwIfAborted();
    await rt.fs.move({ path: dir + sep + "render.mp4" }, { path: out });
    tmp.pop();
    return out;
  } catch (e) {
    await job?.stop({ force: true }).catch(() => {});
    throw e;
  } finally {
    signal.removeEventListener("abort", cancel);
    player.pause();
    for (const m of player.media.values()) URL.revokeObjectURL(m.url);
    for (const file of tmp) await rt.fs.remove({ path: file }).catch(() => {});
    await rt.fs.remove({ path: dir }).catch(() => {});
  }
}
