import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as coordinator from "../scripts/media-sync.mjs";
import { atomicWrite, readState, saveState } from "../scripts/media-state.mjs";
import { claim, drain, enqueue, jobDir, openQueue, scan } from "../scripts/media-queue.mjs";
import { discover } from "../scripts/media-discover.mjs";
import { mediaLimits } from "../web/src/lib/media-limits.ts";

const a = "https://pbs.twimg.com/media/a.jpg";
const b = "https://pbs.twimg.com/media/b.jpg";
const large = "https://video.twimg.com/tweet_video/large.mp4";
const [A, B, V] = coordinator.uniqueMedia([a, b, large]);
const day = 86_400_000;
const row = (id, media_url) => ({ postid: String(id), media_url });
async function encode(work, item) {
  for (const key of [item.file, item.preview]) await writeFile(join(work, key), "data");
}

async function setup(t, rows = []) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sync-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const staging = join(root, "nas");
  await mkdir(join(staging, "archive"), { recursive: true });
  const discovery = join(root, "discovery.json");
  const data = { version: 1, epoch: "test", lastBatchId: 0, pending: {} };
  await atomicWrite(discovery, data);
  const f = {
    root, staging, rows, data, objects: new Map(), calls: [], puts: [], converted: [],
    time: Date.parse("2027-01-01T19:00:00Z"), updated: "2027-01-01T18:00:00.000Z",
    async add(id, media_url, kind = "added") {
      data.pending[id] = { ...row(id, media_url), batch_id: ++data.lastBatchId, kind,
        imported_at: new Date(f.time).toISOString(), discoveredAt: f.time };
      await atomicWrite(discovery, data);
    },
    state: () => readState(root),
    async request(path) {
      f.calls.push(path);
      if (path === "/stats") return { total: rows.length, last_updated: f.updated };
      assert.ok(path.startsWith("/ideas?limit=100&fresh=1"));
      const start = Number(new URL(path, "https://example.org").searchParams.get("cursor"));
      return { total: rows.length, ideas: rows.slice(start, start + 100),
        next_cursor: rows.length > start + 100 ? String(start + 100) : null };
    },
    async storage(key, file) {
      f.calls.push(key);
      if (key === "sync") return { limits: mediaLimits, objects: [...f.objects], cursor: null, budget: { bytes: 100_000 } };
      const size = (await stat(file)).size;
      f.puts.push(key);
      f.objects.set(key, size);
      return { size };
    },
    async convert(work, item) {
      f.converted.push(item.file);
      await encode(work, item);
    },
    run(options = {}) {
      return coordinator.sync({ root, staging, request: f.request, storage: f.storage, now: () => f.time,
        convert: f.convert, probe: () => 100_000_000, alert: () => {}, ...options });
    },
  };
  t.mock.method(Date, "now", () => f.time);
  return f;
}

test("4,385 rows plus a backfill need zero catalog requests, then 60 idle scans need zero R2 calls", async t => {
  const f = await setup(t, Array.from({ length: 4385 }, (_, i) =>
    row(i + 1, "https://pbs.twimg.com/media/photo_" + (i % 2284) + ".jpg")));
  for (const item of coordinator.uniqueMedia(f.rows.map(r => r.media_url))) {
    f.objects.set(item.file, 5);
    f.objects.set(item.preview, 1);
  }
  assert.equal(f.objects.size, 4568);
  await f.run();
  assert.equal(f.calls.filter(x => x.startsWith("/ideas")).length, 44);
  f.calls.length = 0;
  await f.add(4386, a);
  await f.run();
  assert.deepEqual(f.calls, ["sync", A.file, A.preview]);
  f.calls.length = 0;
  for (let i = 0; i < 60; i++) {
    await f.run();
    f.time += 60_000;
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.converted, [A.file]);
});

test("a media-only update keeps shared references and an unrelated active N1 lease", async t => {
  const f = await setup(t, [row(1, large), row(2, large)]);
  await f.run();
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(f.calls, []);
  const work = await claim(jobDir(f.staging, V), "large", "n1");
  await f.add(1, a, "updated");
  await f.run();
  assert.ok((await stat(work)).isDirectory());
  assert.equal((await f.state()).sources["2"].url, large);
  assert.deepEqual(f.calls, ["sync", A.file, A.preview]);
  await f.add(1, null, "updated");
  await f.run();
  assert.equal((await f.state()).sources["1"], undefined);
  assert.ok((await stat(work)).isDirectory());
});

