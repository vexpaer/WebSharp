import { Muxer, ArrayBufferTarget } from "mp4-muxer";
import { Player, timeline, type Film } from "./film";
import { L } from "./i18n";
const sampleRate = 48000,
  fps = 30;
async function mix(f: Film, duration: number, signal: AbortSignal) {
  const ctx = new OfflineAudioContext(
    2,
    Math.ceil(duration * sampleRate),
    sampleRate,
  );
  const decoded = new Map<string, AudioBuffer>();
  for (const asset of f.assets) {
    signal.throwIfAborted();
    if (
      asset.type === "image" ||
      !asset.file ||
      !(
        asset.id === f.music ||
        f.clips.some((c) => c.asset === asset.id && c.volume)
      )
    )
      continue;
    try {
      decoded.set(
        asset.id,
        await ctx.decodeAudioData(await asset.file.arrayBuffer()),
      );
    } catch {
      if (asset.type === "audio")
        throw Error(
          L(
            "无法解码配乐，请使用实时录制或本机 FFmpeg。",
            "Cannot decode audio track; use live recording or native FFmpeg.",
          ),
        );
    }
  }
  const attach = (
    id: string,
    at: number,
    start: number,
    end: number,
    rate: number,
    volume: number,
    fade: number,
  ) => {
    const buffer = decoded.get(id);
    if (!buffer || at >= duration || !volume) return;
    const src = ctx.createBufferSource(),
      gain = ctx.createGain();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    const stop = Math.min(duration, at + (end - start) / rate),
      ramp = Math.min(fade, (stop - at) / 2);
    src.connect(gain);
    gain.connect(ctx.destination);
    if (ramp > 0) {
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(volume, at + ramp);
      gain.gain.setValueAtTime(volume, stop - ramp);
      gain.gain.linearRampToValueAtTime(0, stop);
    } else gain.gain.value = volume;
    src.start(at, start);
    src.stop(stop);
  };
  for (const { c, start } of timeline(f))
    attach(c.asset, start, c.start, c.end, c.speed, c.volume, c.fade);
  if (f.music) attach(f.music, f.musicStart, 0, duration, 1, f.volume, 0);
  return ctx.startRendering();
}
export async function encode(
  film: Film,
  width: number,
  height: number,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const spans = timeline(film),
    duration = spans.at(-1)!.end;
  const videoConfig: VideoEncoderConfig = {
    codec: "avc1.420028",
    width,
    height,
    bitrate: height >= 1080 ? 9500000 : 5500000,
    framerate: fps,
    latencyMode: "realtime",
  };
  const audioConfig: AudioEncoderConfig = {
    codec: "mp4a.40.2",
    sampleRate,
    numberOfChannels: 2,
    bitrate: 160000,
  };
  if (
    !window.VideoEncoder ||
    !window.AudioEncoder ||
    !(await VideoEncoder.isConfigSupported(videoConfig)).supported ||
    !(await AudioEncoder.isConfigSupported(audioConfig)).supported
  )
    throw Error(
      L(
        "当前设备不支持 H.264/AAC 编码，请选择实时录制或本机导出。",
        "H.264/AAC WebCodecs encoding is unavailable on this device. Use live recording or native export.",
      ),
    );
  const target = new ArrayBufferTarget();
  const mux = new Muxer({
    target,
    video: { codec: "avc", width, height, frameRate: fps },
    audio: { codec: "aac", sampleRate, numberOfChannels: 2 },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });
  let failure: Error | undefined;
  const error = (e: DOMException) => {
    failure = e;
  };
  const v = new VideoEncoder({
    output: (chunk, meta) => mux.addVideoChunk(chunk, meta),
    error,
  });
  const a = new AudioEncoder({
    output: (chunk, meta) => mux.addAudioChunk(chunk, meta),
    error,
  });
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d", { willReadFrequently: true });
  const p = new Player(canvas);
  try {
    v.configure(videoConfig);
    a.configure(audioConfig);
    const audio = await mix(film, duration, signal);
    for (let i = 0; i < audio.length; i += 1024) {
      signal.throwIfAborted();
      if (failure) throw failure;
      const count = Math.min(audio.length - i, 1024),
        data = new Float32Array(count * 2);
      for (let ch = 0; ch < 2; ch++)
        data.set(audio.getChannelData(ch).subarray(i, i + count), ch * count);
      const packet = new AudioData({
        format: "f32-planar",
        numberOfChannels: 2,
        sampleRate,
        numberOfFrames: count,
        timestamp: Math.round((i * 1e6) / sampleRate),
        data,
      });
      a.encode(packet);
      packet.close();
      if (a.encodeQueueSize > 64) await a.flush();
    }
    await a.flush();
    await p.sync(film);
    const total = Math.ceil(duration * fps);
    for (let n = 0; n < total; n++) {
      signal.throwIfAborted();
      if (failure) throw failure;
      const at = n / fps;
      p.draw(film, at, false);
      const span = spans.find((x) => x.start <= at && at < x.end);
      const el = span && p.media.get(span.c.asset)?.el;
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
        p.draw(film, at, false);
      }
      const frame = new VideoFrame(canvas, {
        timestamp: Math.round(at * 1e6),
        duration: Math.round(1e6 / fps),
      });
      v.encode(frame, { keyFrame: n % 60 === 0 });
      frame.close();
      if (v.encodeQueueSize > 8) await v.flush();
      if (n % 6 === 0) {
        progress(at);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    await v.flush();
    if (failure) throw failure;
    signal.throwIfAborted();
    mux.finalize();
    return new Blob([target.buffer], { type: "video/mp4" });
  } finally {
    if (v.state !== "closed") v.close();
    if (a.state !== "closed") a.close();
    p.pause();
    for (const m of p.media.values()) URL.revokeObjectURL(m.url);
  }
}
