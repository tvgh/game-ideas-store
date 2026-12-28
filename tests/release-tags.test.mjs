import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkReleaseTag } from "../scripts/check-release-tag.mjs";

test("each version tag has one push workflow and preserves the original v alias", () => {
  const routes = {
    ci: ["web-", "server-"],
    "hot-update": ["ota-"],
    "app-build": ["android-", "ios-", "app-", ""],
  };
  for (const [workflow, prefixes] of Object.entries(routes)) {
    const yaml = readFileSync(`.github/workflows/${workflow}.yml`, "utf8");
    const tags = yaml.match(/^    tags:\n((?:      - .*\n)+)/m)?.[1] ?? "";
    const patterns = tags.trim().split("\n").map(line => line.trim().slice(2).replace(/['"]/g, ""));
    assert.deepEqual(patterns.sort(), prefixes.map(prefix => prefix + "v[0-9]+.[0-9]+.[0-9]+").sort());
    assert.match(yaml, /uses: \.\/\.github\/workflows\/archive-release\.yml/);
  }
});

test("production tags tolerate imported data and docs but reject stale code", () => {
  for (const tag of ["web-v1.2.0", "server-v1.2.0", "ota-v10.12.345"]) {
    checkReleaseTag(tag, [], "true");
    checkReleaseTag(tag, ["ideas.json", "ideas-01.json", "README.md"], "true");
    for (const file of ["web/src/main.tsx", "worker/index.ts"]) {
      assert.throws(() => checkReleaseTag(tag, ["ideas.json", file], "true"), /differs from main/);
    }
  }
  for (const tag of ["web-v1.2", "web-v1x2x3", "ota-v1.2.3-beta", "ios-v1.0.0", "v1.2.3"]) {
    assert.throws(() => checkReleaseTag(tag, [], "true"), /Invalid deployment tag/);
  }
});

test("only tags that publish OTA require the mobile updates switch", () => {
  checkReleaseTag("server-v1.2.0", [], "false");
  for (const tag of ["web-v1.2.0", "ota-v1.2.0"]) {
    for (const flag of [undefined, "false"]) {
      assert.throws(() => checkReleaseTag(tag, [], flag), /MOBILE_UPDATES_ENABLED/);
    }
  }
});
