import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import config from "../mobile.json" with { type: "json" };

const keys = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const { privateKey } = keys();
const release = { native: "1.0", build: 123, checksum: "ab".repeat(32) };

test("native builds agree on the update target and do not load a remote site", () => {
  const capacitor = JSON.parse(readFileSync("capacitor.config.json", "utf8"));
  const android = readFileSync("android/app/build.gradle", "utf8");
  const ios = readFileSync("ios/App/App.xcodeproj/project.pbxproj", "utf8");
  assert.equal(capacitor.server?.url, undefined);
  assert.equal(capacitor.webDir, "dist-app");
  assert.equal(capacitor.plugins.CapacitorUpdater.autoUpdate, "off");
  assert.equal(capacitor.plugins.CapacitorUpdater.statsUrl, "");
  assert.match(config.pin, /^[0-9a-f]{64}$/);
  assert.equal(new URL(config.origin).protocol, "https:");
  assert.equal(android.match(/versionName "([^"]+)"/)?.[1], config.native);
  assert.deepEqual(new Set(Array.from(ios.matchAll(/MARKETING_VERSION = ([^;]+);/g), (m) => m[1])), new Set([config.native]));
});

test("only a newer signed update for the installed native version can activate", async () => {
  const { signRelease, fingerprint } = await import("../scripts/mobile-release.mjs");
  const { verifyRelease } = await import("../web/src/platform/release.ts");
  const pin = fingerprint(privateKey);
  const signed = signRelease(release, privateKey);
  const verify = (input, build = 122) => verifyRelease(input, "1.0", build, pin);
  assert.deepEqual(await verify(JSON.parse(JSON.stringify(signed))), release);
  assert.equal(await verify(signed, 123), null);
  assert.equal(await verify(signed, 124), null);
  assert.equal(await verify(signRelease({ ...release, native: "2.0" }, privateKey)), null);
  assert.equal(await verify(signRelease(release, keys().privateKey)), null);
  assert.equal(await verify({ ...signed, build: 124 }), null);
  assert.equal(await verify({ ...signed, checksum: "00".repeat(32) }), null);
  assert.equal(await verify(signRelease({ ...release, checksum: "../save" }, privateKey)), null);
  assert.equal(await verify({}), null);
});

test("updater skips failed releases, recovers a pending download and refuses wrong bytes", async () => {
  const { stageRelease } = await import("../web/src/platform/release.ts");
  const options = { url: "https://example.org/" + release.checksum + ".zip", version: "1.0.123", checksum: release.checksum };
  const bundle = { id: "new", status: "pending", version: options.version, checksum: release.checksum };
  const staged = [];
  let downloaded = 0;
  let bundles = [];
  const updater = {
    async list() { return { bundles }; },
    async download(input) { assert.deepEqual(input, options); downloaded++; return bundle; },
    async next({ id }) { staged.push(id); },
  };
  await stageRelease(updater, release, "https://example.org");
  assert.equal(downloaded, 1);
  bundles = [bundle];
  await stageRelease(updater, release, "https://example.org");
  assert.equal(downloaded, 1);
  bundles = [{ ...bundle, status: "error" }];
  await stageRelease(updater, release, "https://example.org");
  bundles = [{ ...bundle, checksum: "ff".repeat(32) }];
  await stageRelease(updater, release, "https://example.org");
  assert.deepEqual(staged, ["new", "new"]);
  assert.equal(downloaded, 1);
});

test("manual update retries an interrupted transfer, without retrying rollbacks or active downloads", async () => {
  const { stageRelease } = await import("../web/src/platform/release.ts");
  const version = "1.0.123";
  const interrupted = { id: "old", version, checksum: "", status: "error" };
  const pending = { id: "new", version, checksum: release.checksum, status: "pending" };
  let bundles = [interrupted];
  const calls = [];
  const updater = {
    async list() { return { bundles }; },
    async download() { calls.push("download"); return pending; },
    async next({ id }) { calls.push(id); },
  };
  const check = (manual = true) => stageRelease(updater, release, config.origin, manual);
  assert.equal(await check(false), "interrupted");
  assert.deepEqual(calls, []);
  assert.equal(await check(), "ready");
  assert.deepEqual(calls, ["download", "new"]);
  bundles = [interrupted, pending];
  assert.equal(await check(), "ready");
  bundles = [interrupted, { ...pending, status: "error" }];
  assert.equal(await check(), "blocked");
  bundles = [{ ...interrupted, status: "downloading" }];
  assert.equal(await check(), "busy");
  bundles = [{ ...pending, checksum: "00".repeat(32) }];
  assert.equal(await check(), "invalid");
  assert.deepEqual(calls, ["download", "new", "new"]);
});

test("update service only reads the manifest and content-addressed zip files", async () => {
  const { default: worker } = await import("../update-worker/index.ts");
  const get = (path, method = "GET") => worker.fetch(new Request("https://updates.example/" + path, { method }), {
    UPDATES: { async get(key) { return key === "00".repeat(32) + ".zip" ? null : { body: key }; } },
  });
  const manifest = await get("latest.json");
  assert.equal(manifest.headers.get("cache-control"), "no-store");
  assert.equal(await manifest.text(), "latest.json");
  const zip = release.checksum + ".zip";
  assert.equal(await (await get(zip)).text(), zip);
  assert.equal((await get("00".repeat(32) + ".zip")).status, 404);
  assert.equal((await get("private.json")).status, 404);
  assert.equal((await get("latest.json", "PUT")).status, 405);
});
