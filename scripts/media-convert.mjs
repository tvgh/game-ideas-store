// The caller supplies a private work directory and validated mediaKeys.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { MB, mediaLimits } from "../web/src/lib/media-limits.ts";

const execute = promisify(execFile);
const maxSourceBytes = mediaLimits.maxSourceVideoMB * MB;

// No request body or range probe. If a source cannot confirm its size, retry
// the metadata check later rather than starting an unbounded download.
export async function videoSourceSize(url, request = fetch) {
  const response = await request(url, {
    method: "HEAD", redirect: "error", signal: AbortSignal.timeout(15000),
  });
  const header = response.headers.get("Content-Length") ?? "";
  const size = Number(header);
  if (response.status !== 200 || !/^\d+$/.test(header) || !Number.isSafeInteger(size) || size < 1) {
    throw new Error("Unconfirmed video source size (HTTP " + response.status + ")");
  }
  return size;
}
// Keep the hardware encoder bounded even when several source downloads finish together.
const waiting = [];
let active = 0;
async function acquireEncoder() {
  if (active < 2) active++;
  else await new Promise(resolve => waiting.push(resolve));
}
function releaseEncoder() {
  const next = waiting.shift();
  if (next) next();
  else active--;
}
export async function run(tool, args, timeout = 300_000) {
  try {
    const { stdout } = await execute(tool, args, { timeout, maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    // Never log command lines, input URLs or storage credentials.
    const reason = error.killed ? "timeout" : error.code;
    throw new Error(tool + " (" + reason + ") " + (error.stderr ?? "").split("\n")[0].slice(0, 180));
  }
}

const ffmpeg = (source, args, inputOptions = []) => run("ffmpeg", [
  "-nostdin", "-y", "-loglevel", "error", "-protocol_whitelist", "file",
  ...inputOptions, "-i", source, "-map_metadata", "-1", "-map_chapters", "-1", ...args,
]);
async function probe(file) {
  const info = JSON.parse(await run("ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-of", "json",
    "-show_entries", "stream=codec_type,codec_name,width,height,bit_rate,pix_fmt:format=duration", file,
  ], 30_000));
  const video = info.streams.find(s => s.codec_type === "video");
  const audio = info.streams.find(s => s.codec_type === "audio");
  const duration = Number(info.format.duration);
  if (!video || !(duration > 0)) throw new Error("invalid video");
  return { ...video, audio, duration };
}

function scale(width, height) {
  return "scale=w='min(iw," + width + ")':h='min(ih," + height +
    ")':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1";
}

async function transcode(input, output) {
  const src = await probe(input);
  const portrait = src.height > src.width;
  const width = portrait ? 720 : 1280;
  const height = portrait ? 1280 : 720;
  const compatible = src.codec_name === "h264" && src.pix_fmt === "yuv420p" &&
    src.width <= width && src.height <= height;
  // Stay below the 95 MB upload ceiling even for long recordings.
  const kbps = Math.max(110, Math.min(920, Math.floor(680_000 / src.duration) - 80));
  const lowBitrate = compatible && Number(src.bit_rate) <= kbps * 1000;
  const ratio = Math.min(1, width / src.width, height / src.height);
  const even = n => Math.max(2, 2 * Math.round(n * ratio / 2));
  async function encode(hardware) {
    const filter = hardware
      ? "scale_vt=w=" + even(src.width) + ":h=" + even(src.height) + ",setsar=1"
      : scale(width, height);
    const video = lowBitrate ? ["-c:v", "copy"] : [
      "-vf", filter, "-c:v", "h264_videotoolbox",
      "-pix_fmt", hardware ? "videotoolbox_vld" : "yuv420p",
      "-b:v", kbps + "k", "-maxrate", Math.round(kbps * 1.6) + "k", "-fpsmax", "30",
    ];
    const audio = src.audio?.codec_name === "aac" && Number(src.audio.bit_rate) <= 96_000
      ? ["-c:a", "copy"] : ["-c:a", hardware ? "aac_at" : "aac", "-b:a", "80k"];
    const options = hardware && !lowBitrate
      ? ["-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld"] : ["-threads", "2"];
    // A variable-rate stream can report a final frame extending past the end of
    // the MP4 timeline. Limit padding to that timeline and still verify the result.
    await ffmpeg(input, ["-map", "0:v:0", "-map", "0:a:0?", ...video, ...audio,
      "-t", String(src.duration), "-movflags", "+faststart", output], options);
  }
  if (src.codec_name === "h264" && src.pix_fmt === "yuv420p") {
    await encode(true).catch(() => encode(false));
  } else await encode(false);
  const result = await probe(output);
  if (result.codec_name !== "h264" || !!src.audio !== !!result.audio ||
      Math.abs(result.duration - src.duration) > 0.5 ||
      Math.max(result.width, result.height) > 1280 || Math.min(result.width, result.height) > 720) {
    throw new Error("video verification failed");
  }
  return result.duration;
}

async function webp(source, target, size, quality, time = 0) {
  const frame = target + ".png";
  try {
    await ffmpeg(source, ["-vf", scale(size, size), "-frames:v", "1", "-threads", "1", frame],
      time ? ["-ss", String(time), "-threads", "2"] : []);
    await run("cwebp", ["-quiet", "-q", String(quality), frame, "-o", target]);
  } finally {
    await rm(frame, { force: true });
  }
}

export async function prepare(dir, item, request = fetch) {
  const { file, preview, video, url } = item;
  const target = join(dir, file);
  const thumbnail = join(dir, preview);
  if (await exists(target) && await exists(thumbnail)) return;
  const input = target + ".source";
  const staged = await exists(input);
  if (video) {
    const size = staged ? (await stat(input)).size : await videoSourceSize(url, request);
    if (size > maxSourceBytes) {
      console.log("original only", file, size);
      return { originalBytes: size };
    }
  }
  if (!staged) {
    await run("curl", ["-gfsS", "--proto", "=https", "--max-time", "280", "--connect-timeout", "12",
      "--max-filesize", String(video ? maxSourceBytes : mediaLimits.maxSourceImageMB * MB), "--remove-on-error",
      "-o", input + ".part", url]);
    await rename(input + ".part", input);
    const actual = (await stat(input)).size;
    if (video && actual > maxSourceBytes) {
      await rm(input);
      return { originalBytes: actual };
    }
  }
  const output = target + (video ? ".tmp.mp4" : ".tmp.webp");
  const poster = thumbnail + ".tmp.webp";
  await acquireEncoder();
  try {
    if (video) {
      const duration = await transcode(input, output);
      await webp(output, poster, 640, 72, Math.min(3, duration * 0.2));
    } else {
      await webp(input, output, 1440, 82);
      await webp(input, poster, 640, 72);
    }
    const bytes = (await stat(output)).size;
    const thumb = (await stat(poster)).size;
    if (!bytes || !thumb) throw new Error("empty media");
    await rename(output, target);
    await rename(poster, thumbnail);
    console.log("prepared", file, (await stat(input)).size, "->", bytes, "+", thumb);
  } finally {
    releaseEncoder();
    await Promise.all([input, output, poster].map(path => rm(path, { force: true })));
  }
}

async function exists(path) {
  return (await stat(path).catch(err => {
    if (err.code !== "ENOENT") throw err;
  }))?.size > 0;
}
