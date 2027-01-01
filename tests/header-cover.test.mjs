import assert from "node:assert/strict";
import test from "node:test";
import {
  adjustBlur,
  coverOrder,
  DEFAULT_BLUR,
  headerCovers,
  MAX_BLUR,
  randomCursor,
  RECENT_COVERS,
  rememberRecent,
  sampleCovers,
} from "../web/src/lib/header-cover.ts";

test("header blur moves in steps of two within its range", () => {
  assert.equal(DEFAULT_BLUR, 12);
  assert.equal(adjustBlur(DEFAULT_BLUR, -1), DEFAULT_BLUR - 2);
  assert.equal(adjustBlur(DEFAULT_BLUR, 1), DEFAULT_BLUR + 2);
  assert.equal(adjustBlur(0, -1), 0);
  assert.equal(adjustBlur(MAX_BLUR, 1), MAX_BLUR);
});

test("header covers reuse card media and skip games without a cover", () => {
  const video = "https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/1280x720/abc.mp4";
  const image = "https://pbs.twimg.com/media/photo.jpg";
  const covers = headerCovers([
    { media_url: null, play_url: null },
    { media_url: "https://example.org/play", play_url: "https://example.org/play" },
    { media_url: "https://example.org/demo.mp4", play_url: null },
    { media_url: video, play_url: null },
    { media_url: video + "?tag=12", play_url: null },
    { media_url: image, play_url: null },
    { media_url: "https://example.org/cover.png", play_url: null },
  ]);
  assert.deepEqual(covers.map((cover) => cover.sources), [
    ["https://media.gameidea.net/v1/v-123-abc.webp"],
    ["https://media.gameidea.net/v1/i-photo.webp", image],
    ["https://example.org/cover.png"],
  ]);
});

test("a refresh tries unseen covers before repeating recent ones", () => {
  const covers = ["a", "b", "c", "d"].map((id) => ({ id, sources: [id] }));
  for (const value of [0, 0.5, 0.99]) {
    const order = coverOrder(covers, ["c", "b"], () => value).map((cover) => cover.id);
    assert.deepEqual(order.slice(0, 2).sort(), ["a", "d"]);
    assert.deepEqual(order.slice(2), ["c", "b"]);
  }
  assert.deepEqual(coverOrder([], []), []);
  assert.deepEqual(rememberRecent(["a", "b"], "a"), ["b", "a"]);
  const full = Array.from({ length: RECENT_COVERS }, (_, i) => String(i));
  assert.equal(rememberRecent(full, "new").length, RECENT_COVERS);
  assert.equal(rememberRecent(full, "new")[0], "1");
});

test("header covers are sampled from anywhere in the catalog timeline", async (t) => {
  assert.equal(randomCursor(1000, 2000, () => 0.5), "1500000000");
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const params = new URL(url, "https://example.org").searchParams;
    requests.push(params);
    const ideas = params.has("cursor")
      ? [{ media_url: "https://example.org/cover.png", play_url: null }]
      : [{ posted_at: params.has("sort") ? "2026-12-01T00:00:00Z" : "2026-12-20T00:00:00Z" }];
    return Response.json({ ideas });
  });
  const covers = await sampleCovers(new AbortController().signal);
  assert.deepEqual(covers.map((cover) => cover.id), ["https://example.org/cover.png"]);
  const cursor = requests.find((params) => params.has("cursor")).get("cursor");
  assert.match(cursor, /^\d{19}$/);
  const stamp = Number(cursor.slice(0, -6));
  assert.ok(stamp >= Date.parse("2026-12-01T00:00:00Z") && stamp < Date.parse("2026-12-20T00:00:00Z"));
});
