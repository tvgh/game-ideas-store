// One nonempty directory per media key is the uniqueness constraint. Inside it,
// only the holder of the *current* attempt directory can publish a result.
import { randomUUID, createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile, lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { mediaKeys } from "../web/src/lib/media.ts";
import { mediaLimits, mediaPool as pool, largeFromBytes, largeTargetBytes, maxVideoBytes } from "../web/src/lib/media-limits.ts";
import { prepare, videoSourceSize } from "./media-convert.mjs";

export const lanes = ["small", "images", "large"];
export const policy = createHash("sha256").update(JSON.stringify([1, mediaLimits, pool])).digest("hex");
export const defaultRoot = process.platform === "darwin" ? pool.macRoot : pool.linuxRoot;
export const jobDir = (root, item) => join(root, "queue", item.file.slice(3));
const missing = error => { if (error.code !== "ENOENT") throw error; };
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
export async function readJob(dir) {
  const job = await readJson(join(dir, "job.json"));
  return { ...job, ...schedule(job) };
}
export const readResult = dir => readJson(join(dir, "completed", "result.json"));
const processing = /^processing-([0-9]+)-[\w.-]+$/;
const validKey = /^(v-(?:\d{1,30}|tweet)-[\w-]{1,100}\.mp4|i-[\w-]{1,100}\.webp)$/;

export function classify(item, size) {
  if (!item.video) return "images";
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("Invalid source size");
  return size >= largeFromBytes ? "large" : "small";
}

export async function openQueue(root) {
  // Never create a local lookalike of an unmounted NAS.
  if (!(await stat(join(root, "archive"))).isDirectory()) throw new Error("NAS archive unavailable");
  if (!(largeTargetBytes > 0 && largeTargetBytes <= maxVideoBytes && pool.leaseSeconds > 3 * pool.heartbeatSeconds)) {
    throw new Error("Invalid media limits or lease");
  }
  await mkdir(join(root, "queue"), { recursive: true });
}

export async function setPaused(root, paused) {
  const path = join(root, "queue", ".paused");
  if (paused) await writeFile(path, "storage budget\n");
  else await rm(path, { force: true });
}

function schedule({ batchId, priority } = {}) {
  return {
    batchId: Number.isSafeInteger(batchId) && batchId >= 0 ? batchId : 0,
    priority: [1, 2, 3, 4].includes(priority) ? priority : 4,
  };
}

// Both dispatch and claim sort once against a fixed timestamp. P0 is upload-only.
export function jobOrder(now) {
  return (a, b) => {
    const byAge = a.queued - b.queued;
    const byFile = a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
    if (now - Math.min(a.queued, b.queued) >= 3600_000) return byAge || byFile;
    return a.priority - b.priority || (a.priority <= 2 && b.batchId - a.batchId) || byAge || byFile;
  };
}

// Only the coordinator updates scheduling. Leave the claim directory, source,
// enqueue time and attempt intact even if another node is racing to claim.
export async function reschedule(dir, job, scheduling) {
  const next = schedule(scheduling);
  if (job.priority === 3 || (job.batchId === next.batchId && job.priority === next.priority)) return;
  const tmp = join(dir, ".schedule-" + randomUUID());
  try {
    await writeFile(tmp, JSON.stringify({ ...job, ...next }));
    await rename(tmp, join(dir, "job.json"));
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function enqueue(root, item, attempt = 0, probe = videoSourceSize, scheduling) {
  if (mediaKeys(item.url)?.file !== item.file) throw new Error("Invalid queue item");
  const dir = jobDir(root, item);
  if (await lstat(dir).catch(missing)) return false;
  const size = item.video ? await probe(item.url) : 0;
  const lane = classify(item, size);
  const tmp = join(root, "queue", ".new-" + randomUUID());
  await mkdir(tmp);
  try {
    const job = { item, lane, size, policy, attempt, queued: Date.now(), ...schedule(scheduling) };
    await writeFile(join(tmp, "job.json"), JSON.stringify(job));
    await mkdir(join(tmp, "pending-" + lane, "v1"), { recursive: true });
    await rename(tmp, dir);
    return true;
  } catch (error) {
    if (["EEXIST", "ENOTEMPTY"].includes(error.code)) return false;
    throw error;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export async function scan(root) {
  const entries = await readdir(join(root, "queue"), { withFileTypes: true });
  const jobs = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory() || !validKey.test(entry.name)) continue;
    const dir = join(root, "queue", entry.name);
    // Some NFS clients cache the old directory listing after another host
    // publishes. Probe the committed result before trusting that listing.
    if ((await lstat(join(dir, "completed", "result.json")).catch(missing))?.isFile()) {
      jobs.set("v1/" + entry.name, { dir, state: "completed" });
      continue;
    }
    const files = await readdir(dir, { withFileTypes: true }).catch(missing);
    const state = files?.find(f => f.isDirectory() && (processing.test(f.name) ||
      ["completed", "failed", ...lanes.map(l => "pending-" + l)].includes(f.name)))?.name;
    if (state) jobs.set("v1/" + entry.name, { dir, state });
  }
  return jobs;
}

async function move(from, to) {
  try {
    await rename(from, to);
    return true;
  } catch (error) {
    if (["ENOENT", "EEXIST", "ENOTEMPTY"].includes(error.code)) return false;
    throw error;
  }
}

export async function claim(dir, lane, id) {
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(id) || !lanes.includes(lane)) throw new Error("Invalid worker id or lane");
  const work = join(dir, "processing-" + Date.now() + "-" + id + "-" + randomUUID());
  if (await move(join(dir, "pending-" + lane), work)) return work;
}

// The old attempt path is never reused. After recovery a late writer cannot
// rename its output into a replacement job, even if the source URL is identical.
export async function expire({ dir, state }, now = Date.now()) {
  const match = processing.exec(state);
  if (!match) return false;
  const work = join(dir, state);
  const info = await stat(work).catch(missing);
  if (!info || now - Math.max(Number(match[1]), info.mtimeMs) < pool.leaseSeconds * 1000) return false;
  return move(work, join(dir, "failed"));
}

export async function retire(dir, state = "completed") {
  if (state.startsWith("pending-")) {
    // Cancel only while pending. A concurrent winner keeps ownership.
    if (!await move(join(dir, state), join(dir, "cancelled"))) return;
  } else if (state !== "completed" && state !== "failed") {
    throw new Error("Cannot retire an active job");
  }
  const tomb = join(dir, "..", ".done-" + randomUUID());
  if (await move(dir, tomb)) await rm(tomb, { recursive: true, force: true });
}

export async function regularSize(base, file) {
  const path = join(base, file);
  const info = await lstat(path);
  if (!info.isFile() || !info.size || (await realpath(path)) !== path) throw new Error("Unsafe or empty media file");
  return info.size;
}

async function processOne(file, dir, lane, id, convert) {
  const job = await readJob(dir).catch(missing);
  if (!job) return;
  if (job.policy !== policy) throw new Error("Media queue policy mismatch. Update the worker.");
  const keys = mediaKeys(job.item.url);
  if (!keys || keys.file !== file || job.lane !== lane || classify(keys, job.size) !== lane) {
    throw new Error("Invalid queue item");
  }
  const item = { ...keys, url: new URL(job.item.url).href };
  const work = await claim(dir, lane, id);
  if (!work) return;
  const started = Date.now();
  const waitMs = Number.isSafeInteger(job.queued) && job.queued <= started ? started - job.queued : null;
  const beat = setInterval(() => {
    const now = new Date();
    utimes(work, now, now).catch(e => console.warn("heartbeat", file, e.code));
  }, pool.heartbeatSeconds * 1000);
  try {
    console.log(new Date(started).toISOString(), JSON.stringify({ stage: "claimed", lane, priority: job.priority, waitMs }));
    if (await realpath(join(work, "v1")) !== join(work, "v1")) throw new Error("Invalid work directory");
    const result = await convert(work, item, fetch, lane);
    if (result?.originalBytes) throw new Error("Source changed lanes");
    const previewOnly = !!result?.previewOnly;
    const bytes = previewOnly ? 0 : await regularSize(work, item.file);
    if (lane === "large" && bytes > largeTargetBytes) throw new Error("Large video exceeded target");
    if (previewOnly && lane !== "large") throw new Error("Unexpected preview");
    await regularSize(work, item.preview);
    await writeFile(join(work, "result.json"), JSON.stringify({ id, lane, bytes, previewOnly, policy }));
    if (!await move(work, join(dir, "completed"))) throw new Error("Lost lease");
    const elapsed = Date.now() - started;
    console.log(new Date().toISOString(), JSON.stringify({ stage: "completed", lane, convertMs: elapsed < 0 ? null : elapsed }));
    return "completed";
  } catch (error) {
    const reason = /^(?:curl|ffmpeg|ffprobe|cwebp) \((?:timeout|\d+)\)/.exec(error.message)?.[0] ?? "conversion failed";
    console.error("failed", id, file, reason);
    await writeFile(join(work, "error.json"), JSON.stringify({ id, time: Date.now(), error: reason })).catch(missing);
    await move(work, join(dir, "failed"));
    return "failed";
  } finally {
    clearInterval(beat);
  }
}

export async function drainRound(root, id, allowed, concurrency, convert = prepare, only) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || !allowed.length || allowed.some(x => !lanes.includes(x))) {
    throw new Error("Invalid pool settings");
  }
  const count = { completed: 0, failed: 0 };
  const paused = () => stat(join(root, "queue", ".paused")).catch(missing);
  if (await paused()) return count;
  const tasks = [];
  for (const [file, { dir, state }] of await scan(root)) {
    if ((only && !only.has(file)) || !state.startsWith("pending-") || !allowed.includes(state.slice(8))) continue;
    const meta = await readJob(dir).catch(missing);
    if (meta) tasks.push({ ...meta, file, dir, lane: state.slice(8) });
  }
  tasks.sort(jobOrder(Date.now()));
  await Promise.all(tasks.slice(0, concurrency).map(async ({ file, dir, lane }) => {
    if (await paused()) return;
    const result = await processOne(file, dir, lane, id, convert);
    if (result) count[result]++;
  }));
  return count;
}

export async function drain(root, id, allowed, concurrency, convert = prepare, only) {
  const count = { completed: 0, failed: 0 };
  while (count.failed < 10) {
    const next = await drainRound(root, id, allowed, concurrency, convert, only);
    if (!next.completed && !next.failed) break;
    count.completed += next.completed;
    count.failed += next.failed;
  }
  return count;
}
