import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const build = {
  ref: "refs/heads/main", event: "workflow_dispatch", platform: "android",
  run: 12, sha: "a".repeat(40), publishedAt: "2027-01-01T00:00:00Z",
};
const tag = ref => ({ ...build, event: "push", ref: "refs/tags/" + ref, platform: "" });

function packages(t) {
  const dir = mkdtempSync(join(tmpdir(), "app-packages-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "Payload/App.app"), { recursive: true });
  for (const [name, entries] of [
    ["gameidea-debug.apk", ["classes.dex", "AndroidManifest.xml"]],
    ["gameidea-unsigned.ipa", ["Payload/App.app/Info.plist"]],
  ]) {
    for (const entry of entries) writeFileSync(join(dir, entry), entry);
    execFileSync("zip", ["-q", name, ...entries], { cwd: dir });
  }
  return dir;
}

test("single-platform builds keep the other download and skip stale retries per platform", async t => {
  const { prepareDownloads } = await import("../scripts/publish-downloads.mjs");
  const dir = packages(t);
  const first = prepareDownloads(tag("app-v1.2.3"), {}, dir);
  assert.deepEqual(first.uploads.map(u => u.key), ["android/latest.apk", "ios/latest.ipa"]);
  assert.equal(first.manifest.android.version, "v1.2.3");
  assert.ok(first.manifest.ios.size > 0);
  assert.match(first.manifest.android.sha256, /^[a-f0-9]{64}$/);
  const next = prepareDownloads({ ...build, run: 14 }, first.manifest, dir);
  assert.deepEqual(next.uploads.map(u => u.key), ["android/latest.apk"]);
  assert.equal(next.manifest.android.version, "构建 #14");
  assert.deepEqual(next.manifest.ios, first.manifest.ios);
  const late = prepareDownloads({ ...tag("v1.3.0"), run: 13 }, next.manifest, dir);
  assert.deepEqual(late.uploads.map(u => u.key), ["ios/latest.ipa"]);
  assert.deepEqual(late.manifest.android, next.manifest.android);
  assert.equal(late.manifest.ios.version, "v1.3.0");
  assert.deepEqual(prepareDownloads(build, late.manifest, dir).uploads, []);
});

test("only native release tags and manual main builds can replace downloads", async t => {
  const { prepareDownloads } = await import("../scripts/publish-downloads.mjs");
  const dir = packages(t);
  for (const platform of ["android", "ios"]) {
    const plan = prepareDownloads(tag(platform + "-v2.0.1"), {}, dir);
    assert.deepEqual(Object.keys(plan.manifest), [platform]);
  }
  assert.equal(prepareDownloads({ ...build, platform: "both" }, {}, dir).uploads.length, 2);
  for (const input of [tag("web-v1.2.3"), tag("ota-v1.2.3"), tag("ios-v1.2"), { ...build, platform: "all" },
    { ...build, ref: "refs/heads/experiment" }, { ...build, event: "push" }, { ...build, run: NaN }]) {
    assert.throws(() => prepareDownloads(input, {}, dir));
  }
});

test("invalid metadata or missing or damaged installers stop publication before any upload", async t => {
  const { prepareDownloads } = await import("../scripts/publish-downloads.mjs");
  const dir = packages(t);
  const both = tag("app-v1.2.3");
  assert.throws(() => prepareDownloads(both, { ios: { run: "invalid" } }, dir));
  writeFileSync(join(dir, "gameidea-unsigned.ipa"), "bad archive");
  assert.throws(() => prepareDownloads(both, {}, dir));
  rmSync(join(dir, "gameidea-unsigned.ipa"));
  assert.throws(() => prepareDownloads(both, {}, dir));
});
