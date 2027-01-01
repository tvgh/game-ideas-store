// Run with Node 24, ffmpeg, ffprobe and cwebp on the Mac mini.
// The command is opt-in. No upload happens during builds, tests, or API writes.
import { lstat, mkdir, readFile, rename, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { openAsBlob } from "node:fs";
import { mediaKeys } from "../web/src/lib/media.ts";
import { GB, mediaLimits, maxStorageBytes, maxVideoBytes, mediaPool as pool, largeTargetBytes } from "../web/src/lib/media-limits.ts";
import { prepare, run } from "./media-convert.mjs";
import { applySnapshot, locked, postId, readDiscovery, readState, references, saveState, sourceOf } from "./media-state.mjs";
import { defaultRoot, openQueue, enqueue, expire, scan, drainRound, jobOrder, reschedule, retire, readJob, readResult,
  setPaused, regularSize, policy } from "./media-queue.mjs";

const root = join(homedir(), ".local/share/ke-wan-ji-media");
const staging = defaultRoot;
const archive = join(staging, "archive");
const config = join(homedir(), ".config/ke-wan-ji/media-upload.env");
const remote = "https://media.gameidea.net/";
const day = 86400000;
const { firstWarningGB, secondWarningGB, maxStorageGB } = mediaLimits;

export function uniqueMedia(urls) {
  const items = new Map();
  for (const raw of urls) {
    const keys = mediaKeys(raw);
    if (!keys || items.has(keys.file)) continue;
    // Pass only canonical URLs to curl. Never follow an external redirect.
    const url = new URL(raw);
    url.hash = "";
    items.set(keys.file, { ...keys, url: url.href });
  }
  return [...items.values()];
}

export function missing(items, objects, previewOnly = new Set(), ignored = new Set()) {
  return items.filter(item => !ignored.has(item.file) &&
    (!objects.get(item.preview) || (!objects.get(item.file) && !(item.video && previewOnly.has(item.preview)))));
}

export function uploadPlan(item, fileSize, objects) {
  const previewOnly = item.video && !objects.get(item.file) && fileSize > maxVideoBytes;
  const keys = previewOnly ? [item.preview] : [item.file, item.preview];
  return { previewOnly, uploads: keys.filter(key => !objects.get(key)) };
}

export async function archivePrepared(paths, from = staging, to = archive) {
  for (const path of paths) {
    await mkdir(join(to, "v1"), { recursive: true });
    try {
      await rename(join(from, path), join(to, path));
    } catch (error) {
      // Resume a partially archived pair after a crash.
      if (error.code !== "ENOENT") throw error;
      await regularSize(to, path);
    }
  }
}

export function quota(used, additional) {
  const next = used + additional;
  const warningGB = next >= secondWarningGB * GB ? secondWarningGB :
    next >= firstWarningGB * GB ? firstWarningGB : 0;
  return { stop: next > maxStorageBytes, warningGB };
}

async function get(path) {
  const response = await fetch("https://www.gameidea.net" + path, { redirect: "error", signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error("catalog HTTP " + response.status);
  return response.json();
}

export async function catalogRows(total, request = get) {
  if (!Number.isSafeInteger(total) || total < 0) throw new Error("Invalid catalog total");
  const rows = new Map();
  const cursors = new Set();
  let cursor = null;
  do {
    const params = new URLSearchParams({ limit: "100", fresh: "1" });
    if (cursor) params.set("cursor", cursor);
    const page = await request("/ideas?" + params);
    if (page.total !== total || !Array.isArray(page.ideas) || (total && !page.ideas.length)) {
      throw new Error("catalog changed or incomplete");
    }
    for (const row of page.ideas) {
      if (!postId(row.postid) || (row.media_url != null && typeof row.media_url !== "string")) {
        throw new Error("Invalid catalog row");
      }
      if (rows.has(row.postid)) throw new Error("duplicate page");
      rows.set(row.postid, row.media_url);
    }
    cursor = page.next_cursor;
    if (cursor !== null && (typeof cursor !== "string" || !cursor || cursors.has(cursor) || rows.size >= total)) {
      throw new Error("catalog incomplete");
    }
    cursors.add(cursor);
  } while (cursor);
  if (rows.size !== total) throw new Error("catalog incomplete");
  return rows;
}

export async function readCatalog(total, request = get) {
  return uniqueMedia((await catalogRows(total, request)).values());
}

export async function storageClient() {
  const info = await lstat(config);
  if (!info.isFile() || (info.mode & 0o077)) throw new Error("Upload credentials must be private");
  const token = /^MEDIA_SYNC_TOKEN=([a-f0-9]{64})$/.exec((await readFile(config, "utf8")).trim())?.[1];
  if (!token) throw new Error("Invalid media upload configuration");
  return async function storage(path, file, previewOnly = false) {
    const body = file ? await openAsBlob(file) : undefined;
    const response = await fetch(remote + path, {
      method: body ? "PUT" : "GET", body, redirect: "error",
      headers: { Authorization: "Bearer " + token, ...(previewOnly ? { "X-Preview-Only": "1" } : {}) },
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok) throw new Error("Media storage HTTP " + response.status);
    const result = await response.json();
    if (body && result.size !== body.size) throw new Error("Upload size mismatch");
    return result;
  };
}

export async function inventory(storage) {
  const objects = new Map();
  const previewOnly = new Set();
  const cursors = new Set();
  let cursor = null;
  let budget;
  do {
    const page = await storage("sync" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""));
    if (Object.entries(mediaLimits).some(([key, value]) => page.limits?.[key] !== value)) {
      throw new Error("Mac mini 与媒体 Worker 容量配置不一致，已暂停同步。请核对 media-limits.ts。");
    }
    if (page.cursor !== null && (typeof page.cursor !== "string" || !page.cursor || cursors.has(page.cursor))) {
      throw new Error("Incomplete budget inventory");
    }
    cursors.add(page.cursor);
    for (const [key, size] of page.objects) {
      if (objects.has(key) || !Number.isSafeInteger(size) || size < 0) throw new Error("Invalid budget inventory");
      objects.set(key, size);
    }
    for (const key of page.previewOnly ?? []) previewOnly.add(key);
    budget = page.budget;
    cursor = page.cursor;
  } while (cursor);
  const bytes = [...objects.values()].reduce((sum, size) => sum + size, 0);
  if (!Number.isSafeInteger(budget.bytes) || bytes > budget.bytes) throw new Error("Check remote budget");
  return { objects, bytes, budget, previewOnly };
}

async function notify(message) {
  console.warn(new Date().toISOString(), message);
  await run("osascript", ["-e", 'display notification "' + message + '" with title "游戏点子 · 媒体同步"'])
    .catch(() => {});
}

// The coordinator is the only process with a catalog and R2 credentials.
// Match every result against canonical catalog keys, never a path from the queue.
export async function publishResult(item, dir, objects, reserve, storage, archiveDir = archive) {
  const work = join(dir, "completed");
  const result = await readResult(dir);
  if (result.policy !== policy) throw new Error("Result policy mismatch");
  if (result.previewOnly && (!item.video || result.lane !== "large")) throw new Error("Invalid poster-only result");
  const plan = uploadPlan(item, result.previewOnly ? Infinity : result.bytes, objects);
  const paths = result.previewOnly ? [item.preview] : [item.file, item.preview];
  if (result.previewOnly && plan.uploads.includes(item.file)) throw new Error("Missing MP4");
  let total = 0;
  for (const path of paths) {
    let size;
    try {
      size = await regularSize(work, path);
    } catch (error) {
      if (error.code !== "ENOENT" || plan.uploads.length) throw error;
      size = await regularSize(archiveDir, path);
    }
    if (path === item.file && (size !== result.bytes || (result.lane === "large" && size > largeTargetBytes))) {
      throw new Error("Invalid result size");
    }
    if (plan.uploads.includes(path)) total += size;
  }
  if (total && !await reserve(total)) return null;
  for (const path of plan.uploads) await storage(path, join(work, path), plan.previewOnly);
  await archivePrepared(paths, work, archiveDir);
  await retire(dir);
  return plan;
}

// Beijing 04:00 is 20:00 UTC on the previous date.
function scanBoundary(time) {
  const offset = 4 * 3600_000;
  return Math.floor((time + offset) / day) * day - offset;
}

async function reconcile(request, previous, snapshot) {
  const before = await request("/stats");
  const rows = await catalogRows(before.total, request);
  const after = await request("/stats");
  if (before.total !== after.total || before.last_updated !== after.last_updated ||
      (before.last_updated !== null && typeof before.last_updated !== "string")) {
    throw new Error("Catalog changed during reconciliation");
  }
  const sources = {};
  for (const [id, url] of rows) {
    const source = sourceOf(url);
    if (!source) continue;
    const known = previous?.[id];
    const event = snapshot.pending[id];
    const meta = known ?? (event && sourceOf(event.media_url, event.batch_id, event.kind === "added" ? 1 : 2));
    if (meta && mediaKeys(source.url).file === mediaKeys(meta.url).file) {
      source.batchId = meta.batchId;
      source.priority = meta.priority;
    }
    sources[id] = source;
  }
  return { sources, total: rows.size, epoch: snapshot.epoch, appliedBatchId: snapshot.lastBatchId };
}

function ready(state, jobs, now) {
  const due = key => !(state.retries[key] > now);
  const known = jobs.size ? references(state.sources) : new Map();
  for (const [file, job] of jobs) {
    if (!known.has(file)) continue;
    if (job.state.startsWith("processing-") || job.state === "pending-large") continue;
    if (due(file)) return true;
  }
  if (state.backoffUntil > now) return false;
  return state.pendingUrls.some(url => {
    const key = mediaKeys(url).file;
    return !jobs.has(key) && due(key);
  }) || Object.keys(state.retries).some(key => !jobs.has(key) && due(key));
}

export async function sync(options = {}) {
  const local = options.root ?? root;
  return locked(local, "lock.sqlite", () => coordinate(local, options.staging ?? staging, options));
}

async function coordinate(local, nas, {
  pilot, prepareOnly, force, request = get, storage, probe, convert = prepare, alert = notify, now = Date.now,
}) {
  const start = now();
  const state = await readState(local, !pilot) ?? {};
  const counts = { failures: 0, uploaded: 0, coversOnly: 0, stopped: !!state.stopped,
    catalogPages: 0, lists: 0, listMs: 0, puts: 0 };
  const persist = async () => {
    if (!pilot) await saveState(local, state);
  };
  const ignored = new Set(state.ignored ?? []);
  const retries = state.retries ??= {};
  let snapshot, baseline, pilotItems;
  let changed = false;
  if (pilot) {
    pilotItems = uniqueMedia((await readFile(pilot, "utf8")).trim().split(/\s+/));
    if (!pilotItems.length || pilotItems.length > 10) throw new Error("pilot needs 1–10 supported URLs");
  } else {
    snapshot = await readDiscovery(local);
    if (!snapshot) throw new Error("Waiting for discovery baseline");
    baseline = state.epoch === snapshot.epoch && state.appliedBatchId <= snapshot.lastBatchId;
    // The commit transfers responsibility before NAS, catalog, or storage can fail.
    if (baseline && applySnapshot(state, snapshot)) {
      changed = true;
      await persist();
    }
  }

  if (state.stopped && (pilot || start < state.checkAfter)) return counts;
  await openQueue(nas);
  if (prepareOnly) {
    await mkdir(join(nas, "v1"), { recursive: true });
    for (const item of pilotItems) await convert(nas, item);
    return counts;
  }
  const paused = await stat(join(nas, "queue/.paused")).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (paused && !state.stopped) {
    // A lost coordinator file must not also erase a previous quota stop.
    counts.stopped = state.stopped = true;
    state.checkAfter = start + day;
    await persist();
    return counts;
  }
  let jobs = await scan(nas);
  let full;
  if (!pilot) {
    const due = !baseline || force || state.policy !== policy || state.lastFullScan < scanBoundary(start);
    if (due) {
      try {
        full = await reconcile(path => {
          if (path.startsWith("/ideas?")) counts.catalogPages++;
          return request(path);
        }, baseline ? state.sources : null, snapshot);
      } catch (error) {
        if (!baseline) throw error;
        counts.failures++;
      }
    }
    if (baseline) {
      for (const job of jobs.values()) if (await expire(job, start)) job.state = "failed";
      if (changed && !full && jobs.size) {
        // A shared large file may gain priority without needing any cloud calls.
        const files = references(state.sources);
        for (const [file, job] of jobs) {
          if (job.state === "pending-large" && files.has(file)) {
            await reschedule(job.dir, await readJob(job.dir), files.get(file));
          }
        }
      }
    }
    if (!full && !state.stopped && !ready(state, jobs, start) &&
        !(changed && state.pendingUrls.length && state.backoffUntil > start)) return counts;
  }

  async function pause(cloudLimit) {
    counts.stopped = state.stopped = true;
    state.checkAfter = now() + day;
    await persist();
    await setPaused(nas, true);
    await alert(cloudLimit
      ? "媒体云端额度触发保护，本轮暂停。请检查当日操作次数和已预留的存储空间。"
      : `R2 媒体上传已暂停，新增文件将超过 ${maxStorageGB} GB。请检查存储用量。`);
    return counts;
  }

  storage ??= await storageClient();
  let stock;
  const listStart = now();
  try {
    stock = await inventory(path => {
      counts.lists++;
      return storage(path);
    });
  } catch (error) {
    if (error.message === "Media storage HTTP 429") return pause(true);
    throw error;
  } finally {
    counts.listMs = now() - listStart;
  }
  const { objects, previewOnly, budget } = stock;
  if (full) {
    // Only a complete catalog AND complete inventory can replace this baseline.
    Object.assign(state, full, { lastFullScan: start, policy, pendingUrls: [] });
    delete state.fullScanAfter;
  }
  let used = budget.bytes;
  async function checkWarning() {
    const { warningGB } = quota(used, 0);
    if (warningGB > (state.warningGB ?? 0)) {
      const detail = warningGB === firstWarningGB ? "即将用尽免费存储额度。" : "请检查剩余容量。";
      await alert(`R2 媒体预留已达 ${warningGB} GB，${detail}超过 ${maxStorageGB} GB 的上传将暂停。`);
    }
    state.warningGB = warningGB;
  }
  await checkWarning();

  let eligible, needed;
  function plan(all = false) {
    eligible = pilot ? new Map(pilotItems.map(item => [item.file, item])) : references(state.sources);
    for (const key of ignored) eligible.delete(key);
    const keys = all || pilot ? [...eligible.keys()] :
      [...new Set([...state.pendingUrls.map(url => mediaKeys(url).file), ...jobs.keys(), ...Object.keys(retries)])];
    const candidates = keys.map(key => eligible.get(key)).filter(Boolean);
    needed = new Map(missing(candidates, objects, previewOnly).map(item => [item.file, item]));
    if (!pilot) for (const file of Object.keys(retries)) {
      if (!eligible.has(file) || (!needed.has(file) && !jobs.has(file))) delete retries[file];
    }
  }
  async function checkpoint() {
    state.pendingUrls = [...needed.values()].map(item => item.url);
    await persist();
  }
  async function refresh() {
    if (pilot) return;
    const next = await readDiscovery(local);
    if (!next || next.epoch !== state.epoch || next.lastBatchId < state.appliedBatchId) {
      throw new Error("Discovery baseline changed");
    }
    if (applySnapshot(state, next)) {
      plan();
      await checkpoint();
    }
  }

  plan(!!full);
  await checkpoint();
  await refresh();
  if (used >= maxStorageBytes && needed.size) return pause(false);
  counts.stopped = state.stopped = false;
  delete state.checkAfter;
  await checkpoint();

  async function reserve(size) {
    if (quota(used, size).stop) {
      await pause(false);
      return false;
    }
    used += size;
    await checkWarning();
    return true;
  }
  async function retry(file, error, repeated = false) {
    if (error?.message === "Media storage HTTP 429") return pause(true);
    retries[file] = now() + (repeated || retries[file] ? pool.repeatRetrySeconds : pool.retrySeconds) * 1000;
    counts.failures++;
    await checkpoint();
  }
  const limitReached = () => counts.stopped || counts.failures >= 10;
  const tried = new Set();
  const conflicts = new Set();
  const attempts = new Map();
  async function inspect() {
    for (const [file, job] of jobs) {
      if (job.state.startsWith("processing-") || (!full && !eligible.has(file))) continue;
      if (!eligible.has(file) || (!needed.has(file) && job.state !== "completed")) {
        await retire(job.dir, job.state);
        jobs.delete(file);
        delete retries[file];
        continue;
      }
      const meta = await readJob(job.dir);
      if (job.state === "failed") {
        if (!retries[file]) await retry(file, null, meta.attempt > 0);
        if (retries[file] > now()) continue;
        attempts.set(file, meta.attempt + 1);
      } else if (meta.policy === policy || job.state === "completed") {
        if (!pilot && job.state.startsWith("pending-")) await reschedule(job.dir, meta, eligible.get(file));
        continue;
      }
      await retire(job.dir, job.state);
      jobs.delete(file);
    }
  }
  async function publish() {
    for (const [file, job] of jobs) {
      if (limitReached()) break;
      if (job.state !== "completed" || tried.has(file) || retries[file] > now()) continue;
      await refresh();
      const item = eligible.get(file);
      if (!item) continue;
      tried.add(file);
      try {
        const put = async (key, path, flag) => {
          await refresh();
          if (!eligible.has(file)) throw new Error("Source retired");
          counts.puts++;
          const result = await storage(key, path, flag);
          objects.set(key, result.size);
          if (flag) previewOnly.add(key);
        };
        const result = await publishResult(item, job.dir, objects, reserve, put, join(nas, "archive"));
        if (!result) break;
        if (result.previewOnly) counts.coversOnly++;
        if (result.uploads.length) counts.uploaded++;
        needed.delete(file);
        jobs.delete(file);
        delete retries[file];
      } catch (error) {
        if (eligible.has(file)) await retry(file, error);
      }
      await checkpoint();
    }
  }

  async function dispatch() {
    const time = now();
    const tasks = [];
    for (const [file, item] of needed) {
      if (jobs.has(file) || conflicts.has(file) || retries[file] > time) continue;
      const priority = retries[file] ? 3 : item.priority ?? 4;
      tasks.push({ file, priority, batchId: item.batchId ?? 0, queued: retries[file] ?? time });
    }
    tasks.sort(jobOrder(time));
    const group = tasks.slice(0, Math.min(pool.macConcurrency, 10 - counts.failures));
    // Probe concurrently, serialize state commits to avoid overwriting a newer retry.
    const results = await Promise.allSettled(group.map(meta =>
      enqueue(nas, needed.get(meta.file), attempts.get(meta.file), probe, meta)));
    for (const [index, result] of results.entries()) {
      const file = group[index].file;
      if (result.status === "rejected") await retry(file, result.reason);
      else if (result.value) delete retries[file];
      // A stale NAS listing or an incomplete directory must not spin this round.
      else conflicts.add(file);
    }
    return group.length;
  }

  await inspect();
  await publish();
  if (!limitReached() && !pilot && paused) await setPaused(nas, false);
  while (!limitReached()) {
    const dispatched = await dispatch();
    if (limitReached()) break;
    const claimable = new Set([...needed.keys()].filter(file => !(retries[file] > now())));
    const result = await drainRound(nas, "macmini", ["images", "small"], pool.macConcurrency, convert, claimable);
    if (!dispatched && !result.completed && !result.failed) break;
    jobs = await scan(nas);
    await refresh();
    await inspect();
    await publish();
  }
  if (counts.failures >= 10) state.backoffUntil = now() + pool.macIntervalSeconds * 1000;
  else if (now() >= state.backoffUntil) delete state.backoffUntil;
  await checkpoint();
  return { ...counts, queued: jobs.size, pending: needed.size, full: !!full, cursor: state.appliedBatchId, ms: now() - start };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const { values } = parseArgs({ options: {
    pilot: { type: "string" }, sync: { type: "boolean" }, force: { type: "boolean" },
    "prepare-only": { type: "boolean" },
  } });
  if (!!values.sync === !!values.pilot || (values["prepare-only"] && !values.pilot)) {
    throw new Error("Use --sync or --pilot URL_FILE [--prepare-only]");
  }
  try {
    const result = await sync({ pilot: values.pilot, prepareOnly: values["prepare-only"], force: values.force });
    console.log(new Date().toISOString(), JSON.stringify(result));
    if (result.failures || result.stopped) process.exitCode = 1;
  } catch (error) {
    const reason = /^(Media storage HTTP \d{3}|catalog HTTP \d{3}|Waiting for discovery baseline|Discovery baseline changed)$/.test(error.message)
      ? error.message : "Media synchronization unavailable";
    console.error(new Date().toISOString(), reason);
    process.exitCode = 1;
  }
}
