import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { largeRates } from "../scripts/media-convert.mjs";
import { uniqueMedia, publishResult } from "../scripts/media-sync.mjs";
import { mediaPool, largeTargetBytes } from "../web/src/lib/media-limits.ts";
import { claim, classify, drain, enqueue, expire, jobDir, openQueue,
  readResult, retire, scan, setPaused } from "../scripts/media-queue.mjs";

const [video, image] = uniqueMedia(["https://video.twimg.com/tweet_video/example.mp4",
  "https://pbs.twimg.com/media/example.jpg"]);
async function setup(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "media-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(openQueue(root), /ENOENT/);
  await mkdir(join(root, "archive"));
  await openQueue(root);
  return root;
}
async function convert(work, item) {
  await writeFile(join(work, item.file), "main");
  await writeFile(join(work, item.preview), "cover");
}
const allow = () => true;
test("exact 100 MB and above go to the large lane, unknown sizes cannot enter", async t => {
  const root = await setup(t);
  assert.equal(classify(video, 99_999_999), "small");
  assert.equal(classify(video, 100_000_000), "large");
  assert.equal(classify(video, 792_956_979), "large");
  assert.equal(classify(image, 0), "images");
  await assert.rejects(enqueue(root, video, 0, () => NaN), /Invalid/);
  await enqueue(root, image);
  await enqueue(root, video, 0, () => 100_000_000);
  assert.deepEqual(await drain(root, "mini", ["small","images"], 2, convert), { completed: 1, failed: 0 });
  assert.equal((await scan(root)).get(video.file).state, "pending-large");
  await setPaused(root, true);
  assert.equal((await drain(root, "n1", ["large"], 1, convert)).completed, 0);
  await setPaused(root, false);
  assert.equal((await drain(root, "n1", ["large"], 1, convert)).completed, 1);
});

test("one atomic enqueue and one conversion across competing workers", async t => {
  const root = await setup(t);
  const create = () => enqueue(root, video, 0, () => 100_000_001);
  assert.equal((await Promise.all(Array.from({ length: 8 }, create))).filter(Boolean).length, 1);
  let calls = 0;
  const run = (_, i) => drain(root, "node-" + i, ["large"], 1, async (...args) => {
    calls++;
    await convert(...args);
  });
  const results = await Promise.all(Array.from({ length: 12 }, run));
  assert.equal(calls, 1);
  assert.equal(results.reduce((sum,r) => sum + r.completed, 0), 1);
  assert.equal(await create(), false);
  assert.equal((await readResult(jobDir(root,video))).bytes, 4);
});

test("heartbeat protects a live worker and a recovered lease fences out its stale owner", async t => {
  const root = await setup(t);
  const dir = jobDir(root, video);
  const create = () => enqueue(root, video, 0, () => 100_000_000);
  await create();
  const work = await claim(dir, "large", "old");
  const job = (await scan(root)).get(video.file);
  await retire(dir, "pending-large");
  const lease = mediaPool.leaseSeconds * 1000;
  const heartbeat = new Date(Date.now() + lease);
  await utimes(work, heartbeat, heartbeat);
  assert.equal(await expire(job, Date.now() + lease + 10), false);
  assert.equal(await expire(job, Date.now() + 3 * lease), true);
  await retire(dir, "failed");
  await create();
  assert.ok(await claim(dir, "large", "new"));
  await assert.rejects(rename(work, join(dir, "completed")), /ENOENT/);
});

test("a failed transcode is retained and cannot be uploaded, including oversized large results", async t => {
  const root = await setup(t);
  await enqueue(root, video, 0, () => 200_000_000);
  const result = await drain(root, "n1", ["large"], 1, async (work, item) => {
    await convert(work, item);
    await writeFile(join(work,item.file), Buffer.alloc(largeTargetBytes+1));
  });
  assert.equal(result.failed, 1);
  assert.equal((await scan(root)).get(video.file).state, "failed");
  await assert.rejects(readResult(jobDir(root,video)), /ENOENT/);
});

test("coordinator reserves the pair, resumes after a partial PUT, then archives and retires", async t => {
  const root = await setup(t);
  const dir = jobDir(root,video);
  const archive = join(root,"archive");
  await enqueue(root, video, 0, () => 99_999_999);
  await drain(root, "mini", ["small"], 2, convert);
  const objects = new Map();
  const calls = [];
  const put = key => {
    calls.push(key);
    if (calls.length === 2) throw new Error("interrupted");
    objects.set(key, 4);
  };
  assert.equal(await publishResult(video, dir, objects, size => { assert.equal(size,9); return false; }, put, archive), null);
  assert.equal(calls.length, 0);
  await assert.rejects(publishResult(video, dir, objects, allow, put, archive), /interrupted/);
  await publishResult(video, dir, objects, size => { assert.equal(size,5); return true; }, put, archive);
  assert.deepEqual(calls,[video.file,video.preview,video.preview]);
  assert.equal(await readFile(join(archive,video.file),"utf8"),"main");
  assert.equal((await scan(root)).size, 0);
});

