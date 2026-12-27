import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepare, videoSourceSize } from "../scripts/media-convert.mjs";
import worker from "../media-worker/index.ts";

const url = "https://video.twimg.com/tweet_video/example.mp4";
const item = { video: true, url, file: "example.mp4", preview: "example.webp" };

test("an oversized source is skipped using just HEAD and no local files", async t => {
  const dir = await mkdtemp(join(tmpdir(), "source-limit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const requests = [];
  const result = await prepare(dir, item, async (target, options) => {
    requests.push([target, options.method, options.redirect]);
    return new Response(null, { headers: { "Content-Length": "100000001" } });
  });
  assert.deepEqual(requests, [[url, "HEAD", "error"]]);
  assert.deepEqual(result, { originalBytes: 100000001 });
  assert.deepEqual(await readdir(dir), []);
});

test("source size uses decimal bytes and rejects missing, invalid or partial sizes", async () => {
  const probe = (length, status = 200) => videoSourceSize(url, async () =>
    new Response(null, { status, headers: { "Content-Length": length } }));
  assert.equal(await probe("100000000"), 100_000_000);
  for (const length of ["", "0", "1e3", "n/a", "9007199254740993"]) {
    await assert.rejects(probe(length), /Unconfirmed/);
  }
  await assert.rejects(probe("1024", 206), /Unconfirmed/);
  await assert.rejects(probe("123", 404), /Unconfirmed/);
});

test("a browser can distinguish absent posters from a temporary storage failure", async () => {
  const poster = new Request("https://media.gameidea.net/v1/v-tweet-example.webp", { method: "HEAD" });
  const absent = await worker.fetch(poster, { MEDIA: { head: () => null } });
  assert.equal(absent.status, 404);
  assert.equal(absent.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(absent.headers.get("Cache-Control"), /no-store/);
  assert.equal((await worker.fetch(poster, {})).status, 503);
});
