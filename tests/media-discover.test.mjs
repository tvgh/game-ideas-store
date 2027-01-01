import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { discover } from "../scripts/media-discover.mjs";
import { applySnapshot, atomicWrite, readState, saveState } from "../scripts/media-state.mjs";

const start = Date.parse("2027-01-01T10:00:00Z");
const url = "https://pbs.twimg.com/media/a.jpg";
const page = (cursor, items = [], has_more = false) => ({ cursor, has_more, items });
const event = (batch_id, media_url = url, postid = "1") => ({
  batch_id, postid, media_url, kind: "added", imported_at: new Date(start).toISOString(),
});

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), "discovery-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, ".local/share/ke-wan-ji-media");
  const config = join(home, ".config/ke-wan-ji/media-changes.env");
  await mkdir(join(config, ".."), { recursive: true });
  await mkdir(root, { recursive: true });
  await writeFile(config, "MEDIA_CHANGES_TOKEN=test-only\n", { mode: 0o600 });
  const file = join(root, "discovery.json");
  const calls = [];
  let time = start;
  const responses = [];
  async function request(target, options) {
    const address = new URL(target);
    assert.equal(address.origin + address.pathname, "https://ke-wan-ji.yiche.workers.dev/api/media/changes");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(options.headers.Authorization === "Bearer test-only");
    calls.push(address.searchParams.get("after"));
    const next = responses.shift();
    if (typeof next === "function") return next();
    return typeof next === "number" ? new Response(null, { status: next }) : Response.json(next);
  }
  const run = (options = {}) => discover({ home, request, now: () => time, ...options });
  const read = async () => JSON.parse(await readFile(file, "utf8"));
  return { run, read, root, file, config, calls, responses, advance(ms) { time += ms; } };
}

test("check is read-only and requires a private dedicated config", async t => {
  const f = await setup(t);
  f.responses.push(page(5));
  await f.run({ check: true });
  assert.deepEqual(f.calls, ["latest"]);
  assert.deepEqual(await readdir(f.root), []);
  await chmod(f.config, 0o640);
  await assert.rejects(f.run(), /0600/);
  assert.equal(f.calls.length, 1);
});

test("the scanner records 1,000 items and empty batches through 650 seconds of coordinator lock without NAS", async t => {
  const f = await setup(t);
  const lock = new DatabaseSync(join(f.root, "lock.sqlite"));
  t.after(() => lock.close());
  lock.exec("BEGIN IMMEDIATE");
  f.responses.push(page(9), page(10, [], true), page(11, Array.from({ length: 1000 }, (_, i) =>
    event(11, url, String(i)))), page(12, [event(12, null)]));
  await f.run();
  const base = await f.read();
  assert.ok(base.epoch);
  assert.equal(base.lastBatchId, 9);
  f.advance(60_000);
  await f.run();
  f.advance(590_000);
  await f.run();
  const saved = await f.read();
  assert.deepEqual(f.calls, ["latest", "9", "10", "11"]);
  assert.equal(saved.epoch, base.epoch);
  assert.equal(saved.lastBatchId, 12);
  assert.equal(Object.keys(saved.pending).length, 1000);
  assert.equal(saved.pending["1"].media_url, null);
  assert.equal(saved.pending["1"].discoveredAt, start + 650_000);
  assert.equal((await stat(f.file)).mode & 0o777, 0o600);
});

test("only durable same-epoch acknowledgements clear events, never a newer replacement", async t => {
  const f = await setup(t);
  f.responses.push(page(0), page(1, [event(1), event(1, url, "2")]),
    page(2, [event(2, url.replace("a.jpg", "b.jpg"))]), page(2), page(2));
  await f.run();
  await f.run();
  const first = await f.read();
  const state = { sources: {}, pendingUrls: [], epoch: first.epoch, appliedBatchId: 0, lastFullScan: start };
  applySnapshot(state, first);
  await saveState(f.root, { ...state, epoch: "previous" });
  await f.run();
  assert.ok((await f.read()).pending["2"]);
  await saveState(f.root, state);
  await f.run();
  const second = await f.read();
  assert.deepEqual(Object.keys(second.pending), ["1"]);
  assert.ok(second.pending["1"].media_url.endsWith("b.jpg"));
  const recovered = await readState(f.root);
  assert.deepEqual(recovered.pendingUrls, [url]);
  applySnapshot(recovered, second);
  applySnapshot(recovered, second);
  assert.equal(recovered.appliedBatchId, 2);
  assert.equal(recovered.pendingUrls.length, 2);
  await saveState(f.root, recovered);
  await f.run();
  assert.deepEqual((await f.read()).pending, {});
});

test("a bad page, replay, outage or timeout leaves the last good page intact", async t => {
  const f = await setup(t);
  f.responses.push(page(0), page(1, [event(1)], true), 503);
  await f.run();
  await assert.rejects(f.run());
  const good = await f.read();
  assert.equal(good.lastBatchId, 1);
  for (const bad of [401, 503, () => { throw new Error("timeout"); }, page(1, [], true), page(0), page(1, [event(1)]),
    page(2, [event(1)]), page(2, [event(2, url, 123)]), page(2, [{ ...event(2), imported_at: "bad" }]),
    page(2, [event(2), event(2)]), page(2, [event(2, 42)]), page(2, [], 1)]) {
    f.responses.push(bad);
    await assert.rejects(f.run());
    assert.deepEqual(await f.read(), good);
  }
  f.responses.push(() => { f.advance(45_000); return Response.json(page(2, [], true)); }, page(3));
  await f.run();
  assert.equal((await f.read()).lastBatchId, 2);
  await f.run();
  assert.equal((await f.read()).lastBatchId, 3);
});

test("restart before or after rename never tears the cursor from its events", async t => {
  const f = await setup(t);
  f.responses.push(page(0), page(1, [event(1)]), page(1, [event(1)]), page(1));
  await f.run();
  const fail = () => { throw new Error("disk"); };
  await assert.rejects(f.run({ write: (file, data) => atomicWrite(file, data, fail) }), /disk/);
  assert.equal((await f.read()).lastBatchId, 0);
  await assert.rejects(f.run({ write: async (...args) => { await atomicWrite(...args); fail(); } }), /disk/);
  await f.run();
  assert.deepEqual(f.calls, ["latest", "0", "0", "1"]);
  assert.equal((await f.read()).pending["1"].batch_id, 1);
});

test("cursor rollback and corrupt discovery each start a fresh epoch, retaining diagnostics", async t => {
  const f = await setup(t);
  f.responses.push(page(10), 409, page(3), page(4));
  await f.run();
  const first = await f.read();
  await f.run();
  const second = await f.read();
  assert.notEqual(second.epoch, first.epoch);
  assert.equal(second.lastBatchId, 3);
  await writeFile(f.file, "{");
  await f.run();
  assert.notEqual((await f.read()).epoch, second.epoch);
  assert.ok((await readdir(f.root)).some(name => name.startsWith("discovery.json.corrupt-")));
  assert.deepEqual(f.calls, ["latest", "10", "latest", "latest"]);
});

test("poll summary records only observed batch delay and counts, even when several pages share a poll", async t => {
  const f = await setup(t);
  f.responses.push(page(0), page(1, [event(1)], true), page(2, [{ ...event(2), kind: "updated" }]));
  await f.run();
  f.advance(42000);
  const result = await f.run();
  assert.deepEqual(result.batches, [
    { cursor: 1, added: 1, updated: 0, delayMs: 42000 },
    { cursor: 2, added: 0, updated: 1, delayMs: 42000 },
  ]);
  assert.ok(!JSON.stringify(result).includes(url));
});
