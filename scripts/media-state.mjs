// Each process owns one file and one local lock. Readers never edit the other file.
import { randomUUID } from "node:crypto";
import { chmod, copyFile, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mediaKeys } from "../web/src/lib/media.ts";

export async function locked(root, name, run) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(root, name));
  try {
    db.exec("BEGIN IMMEDIATE");
    return await run();
  } finally {
    db.close();
  }
}

export async function atomicWrite(path, data, commit = rename) {
  const tmp = path + "." + randomUUID() + ".tmp";
  const handle = await open(tmp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(data));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await commit(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

const record = x => !!x && typeof x === "object" && !Array.isArray(x);
export const batchId = n => Number.isSafeInteger(n) && n >= 0;
export const postId = id => typeof id === "string" && /^\d{1,30}$/.test(id);
export function validEvent(event) {
  return record(event) && postId(event.postid) && batchId(event.batch_id) && event.batch_id > 0 &&
    ["added", "updated"].includes(event.kind) && (event.media_url === null || typeof event.media_url === "string") &&
    typeof event.imported_at === "string" && Number.isFinite(Date.parse(event.imported_at)) &&
    new Date(event.imported_at).toISOString() === event.imported_at;
}

function validDiscovery(data) {
  return record(data) && data.version === 1 && typeof data.epoch === "string" && data.epoch &&
    batchId(data.lastBatchId) && record(data.pending) && Object.entries(data.pending).every(([id, event]) =>
      validEvent(event) && event.postid === id && event.batch_id <= data.lastBatchId && batchId(event.discoveredAt));
}

function validState(data) {
  if (!record(data) || (data.retries !== undefined && (!record(data.retries) ||
      !Object.values(data.retries).every(batchId))) ||
      (data.ignored !== undefined && !Array.isArray(data.ignored)) ||
      (data.stopped !== undefined && typeof data.stopped !== "boolean")) return false;
  // Legacy state has retry and pause data but no complete reference map.
  if (data.epoch === undefined) return data.sources === undefined && data.appliedBatchId === undefined;
  return typeof data.epoch === "string" && data.epoch && batchId(data.appliedBatchId) &&
    batchId(data.lastFullScan) && Array.isArray(data.pendingUrls) && data.pendingUrls.every(url => mediaKeys(url)) &&
    record(data.sources) && Object.entries(data.sources).every(([id, source]) =>
      postId(id) && record(source) && typeof source.url === "string" && mediaKeys(source.url) &&
      batchId(source.batchId) && source.batchId <= data.appliedBatchId && [1, 2, 4].includes(source.priority));
}

async function read(path, validate, owner) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const data = JSON.parse(raw);
    if (validate(data)) return data;
  } catch {
    // JSON parse errors can contain fragments of URLs. Do not log them.
  }
  if (owner) {
    const backup = path + ".corrupt-" + randomUUID();
    await copyFile(path, backup);
    await chmod(backup, 0o600);
    await rm(path);
  }
  return null;
}

export const readDiscovery = (root, owner = false) => read(join(root, "discovery.json"), validDiscovery, owner);
export const readState = (root, owner = false) => read(join(root, "state.json"), validState, owner);
export const saveState = (root, data) => atomicWrite(join(root, "state.json"), data);

export function sourceOf(raw, batchId = 0, priority = 4) {
  if (!mediaKeys(raw)) return null;
  const url = new URL(raw);
  url.hash = "";
  return { url: url.href, batchId, priority };
}

// A file shared by several posts is one job with the best current scheduling metadata.
export function references(sources) {
  const files = new Map();
  for (const source of Object.values(sources)) {
    const keys = mediaKeys(source.url);
    const old = files.get(keys.file);
    if (!old || source.priority < old.priority ||
        (old.priority === source.priority && source.batchId > old.batchId)) {
      files.set(keys.file, { ...keys, ...source });
    }
  }
  return files;
}

export function applySnapshot(state, snapshot) {
  if (state.epoch !== snapshot.epoch || state.appliedBatchId > snapshot.lastBatchId) {
    throw new Error("Media baseline required");
  }
  if (state.appliedBatchId === snapshot.lastBatchId) return false;
  const pending = new Set(state.pendingUrls.map(url => mediaKeys(url).file));
  for (const event of Object.values(snapshot.pending)) {
    if (event.batch_id <= state.appliedBatchId) continue;
    const source = sourceOf(event.media_url, event.batch_id, event.kind === "added" ? 1 : 2);
    if (source) {
      state.sources[event.postid] = source;
      pending.add(mediaKeys(source.url).file);
    } else delete state.sources[event.postid];
  }
  const files = references(state.sources);
  state.pendingUrls = [...pending].flatMap(file => files.has(file) ? [files.get(file).url] : []);
  state.appliedBatchId = snapshot.lastBatchId;
  return true;
}