test("N1 completion wakes upload without new posts and before local conversion", async t => {
  const f = await setup(t, [row(1, large)]);
  await f.run();
  await drain(f.staging, "n1", ["large"], 1, encode);
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(f.calls, ["sync", V.file, V.preview]);
  assert.equal((await scan(f.staging)).size, 0);
});

test("NAS offline after handoff and a crash before inventory both resume from state alone", async t => {
  const f = await setup(t);
  await f.run();
  await f.add(1, a);
  await rename(f.staging, f.staging + ".offline");
  await assert.rejects(f.run());
  assert.equal((await f.state()).appliedBatchId, 1);
  delete f.data.pending["1"];
  await atomicWrite(join(f.root, "discovery.json"), f.data);
  await rename(f.staging + ".offline", f.staging);
  await assert.rejects(f.run({ storage: () => { throw new Error("offline"); } }));
  assert.deepEqual((await f.state()).pendingUrls, [a]);
  await f.run();
  await f.run();
  assert.deepEqual(f.converted, [A.file]);
  assert.deepEqual(f.puts, [A.file, A.preview]);
});

test("04:00 Beijing boundary catches up once after days offline, preserving a manually shared source", async t => {
  const f = await setup(t, [row(1, large), row(2, large)]);
  await f.run();
  f.rows.shift();
  f.calls.length = 0;
  f.time += 3_600_000 - 1;
  await f.run();
  assert.deepEqual(f.calls, []);
  f.time++;
  await f.run();
  assert.equal((await f.state()).sources["1"], undefined);
  assert.ok((await scan(f.staging)).has(V.file));
  f.rows.length = 0;
  f.time += day * 4;
  await f.run();
  await f.run();
  assert.equal(f.calls.filter(x => x === "/stats").length, 4);
  assert.equal((await scan(f.staging)).size, 0);
});

test("failed reconciliation never retires missing jobs, but a good baseline can process new events", async t => {
  const f = await setup(t, [row(1, large)]);
  await f.run();
  const last = (await f.state()).lastFullScan;
  f.time += day;
  f.rows.splice(0, 1, row(3, null));
  await f.add(2, a);
  const result = await f.run({ request: async path => {
    if (path.startsWith("/ideas")) f.updated = "2027-01-02T10:00:00.000Z";
    return f.request(path);
  } });
  assert.ok(result.failures);
  assert.deepEqual(f.puts, [A.file, A.preview]);
  assert.equal((await f.state()).lastFullScan, last);
  await assert.rejects(f.run({ storage: () => { throw new Error("offline"); } }));
  assert.ok((await scan(f.staging)).has(V.file));
  assert.equal((await f.state()).lastFullScan, last);
  await f.run();
  assert.equal((await scan(f.staging)).size, 0);
});

test("a new epoch or broken state requires a complete baseline before any queue retirement", async t => {
  const f = await setup(t, [row(1, large)]);
  await f.run();
  f.rows.length = 0;
  f.data.epoch = "other";
  await f.add(1, null);
  await assert.rejects(f.run({ request: () => { throw new Error("offline"); } }));
  assert.equal((await f.state()).epoch, "test");
  await writeFile(join(f.root, "state.json"), "{");
  await assert.rejects(f.run({ storage: () => { throw new Error("offline"); } }));
  assert.ok((await scan(f.staging)).has(V.file));
  assert.ok((await readdir(f.root)).some(x => x.startsWith("state.json.corrupt-")));
  await f.run();
  assert.equal((await f.state()).epoch, "other");
  assert.equal((await scan(f.staging)).size, 0);
});

test("events arriving during a full read and a long conversion supersede stale outputs before PUT", async t => {
  const f = await setup(t, [row(1, large)]);
  await f.run({ request: async path => {
    if (path.startsWith("/ideas")) await f.add(1, a);
    return f.request(path);
  }, convert: async (...args) => {
    if (args[1].file === A.file) {
      f.time += 650_000;
      await f.add(1, b, "updated");
    }
    await f.convert(...args);
  } });
  await f.run();
  assert.deepEqual(f.puts, [B.file, B.preview]);
  assert.equal((await f.state()).appliedBatchId, 2);
});

test("partial PUT keeps completed work until a due retry and never repeats the main object", async t => {
  const f = await setup(t, [row(1, a)]);
  await f.run({ storage: (key, ...args) => {
    if (key === A.preview) throw new Error("offline");
    return f.storage(key, ...args);
  } });
  assert.equal((await scan(f.staging)).get(A.file).state, "completed");
  const retry = (await f.state()).retries[A.file];
  assert.equal(retry, f.time + 3_600_000);
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(f.calls, []);
  f.time = retry;
  await f.run();
  assert.deepEqual(f.puts, [A.file, A.preview]);
  assert.deepEqual(f.converted, [A.file]);
  assert.ok((await stat(join(f.staging, "archive", A.preview))).isFile());
});

