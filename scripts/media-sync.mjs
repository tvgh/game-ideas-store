// Run with Node 24, ffmpeg, ffprobe and cwebp on the Mac mini.
// The command is opt-in. No upload happens during builds, tests, or API writes.
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { openAsBlob } from "node:fs";
import { mediaKeys } from "../web/src/lib/media.ts";
import { GB, mediaLimits, maxStorageBytes, maxVideoBytes, mediaPool as pool, largeTargetBytes } from "../web/src/lib/media-limits.ts";
import { prepare, run } from "./media-convert.mjs";
import { defaultRoot, openQueue, enqueue, expire, scan, drain, retire, readJob, readResult,
  setPaused, regularSize, policy } from "./media-queue.mjs";

const root = join(homedir(), ".local/share/ke-wan-ji-media");
const staging = defaultRoot;
const archive = join(staging, "archive");
const stateFile = join(root, "state.json");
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
  const response = await fetch("https://www.gameidea.net" + path, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error("catalog HTTP " + response.status);
  return response.json();
}

export async function readCatalog(total, request = get) {
  // /save allows backdated posts. On growth, scan every page in posted order.
  const rows = new Map();
  let cursor = null;
  do {
    const params = new URLSearchParams({ limit: "100", fresh: "1" });
    if (cursor) params.set("cursor", cursor);
    const page = await request("/ideas?" + params);
    if (page.total !== total || !page.ideas.length) throw new Error("catalog changed or incomplete");
    for (const row of page.ideas) {
      if (rows.has(row.postid)) throw new Error("duplicate page");
      rows.set(row.postid, row.media_url);
    }
    cursor = page.next_cursor;
  } while (cursor);
  if (rows.size !== total) throw new Error("catalog incomplete");
  return uniqueMedia(rows.values());
}

