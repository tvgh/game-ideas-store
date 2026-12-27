import test from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker, { reserveSQL } from "../media-worker/index.ts";
import { inventory } from "../scripts/media-sync.mjs";
import { mediaLimits as limits } from "../web/src/lib/media-limits.ts";

const url = "https://media.gameidea.net/v1/v-123-AB_CD.mp4";
function createLedger() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../media-worker/budget.sql", import.meta.url), "utf8"));
  return db;
}

test("ledger reserves bytes and Class A operations together and rolls only the operation counter daily", () => {
  const db = createLedger();
  const reserve = size => db.prepare(reserveSQL).get({ 1: size });
  assert.equal(reserve(39_999_999_999).bytes, 39_999_999_999);
  assert.equal(reserve(2), undefined);
  assert.equal(reserve(1).bytes, 40_000_000_000);
  assert.equal(reserve(1), undefined);
  assert.equal(reserve(0).operations, 3);
  db.exec("UPDATE budget SET operations=4999");
  assert.equal(reserve(0).operations, 5000);
  assert.equal(reserve(0), undefined);
  db.exec("UPDATE budget SET day='2020-01-01'");
  assert.equal(reserve(0).operations, 1);
  assert.equal(reserve(1), undefined);
  db.exec("DELETE FROM budget");
  assert.equal(reserve(0), undefined);
  db.close();
});

test("untrusted paths, query variations and unauthenticated operations never touch R2", async () => {
  const env = { MEDIA_SYNC_TOKEN: "test" };
  for (const [target, method, status] of [
    [url + "?x", "GET", 404], [url + ".js", "GET", 404], [url, "POST", 405],
    [url, "PUT", 401], ["https://media.gameidea.net/sync", "GET", 401],
  ]) {
    const res = await worker.fetch(new Request(target, { method }), env);
    assert.equal(res.status, status);
    assert.match(res.headers.get("Cache-Control"), /no-store/);
  }
});

test("authenticated writes and listings fail closed before R2 on quota exhaustion or a ledger failure", async t => {
  if (!crypto.subtle.timingSafeEqual) {
    crypto.subtle.timingSafeEqual = timingSafeEqual;
    t.after(() => delete crypto.subtle.timingSafeEqual);
  }
  const key = "test";
  const headers = { Authorization: "Bearer " + key };
  let calls = 0;
  const touch = () => { calls++; };
  const charges = [];
  for (const status of [429, 503]) {
    const env = {
      MEDIA_SYNC_TOKEN: key,
      MEDIA: { put: touch, list: touch },
      BUDGET: { prepare: () => ({ bind: size => ({ first() {
        charges.push(size);
        if (status === 503) throw new Error("unavailable");
        return null;
      } }) }) },
    };
    const put = new Request(url, { method: "PUT", headers: { ...headers, "Content-Length": "3" }, body: "abc" });
    const list = new Request("https://media.gameidea.net/sync", { headers });
    assert.equal((await worker.fetch(put, env)).status, status);
    assert.equal((await worker.fetch(list, env)).status, status);
  }
  assert.deepEqual(charges, [3, 0, 3, 0]);
  assert.equal(calls, 0);
});

test("a full R2 object with an implicit range is cached as 200, explicit ranges return 206 with one read", async () => {
  let reads = 0;
  const env = { MEDIA: { async get(key, options) {
    reads++;
    assert.equal(key, "v1/v-123-AB_CD.mp4");
    return { body: options.range ? "bc" : "abcd", size: 4, httpEtag: '"test"',
      range: options.range ? { offset: 1, length: 2 } : { offset: 0, length: 4 } };
  } } };
  const full = await worker.fetch(new Request(url), env);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("Content-Range"), null);
  assert.match(full.headers.get("Cache-Control"), /immutable/);
  assert.equal(await full.text(), "abcd");
  const part = await worker.fetch(new Request(url, { headers: { Range: "bytes=1-2" } }), env);
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("Content-Length"), "2");
  assert.equal(part.headers.get("Content-Range"), "bytes 1-2/4");
  assert.equal(await part.text(), "bc");
  assert.equal(reads, 2);
});