test("large fallback uploads only a flagged poster, never an over-budget MP4", async t => {
  const root = await setup(t);
  await enqueue(root, video, 0, () => 200_000_000);
  await drain(root, "n1", ["large"], 1, async work => {
    await writeFile(join(work,video.preview),"cover");
    return { previewOnly: true };
  });
  const calls = [];
  await publishResult(video, jobDir(root,video), new Map(), allow, (key,path,flag) => calls.push([key,flag]), join(root,"archive"));
  assert.deepEqual(calls, [[video.preview,true]]);
});

test("large bitrate adapts to duration, reserves audio and overhead, and caps short clips", () => {
  assert.equal(largeTargetBytes, 19_000_000);
  assert.equal(largeRates(1, false).videoKbps,mediaPool.largeMaxKbps);
  assert.ok(largeRates(180,true).videoKbps > largeRates(300,true).videoKbps);
  assert.ok(largeRates(180,true).videoKbps < largeRates(180,false).videoKbps);
  for (const duration of [90,180,300,600,900]) {
    const { videoKbps, audioKbps } = largeRates(duration,true);
    assert.ok((videoKbps + audioKbps) * duration * 1000 / 8 < largeTargetBytes);
  }
  assert.throws(() => largeRates(0,true));
});

test("both lanes rank an hour-old job first, then priority, newest batch, wait and file, with legacy defaults", async t => {
  const root = await setup(t);
  const now = Date.now();
  const tasks = [
    ["aa", 4, 0, 40], ["bb", 2, 200, 20], ["cc", 1, 8, 1], ["dd", 1, 9, 10],
    ["ee", 1, 9, 15], ["ff", 1, 9, 15], ["gg", 3, 30, 50], ["hh", 4, 0, 3600],
    ["ii", 4, 0, 4000], ["jj", 4, 0, 60],
  ];
  for (const [name, priority, batchId, age] of tasks) {
    const [item] = uniqueMedia(["https://pbs.twimg.com/media/" + name + ".jpg"]);
    await enqueue(root, item, 0, undefined, { priority, batchId });
    const path = join(jobDir(root, item), "job.json");
    const meta = JSON.parse(await readFile(path, "utf8"));
    meta.queued = now - age * 1000;
    if (name === "jj") { delete meta.batchId; delete meta.priority; }
    await writeFile(path, JSON.stringify(meta));
  }
  const order = [];
  await drain(root, "mini", ["images"], 1, async (work, item) => {
    order.push(item.file.slice(5, 7));
    await convert(work, item);
  });
  assert.deepEqual(order, ["ii", "hh", "ee", "ff", "dd", "cc", "bb", "gg", "jj", "aa"]);
});

test("a busy N1 sees a new higher priority task on its very next claim", async t => {
  const root = await setup(t);
  const [first, next, urgent] = uniqueMedia(["a", "b", "z"].map(name => "https://video.twimg.com/tweet_video/" + name + ".mp4"));
  const add = (item, priority) => enqueue(root, item, 0, () => 100_000_000, { priority, batchId: 10 });
  await add(first, 2);
  await add(next, 4);
  const order = [];
  await drain(root, "n1", ["large"], 1, async (work, item) => {
    order.push(item.file);
    if (item.file === first.file) await add(urgent, 1);
    await convert(work, item);
  });
  assert.deepEqual(order, [first.file, urgent.file, next.file]);
});

test("status shows lane, priority and wait without source query parameters", async t => {
  const root = await setup(t);
  const { execFileSync } = await import("node:child_process");
  await enqueue(root, { ...video, url: video.url + "?private-value" }, 0, () => 100_000_000, { priority: 1, batchId: 3 });
  const status = execFileSync(process.execPath, ["scripts/media-node.mjs", "--root", root, "--status"], { encoding: "utf8" });
  assert.match(status, /large.*P1.*\d+s/);
  assert.doesNotMatch(status, /https|private-value/);
});

test("node observations separate queue wait and conversion duration without URLs", async t => {
  const root = await setup(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const messages = [];
  t.mock.method(console, "log", (...args) => messages.push(args));
  await enqueue(root, video, 0, () => 100_000_000);
  now += 90000;
  await drain(root, "n1", ["large"], 1, async (...args) => {
    now += 5000;
    await convert(...args);
  });
  const output = messages.flat().join(" ");
  assert.match(output, /"waitMs":90000/);
  assert.match(output, /"convertMs":5000/);
  assert.ok(!output.includes("https"));
});
