// Local-only handoff. This process never mounts the queue or opens upload credentials.
import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { atomicWrite, batchId, locked, readDiscovery, readState, validEvent } from "./media-state.mjs";

const endpoint = "https://ke-wan-ji.yiche.workers.dev/api/media/changes?after=";

async function credentials(home) {
  const path = join(home, ".config/ke-wan-ji/media-changes.env");
  const info = await lstat(path);
  if (!info.isFile() || (info.mode & 0o777) !== 0o600) throw new Error("media-changes.env must be 0600");
  const token = /^MEDIA_CHANGES_TOKEN=([a-zA-Z0-9._~+/-]+=*)\r?\n?$/.exec(await readFile(path, "utf8"))?.[1];
  if (!token) throw new Error("Invalid media changes configuration");
  return token;
}

function validate(page, after) {
  const { cursor, items, has_more } = page ?? {};
  if (!batchId(cursor) || !Array.isArray(items) || items.length > 1000 || typeof has_more !== "boolean" ||
      (after !== "latest" && cursor < after) ||
      ((after === "latest" || cursor === after) && (has_more || items.length)) ||
      !items.every(item => validEvent(item) && item.batch_id === cursor && item.imported_at === items[0].imported_at) ||
      new Set(items.map(i => i.postid)).size !== items.length) {
    throw new Error("Invalid media changes page");
  }
  return page;
}

export async function discover({ home = homedir(), request = fetch, now = Date.now, check = false, write = atomicWrite } = {}) {
  const root = join(home, ".local/share/ke-wan-ji-media");
  const token = await credentials(home);
  const start = now();
  let pages = 0;
  async function get(after) {
    const response = await request(endpoint + after, {
      headers: { Authorization: "Bearer " + token }, redirect: "error",
      signal: AbortSignal.timeout(Math.max(1, Math.min(10_000, start + 45_000 - now()))),
    });
    if (response.status === 409 && after !== "latest") return null;
    if (!response.ok) throw new Error("Media changes HTTP " + response.status);
    pages++;
    return validate(await response.json(), after);
  }
  if (check) return { cursor: (await get("latest")).cursor, pages };

  return locked(root, "discovery.lock.sqlite", async () => {
    const path = join(root, "discovery.json");
    const batches = [];
    let data = await readDiscovery(root, true);
    const ack = await readState(root);
    const same = data && ack?.epoch === data.epoch;
    if (same && ack.appliedBatchId > data.lastBatchId) data = null;
    do {
      const page = data && await get(data.lastBatchId);
      if (!page) {
        const { cursor } = await get("latest");
        data = { version: 1, epoch: randomUUID(), lastBatchId: cursor, pending: {} };
        await write(path, data);
        break;
      }
      let changed = page.cursor !== data.lastBatchId;
      for (const item of page.items) data.pending[item.postid] = { ...item, discoveredAt: now() };
      if (same) {
        for (const [id, item] of Object.entries(data.pending)) {
          if (item.batch_id <= ack.appliedBatchId) {
            delete data.pending[id];
            changed = true;
          }
        }
      }
      data.lastBatchId = page.cursor;
      if (changed) await write(path, data);
      if (page.items.length) {
        const delay = now() - Date.parse(page.items[0].imported_at);
        const added = page.items.filter(item => item.kind === "added").length;
        batches.push({ cursor: page.cursor, added, updated: page.items.length - added, delayMs: delay < 0 ? null : delay });
      }
      if (!page.has_more) break;
    } while (now() - start < 45_000);
    return { cursor: data.lastBatchId, pages, pending: Object.keys(data.pending).length, ms: now() - start, batches };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const { values } = parseArgs({ options: { once: { type: "boolean" }, check: { type: "boolean" } } });
  if (!!values.check === !!values.once) throw new Error("Use --once or --check");
  try {
    const result = await discover({ check: values.check });
    console.log(new Date().toISOString(), JSON.stringify(result));
  } catch (error) {
    const reason = /^(Media changes HTTP \d{3}|media-changes.env must be 0600|Invalid media changes (page|configuration))$/.test(error.message)
      ? error.message : "Media discovery unavailable";
    console.error(new Date().toISOString(), reason);
    process.exitCode = 1;
  }
}