test("inventory paginates, accounts for partial uploads, and rejects unbudgeted bytes", async () => {
  const pages = [
    { limits, objects: [["first", 20]], cursor: "a+b", budget: { bytes: 100 } },
    { limits, objects: [["second", 50]], previewOnly: ["second"], cursor: null, budget: { bytes: 100 } },
  ];
  const data = await inventory(async path => pages[Number(path === "sync?cursor=a%2Bb")]);
  assert.equal(data.objects.size, 2);
  assert.deepEqual([...data.previewOnly], ["second"]);
  assert.equal(data.bytes, 70);
  assert.equal(data.budget.bytes, 100);
  await assert.rejects(inventory(async () => ({ limits, objects: [["a", 1]], budget: { bytes: 0 } })), /budget/);
  await assert.rejects(inventory(async () => ({ ...pages[0], limits: undefined })), /配置不一致/);
  await assert.rejects(inventory(async () => ({ ...pages[0], limits: { ...limits, maxStorageGB: 9 } })), /配置不一致/);
});

test("the edge rejects oversized writes before charging and persists a cover-only marker", async t => {
  if (!crypto.subtle.timingSafeEqual) {
    crypto.subtle.timingSafeEqual = timingSafeEqual;
    t.after(() => delete crypto.subtle.timingSafeEqual);
  }
  let charged = 0;
  let saved;
  const env = {
    MEDIA_SYNC_TOKEN: "test",
    MEDIA: {
      put(key, body, options) {
        saved = { key, size: 3, customMetadata: options.customMetadata, httpEtag: '"cover"' };
        return saved;
      },
      list(options) {
        assert.deepEqual(options.include, ["customMetadata"]);
        return { objects: [saved], truncated: false };
      },
      head: () => saved,
    },
    BUDGET: { prepare: () => ({ bind: size => ({ first() { charged += size; return { bytes: charged }; } }) }) },
  };
  const headers = { Authorization: "Bearer test" };
  const write = (target, size, extra = {}) => worker.fetch(new Request(target, { method: "PUT", body: "abc",
    headers: { ...headers, "Content-Length": String(size), ...extra } }), env);
  assert.equal((await write(url, 20_000_001)).status, 413);
  assert.equal(charged, 0);
  assert.equal(saved, undefined);
  const cover = url.replace(".mp4", ".webp");
  assert.equal((await write(cover, 3, { "X-Preview-Only": "1" })).status, 200);
  const head = await worker.fetch(new Request(cover, { method: "HEAD" }), env);
  assert.equal(head.headers.get("X-Preview-Only"), "1");
  assert.equal(head.headers.get("Access-Control-Expose-Headers"), "X-Preview-Only");
  assert.equal(head.headers.get("Access-Control-Allow-Origin"), "*");
  const listed = await worker.fetch(new Request("https://media.gameidea.net/sync", { headers }), env);
  const page = await listed.json();
  assert.deepEqual(page.limits, limits);
  assert.deepEqual(page.previewOnly, ["v1/v-123-AB_CD.webp"]);
  assert.equal(charged, 3);
  const legacy = await worker.fetch(new Request(url, { method: "HEAD" }), {
    MEDIA: { head: () => ({ size: 81_000_000, httpEtag: '"legacy"' }) },
  });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get("Content-Length"), "81000000");
});

test("pricing rounds each excess billing unit up independently", async () => {
  const { estimate, storageRate } = await import("../scripts/media-budget.mjs");
  assert.equal(estimate(10, 1e6, 10e6), 0);
  const full = date => estimate(limits.maxStorageGB, limits.dailyClassA * 32, 100000 * 32, storageRate(new Date(date)));
  assert.equal(full("2027-03-14"), 0.45);
  assert.equal(full("2027-03-15"), 0.555);
  assert.equal(estimate(10.01, 0, 0), 0.0185);
  assert.equal(estimate(0, 1e6 + 1, 0), 4.50);
  assert.equal(estimate(0, 0, 10e6 + 1), 0.36);
});
