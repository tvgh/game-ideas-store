import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { mediaKeys, mediaLinks } from "../web/src/lib/media.ts";
import { hasOnlyPlayLink, isVideoUrl } from "../web/src/lib/ideas.ts";
import { archivePrepared, missing, quota, readCatalog, uniqueMedia, uploadPlan } from "../scripts/media-sync.mjs";

const video = "https://video.twimg.com/amplify_video/2136682062593826816/vid/avc1/1008x1792/DBVmRlbCjIqeHwf9.mp4";
const image = "https://pbs.twimg.com/media/photo_1.jpg";

test("an imported game page is never fetched as a thumbnail", () => {
  const game = "https://example.org/game/";
  assert.equal(hasOnlyPlayLink({ media_url: game, play_url: game }), true);
  for (const source of [null, video, image, game + "cover.png?size=small"]) {
    assert.equal(hasOnlyPlayLink({ media_url: source, play_url: source }), false);
  }
  assert.equal(hasOnlyPlayLink({ media_url: image, play_url: game }), false);
});

test("Mac mini and both web builds use the same versioned filenames", () => {
  const base = "https://media.gameidea.net/v1/v-2136682062593826816-DBVmRlbCjIqeHwf9";
  assert.deepEqual(mediaLinks(video + "?tag=14"), { file: base + ".mp4", preview: base + ".webp" });
  assert.equal(isVideoUrl(video + "#t=1"), true);
  assert.equal(isVideoUrl(image + "?q=test.mp4"), false);
  assert.equal(mediaKeys("https://video.twimg.com/tweet_video/abc.mp4").video, true);
  assert.equal(mediaKeys("https://video.twimg.com/ext_tw_video/11/pu/vid/avc1/720x1280/A-B.mp4").file, "v1/v-11-A-B.mp4");
  assert.equal(mediaKeys(image).preview, "v1/t-photo_1.webp");
  assert.deepEqual(mediaKeys(image), mediaKeys("https://pbs.twimg.com/media/photo_1?format=jpg&name=small"));
  assert.equal(uniqueMedia([video, video + "?tag=14", image, image, null]).length, 2);
});

test("unrelated URLs, alternate protocols, credentials and unsafe paths are never mirrored", () => {
  for (const url of [null, "", "bad", "https://example.org/game.mp4", "https://pbs.twimg.com/",
    image.replace("https:", "http:"), image.replace("com", "com.other.net"),
    image.replace("com", "com:8080"), image.replace("pbs", "user@pbs"),
    image.replace("photo", "%2Fphoto"), image.replace("jpg", "svg"), video.replace("mp4", "mov")]) {
    assert.equal(mediaLinks(url), null);
  }
});

test("inventory excludes complete pairs and retries incomplete uploads", () => {
  const items = uniqueMedia([image, video]);
  const inventory = new Map([[items[0].file, 100], [items[0].preview, 20], [items[1].file, 10000]]);
  assert.deepEqual(missing(items, inventory), [items[1]]);
  inventory.set(items[1].preview, 0);
  assert.deepEqual(missing(items, inventory), [items[1]]);
  inventory.set(items[1].preview, 20);
  assert.deepEqual(missing(items, inventory), []);
});

test("the storage check reserves the complete batch before uploading", () => {
  assert.deepEqual(quota(8_999_999_999, 0), { stop: false, warningGB: 0 });
  assert.deepEqual(quota(8_999_999_999, 1), { stop: false, warningGB: 9 });
  assert.deepEqual(quota(34_999_999_999, 0), { stop: false, warningGB: 9 });
  assert.deepEqual(quota(34_999_999_999, 1), { stop: false, warningGB: 35 });
  assert.deepEqual(quota(39_999_999_999, 1), { stop: false, warningGB: 35 });
  assert.equal(quota(39_999_999_999, 2).stop, true);
});

test("20 decimal MB applies only to newly encoded videos and never to existing videos", () => {
  const [v, pic] = uniqueMedia([video, image]);
  const objects = new Map();
  assert.deepEqual(uploadPlan(v, 20_000_000, objects), { previewOnly: false, uploads: [v.file, v.preview] });
  assert.deepEqual(uploadPlan(v, 20_000_001, objects), { previewOnly: true, uploads: [v.preview] });
  assert.deepEqual(uploadPlan(pic, 20_000_001, objects).uploads, [pic.file, pic.preview]);
  objects.set(v.preview, 1024);
  assert.deepEqual(missing([v], objects), [v]); // Incomplete normal uploads must be repaired.
  assert.deepEqual(missing([v], objects, new Set([v.preview])), []);
  assert.deepEqual(missing([v], objects, new Set(), new Set([v.file])), []);
  objects.set(v.file, 80_000_000);
  assert.deepEqual(missing([v], objects), []);
  objects.delete(v.preview);
  assert.deepEqual(uploadPlan(v, 80_000_000, objects), { previewOnly: false, uploads: [v.preview] });
});

test("prepared files move into the archive subdirectory and stay there", async () => {
  const root = await mkdtemp(join(tmpdir(), "gameidea-media-"));
  const staging = join(root, "staging");
  const archive = join(staging, "archive");
  try {
    await mkdir(join(staging, "v1"), { recursive: true });
    await writeFile(join(staging, "v1/v-1-demo.mp4"), "video");
    await writeFile(join(staging, "v1/v-1-demo.webp"), "cover");
    await archivePrepared(["v1/v-1-demo.mp4", "v1/v-1-demo.webp"], staging, archive);
    assert.equal(await readFile(join(archive, "v1/v-1-demo.mp4"), "utf8"), "video");
    assert.equal(await readFile(join(archive, "v1/v-1-demo.webp"), "utf8"), "cover");
    await assert.rejects(readFile(join(staging, "v1/v-1-demo.mp4")), /ENOENT/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("catalog handles backfills, duplicate links and aborts on inconsistent pagination", async () => {
  const pages = [{ total: 3, ideas: [{ postid: "3", media_url: video }], next_cursor: "11" },
    { total: 3, ideas: [{ postid: "2", media_url: video }, { postid: "1", media_url: image }], next_cursor: null }];
  const results = await readCatalog(3, async path => pages[Number(path.includes("cursor=11"))]);
  assert.deepEqual(results, uniqueMedia([video, image]));
  await assert.rejects(readCatalog(2, async () => pages[0]), /catalog changed/);
  await assert.rejects(readCatalog(3, async () => pages[0]), /duplicate page/);
  await assert.rejects(readCatalog(3, async () => pages[1]), /incomplete/);
});

test("empty catalogs are valid and paged IDs stay exact decimal strings", async () => {
  assert.deepEqual(await readCatalog(0, async () => ({ total: 0, ideas: [], next_cursor: null })), []);
  for (const postid of [1, "x", "9".repeat(31)]) {
    await assert.rejects(readCatalog(1, async () => ({ total: 1, ideas: [{ postid }], next_cursor: null })));
  }
});