test("a 429 pauses both nodes, new work is durable without lifting the pause", async t => {
  const f = await setup(t, [row(1, a)]);
  await f.run({ storage: (key, ...args) => {
    if (key === A.file) throw new Error("Media storage HTTP 429");
    return f.storage(key, ...args);
  } });
  assert.equal((await f.state()).stopped, true);
  f.calls.length = 0;
  await f.add(2, b);
  await f.run();
  assert.deepEqual(f.calls, []);
  assert.ok((await f.state()).pendingUrls.includes(b));
  assert.ok((await stat(join(f.staging, "queue/.paused"))).isFile());
  f.time += day;
  f.rows.push(row(2, b));
  await f.run();
  assert.deepEqual(f.puts, [A.file, A.preview, B.file, B.preview]);
});

test("legacy retry, ignore and pause data survive; pilot and prepare-only never acknowledge discovery", async t => {
  const f = await setup(t, [row(1, a), row(2, b)]);
  const state = { ignored: [B.file], retries: { [A.file]: f.time + 10000 }, stopped: false };
  await saveState(f.root, state);
  const pilot = join(f.root, "pilot");
  await writeFile(pilot, a);
  await f.run({ pilot, prepareOnly: true });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(await f.state(), state);
  await f.run();
  assert.deepEqual(f.puts, []);
  assert.deepEqual((await f.state()).retries, state.retries);
  assert.deepEqual((await f.state()).ignored, state.ignored);
});

test("a lost state cannot silently lift an existing NAS pause", async t => {
  const f = await setup(t, [row(1, a)]);
  await f.run({ storage: () => { throw new Error("Media storage HTTP 429"); } });
  await rm(join(f.root, "state.json"));
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(f.calls, []);
  assert.equal((await f.state()).stopped, true);
  assert.ok((await stat(join(f.staging, "queue/.paused"))).isFile());
});

test("an unrecognized queue entry survives incremental processing until successful full reconciliation", async t => {
  const f = await setup(t);
  await f.run();
  await enqueue(f.staging, B);
  f.time += day;
  await f.add(1, a);
  await f.run({ request: () => { throw new Error("unavailable"); } });
  assert.deepEqual(f.puts, [A.file, A.preview]);
  assert.ok((await scan(f.staging)).has(B.file));
  await f.run();
  assert.equal((await scan(f.staging)).size, 0);
});

test("no acknowledgement or retirement from incomplete R2 pages on baseline recovery", async t => {
  const f = await setup(t);
  await openQueue(f.staging);
  await enqueue(f.staging, B);
  await assert.rejects(f.run({ storage: async () => ({ limits: mediaLimits, objects: [], budget: { bytes: 0 } }) }));
  assert.equal(await f.state(), null);
  assert.ok((await scan(f.staging)).has(B.file));
});

test("Mac publishes each pair before claiming the next round, including changes arriving mid-round", async t => {
  const more = ["m", "n", "o", "p"].map((name, id) => row(id + 10, "https://pbs.twimg.com/media/" + name + ".jpg"));
  const f = await setup(t, more);
  const calls = [];
  await f.run({ convert: async (work, item) => {
    calls.push([item.file, f.puts.length]);
    if (calls.length === 1) await f.add(99, a);
    await f.convert(work, item);
  } });
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.slice(0, 2).map(x => x[1]), [0, 0]);
  assert.ok(calls.slice(2, 4).some(([key, count]) => key === A.file && count === 4));
  assert.equal(calls.at(-1)[1], 8);
});

test("dispatch prioritizes new backfills over edits and unifies shared file metadata in the NAS queue", async t => {
  const f = await setup(t);
  await f.run();
  const newer = large.replace("large", "newer");
  const shared = large.replace("large", "shared");
  await f.add(1, large, "updated");
  await f.add(2, shared);
  await f.add(3, newer);
  await f.add(4, shared, "updated");
  const order = [];
  await f.run({ probe: url => { order.push(url); return 100_000_000; } });
  // The two P1 probes run concurrently. Neither may be displaced by the edit.
  assert.deepEqual(order.slice(0, 2).sort(), [newer, shared].sort());
  assert.equal(order[2], large);
  const [item] = coordinator.uniqueMedia([shared]);
  const path = join(jobDir(f.staging, item), "job.json");
  const meta = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual([meta.priority, meta.batchId], [1, 2]);
  await f.add(5, shared);
  await f.run();
  const promoted = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual([promoted.priority, promoted.batchId, promoted.queued], [1, 5, meta.queued]);
});