async function storageClient() {
  if ((await stat(config)).mode & 0o077) throw new Error("Upload credentials must be private");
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
  let cursor = null;
  let budget;
  do {
    const page = await storage("sync" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""));
    if (Object.entries(mediaLimits).some(([key, value]) => page.limits?.[key] !== value)) {
      throw new Error("Mac mini 与媒体 Worker 容量配置不一致，已暂停同步。请核对 media-limits.ts。");
    }
    for (const [key, size] of page.objects) objects.set(key, size);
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

async function sync({ pilot, prepareOnly, force }) {
  const prev = JSON.parse(await readFile(stateFile, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return "{}";
  }));
  const now = Date.now();
  let total;
  let items;
  let fullScanAfter = now + day;
  const jobs = await scan(staging);
  if (pilot) {
    items = uniqueMedia((await readFile(pilot, "utf8")).trim().split(/\s+/));
    if (!items.length || items.length > 10) throw new Error("pilot needs 1–10 supported URLs");
  } else {
    ({ total } = await get("/stats"));
    if (!Number.isSafeInteger(total) || total < 1) throw new Error("invalid catalog total");
    let ready = false;
    for (const [key, job] of jobs) {
      if (await expire(job)) {
        console.warn("expired", key);
        job.state = "failed";
      }
      if (job.state.startsWith("processing-") || job.state === "pending-large") continue;
      if (!(prev.retries?.[key] > now)) ready = true;
    }
    if (!force && prev.policy === policy && now < prev.checkAfter &&
        (prev.stopped || (prev.total === total && !ready))) return;
    // Completed remote jobs must wake the uploader even without a new post.
    // Reuse only previously approved pending URLs until the next full scan.
    if (!force && prev.policy === policy && prev.total === total && now < prev.fullScanAfter &&
        Array.isArray(prev.pendingUrls)) {
      const cached = uniqueMedia(prev.pendingUrls);
      const known = new Set(cached.map(item => item.file));
      if ([...jobs.keys()].every(key => known.has(key))) {
        items = cached;
        fullScanAfter = prev.fullScanAfter;
      }
    }
    items ??= await readCatalog(total);
  }
  if (prepareOnly) {
    for (const item of items) await prepare(staging, item);
    return;
  }
  const storage = await storageClient();
  const { objects, bytes, budget, previewOnly } = await inventory(storage);
  const ignored = new Set(prev.ignored ?? []);
  // Reconsider legacy originalOnly entries under the new routing policy.
  const retries = { ...prev.retries };
  const pending = missing(items, objects, previewOnly, ignored);
  const eligible = new Map(items.filter(i => !ignored.has(i.file)).map(i => [i.file, i]));
  const needed = new Set(pending.map(i => i.file));
  const attempts = new Map();
  for (const [file, job] of jobs) {
    if (job.state.startsWith("processing-") || (pilot && !eligible.has(file))) continue;
    if (!eligible.has(file) || (!needed.has(file) && job.state !== "completed")) {
      await retire(job.dir, job.state);
      delete retries[file];
      continue;
    }
    const meta = await readJob(job.dir);
    if (job.state === "failed") {
      if (!retries[file]) retries[file] = now + 1000 * (meta.attempt ? pool.repeatRetrySeconds : pool.retrySeconds);
      if (!force && retries[file] > now) continue;
      attempts.set(file, meta.attempt + 1);
      await retire(job.dir, job.state);
    } else if (job.state.startsWith("pending-") && meta.policy !== policy) {
      await retire(job.dir, job.state);
    }
  }
  if (!pilot) for (const key of Object.keys(retries)) {
    if (!needed.has(key) && !jobs.has(key)) delete retries[key];
  }
  let used = budget.bytes;
  let warningGB = prev.warningGB ?? 0;
  let stopped = false;
  let cloudLimit = false;
  let failures = 0;
  let uploaded = 0;
  let coversOnly = 0;
  console.log(new Date().toISOString(), { total, items: items.length, pending: pending.length,
    ignored: ignored.size, previewOnly: previewOnly.size, bytes, budget });
  async function checkWarning(level) {
    const crossed = level > warningGB;
    warningGB = level;
    if (crossed) {
      const detail = level === firstWarningGB ? "即将用尽免费存储额度。" : "请检查剩余容量。";
      await notify(`R2 媒体预留已达 ${level} GB，${detail}超过 ${maxStorageGB} GB 的上传将暂停。`);
    }
  }
  await checkWarning(quota(used, 0).warningGB);
  if (used >= maxStorageBytes && pending.length) stopped = true;

  function retry(file, error) {
    console.error("failed", file, error.message);
    if (error.message === "Media storage HTTP 429") {
      cloudLimit = true;
      stopped = true;
      return;
    }
    retries[file] = Date.now() + (retries[file] ? pool.repeatRetrySeconds : pool.retrySeconds) * 1000;
    failures++;
  }
  async function reserve(size) {
    const next = quota(used, size);
    if (stopped || next.stop) {
      stopped = true;
      return false;
    }
    used += size;
    await checkWarning(next.warningGB);
    return true;
  }
  const tried = new Set();
  async function publish(jobs) {
    for (const [file, job] of jobs) {
      if (job.state !== "completed" || !eligible.has(file) || tried.has(file) || (!force && retries[file] > now)) continue;
      if (stopped || failures >= 10) break;
      tried.add(file);
      try {
        const plan = await publishResult(eligible.get(file), job.dir, objects, reserve, storage);
        if (!plan) break;
        if (plan.previewOnly) coversOnly++;
        delete retries[file];
        if (plan.uploads.length) uploaded++;
        needed.delete(file);
      } catch (error) {
        retry(file, error);
      }
    }
  }
  // Deliver remote completions before starting another batch of local work.
  await publish(jobs);
  if (!stopped) {
    await setPaused(staging, false);
    const tasks = pending.filter(i => needed.has(i.file) && (force || !(retries[i.file] > now)));
    async function dispatch() {
      while (tasks.length && failures < 10) {
        const item = tasks.shift();
        try {
          if (await enqueue(staging, item, attempts.get(item.file))) delete retries[item.file];
        } catch (error) {
          retry(item.file, error);
        }
      }
    }
    await Promise.all(Array.from({ length: pool.macConcurrency }, dispatch));
    const result = await drain(staging, "macmini", ["images", "small"], pool.macConcurrency,
      prepare, pilot ? new Set(eligible.keys()) : undefined);
    failures += result.failed;
    await publish(await scan(staging));
  }
  if (stopped) await setPaused(staging, true);
  if (stopped && (!prev.stopped || now >= prev.checkAfter)) {
    await notify(cloudLimit
      ? "媒体云端额度触发保护，本轮暂停。请检查当日操作次数和已预留的存储空间。"
      : `R2 媒体上传已暂停，新增文件将超过 ${maxStorageGB} GB。请检查存储用量。`);
  }
  console.log(new Date().toISOString(), { uploaded, coversOnly,
    failures, stopped, queued: (await scan(staging)).size, reservedBytes: used });
  if (!pilot) {
    let checkAfter = stopped ? Date.now() + day : fullScanAfter;
    if (!stopped) {
      if (failures >= 10) checkAfter = Date.now() + pool.macIntervalSeconds * 1000;
      for (const when of Object.values(retries)) checkAfter = Math.min(checkAfter, when);
    }
    await writeFile(stateFile + ".tmp", JSON.stringify({
      total, checkAfter, warningGB, stopped, retries, ignored: [...ignored], policy,
      fullScanAfter, pendingUrls: items.filter(item => needed.has(item.file)).map(item => item.url),
    }));
    await rename(stateFile + ".tmp", stateFile);
  }
  if (failures || stopped) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const { values } = parseArgs({ options: {
    pilot: { type: "string" }, sync: { type: "boolean" }, force: { type: "boolean" },
    "prepare-only": { type: "boolean" },
  } });
  if ((!values.sync && !values.pilot) || (values["prepare-only"] && !values.pilot)) {
    throw new Error("Use --sync or --pilot URL_FILE [--prepare-only]");
  }
  await openQueue(staging);
  if (values["prepare-only"]) await mkdir(join(staging, "v1"), { recursive: true });
  // An OS-backed lock is released even after a crash or reboot.
  const lock = new DatabaseSync(join(root, "lock.sqlite"));
  try {
    lock.exec("BEGIN IMMEDIATE");
    await sync({ pilot: values.pilot, prepareOnly: values["prepare-only"], force: values.force });
  } finally {
    lock.close();
  }
}