test("a due failed conversion enters P3 and repeat failure uses the 24-hour delay", async t => {
  const f = await setup(t);
  await f.run();
  await f.add(1, a);
  f.rows.push(row(1, a));
  const fail = { convert: async () => { throw new Error("simulated"); } };
  await f.run(fail);
  assert.equal((await f.state()).retries[A.file], f.time + 3600_000);
  f.time += 3600_000;
  await f.run(fail);
  const meta = JSON.parse(await readFile(join(jobDir(f.staging, A), "job.json"), "utf8"));
  assert.equal(meta.priority, 3);
  assert.equal((await f.state()).retries[A.file], f.time + day);
});

test("an interrupted NAS retirement cannot spin the dispatcher or starve other work", async t => {
  const f = await setup(t, [row(1, a), row(2, b)]);
  const orphan = jobDir(f.staging, A);
  await mkdir(join(orphan, "cancelled"), { recursive: true });
  let ticks = 0;
  await f.run({ now: () => {
    assert.ok(++ticks < 100, "dispatch did not stop after an enqueue conflict");
    return f.time;
  } });
  assert.deepEqual(f.puts, [B.file, B.preview]);
  assert.deepEqual((await f.state()).pendingUrls, [a]);
  assert.ok((await stat(orphan)).isDirectory());
});

test("the scanner hands off a replacement during 650s of real coordinator lock and the next round uploads it once", async t => {
  const f = await setup(t, [row(1, a)]);
  const home = join(f.root, "home");
  const root = join(home, ".local/share/ke-wan-ji-media");
  await mkdir(join(home, ".config/ke-wan-ji"), { recursive: true });
  await writeFile(join(home, ".config/ke-wan-ji/media-changes.env"), "MEDIA_CHANGES_TOKEN=fixture", { mode: 0o600 });
  const calls = [];
  const poll = () => discover({ home, now: () => f.time, request: async url => {
    const after = new URL(url).searchParams.get("after");
    calls.push(after);
    const cursor = after === "latest" ? 0 : 1;
    const items = after === "0" ? [{ ...row(1, b), imported_at: new Date(f.time).toISOString(),
      kind: "updated", batch_id: 1 }] : [];
    return Response.json({ cursor, items, has_more: false });
  } });
  await poll();
  await f.run({ root, convert: async (work, item) => {
    if (item.file === A.file) {
      f.time += 650_000;
      await poll();
      assert.equal((await readState(root)).appliedBatchId, 0);
    }
    await f.convert(work, item);
  } });
  await poll();
  assert.deepEqual(calls, ["latest", "0", "1"]);
  assert.deepEqual(f.puts, [B.file, B.preview]);
  assert.deepEqual(f.converted, [A.file, B.file]);
  assert.equal((await readState(root)).appliedBatchId, 1);
  assert.deepEqual(JSON.parse(await readFile(join(root, "discovery.json"), "utf8")).pending, {});
});

test("pending local work with a future retry stays unclaimed when another file wakes the processor", async t => {
  const f = await setup(t);
  await f.run();
  await f.add(1, a);
  await f.add(2, b);
  const state = await f.state();
  state.retries[A.file] = f.time + 3600_000;
  await saveState(f.root, state);
  await enqueue(f.staging, A);
  await f.run();
  assert.deepEqual(f.converted, [B.file]);
  assert.equal((await scan(f.staging)).get(A.file).state, "pending-images");
});

test("run summary distinguishes full reads, paginated LIST and PUT requests without logging source URLs", async t => {
  const f = await setup(t, [row(1, a)]);
  const result = await f.run({ storage: async (key, file) => {
    if (!file) {
      f.time += 50;
      return { limits: mediaLimits, objects: [], budget: { bytes: 0 }, cursor: key === "sync" ? "next" : null };
    }
    return f.storage(key, file);
  } });
  assert.deepEqual([result.catalogPages, result.lists, result.listMs, result.puts], [1, 2, 100, 2]);
  assert.ok(!JSON.stringify(result).includes(a));
  const idle = await f.run();
  assert.deepEqual([idle.catalogPages, idle.lists, idle.puts], [0, 0, 0]);
});
