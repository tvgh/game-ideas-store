import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { r2Credentials } from "./r2-credentials.mjs";

const installers = {
  android: {
    file: "gameidea-debug.apk", key: "android/latest.apk", type: "application/vnd.android.package-archive",
    entries: ["AndroidManifest.xml", "classes.dex"],
  },
  ios: {
    file: "gameidea-unsigned.ipa", key: "ios/latest.ipa", type: "application/octet-stream",
    entries: ["Payload/App.app/Info.plist"],
  },
};

export function prepareDownloads({ ref, event, platform, run, sha, publishedAt }, current, dir) {
  const tag = event === "push" && /^refs\/tags\/(?:(android|ios|app)-)?(v\d+\.\d+\.\d+)$/.exec(ref);
  const manual = event === "workflow_dispatch" && ref === "refs/heads/main";
  const target = tag ? (tag[1] === "app" || !tag[1] ? "both" : tag[1]) : manual && platform;
  if (!["both", "android", "ios"].includes(target) || !Number.isSafeInteger(run) || run < 1 ||
      !/^[0-9a-f]{40}$/.test(sha) || !Number.isFinite(Date.parse(publishedAt))) {
    throw new Error("Invalid native build");
  }
  for (const [os, item] of Object.entries(current)) {
    if (!Object.hasOwn(installers, os) || !Number.isSafeInteger(item.run) || item.run < 1 ||
        !item.version || !Number.isSafeInteger(item.size) || item.size < 1 || !/^[0-9a-f]{64}$/.test(item.sha256)) {
      throw new Error("Invalid download manifest");
    }
  }
  const manifest = { ...current };
  const uploads = [];
  for (const [os, installer] of Object.entries(installers)) {
    if (target !== "both" && target !== os) continue;
    // A slow iOS runner or a rerun must never roll back a newer single-platform build.
    if (current[os]?.run >= run) continue;
    const file = join(dir, installer.file);
    execFileSync("unzip", ["-tq", file], { stdio: "ignore" });
    execFileSync("unzip", ["-tq", file, ...installer.entries], { stdio: "ignore" });
    const data = readFileSync(file);
    manifest[os] = {
      version: tag ? tag[2] : `构建 #${run}`, run, sha, publishedAt, size: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    };
    uploads.push({ ...installer, file });
  }
  return { manifest, uploads };
}

async function publish() {
  const { DOWNLOADS_R2_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
  delete process.env.DOWNLOADS_R2_TOKEN;
  if (!/^[a-f0-9]{32}$/.test(account)) throw new Error("Missing R2 account");
  const env = { ...process.env, ...await r2Credentials(token) };
  const dir = mkdtempSync(join(tmpdir(), "downloads-"));
  const s3 = (command, key, ...args) => execFileSync("aws", [
    "s3api", command, "--bucket", "ke-wan-ji-downloads", "--key", key,
    "--region", "auto", "--endpoint-url", `https://${account}.r2.cloudflarestorage.com`, ...args,
  ], { env, timeout: 120000, stdio: "pipe" });
  function upload({ key, type, file }, ttl) {
    const attachment = key === "latest.json" ? [] :
      ["--content-disposition", `attachment; filename="gameidea.${key.split(".").pop()}"`];
    s3("put-object", key, "--body", file, "--content-type", type, "--cache-control",
      `public, max-age=0, s-maxage=${ttl}`, ...attachment);
    // Read from the origin. An existing edge cache may still contain the previous installer.
    const check = join(dir, "verify");
    s3("get-object", key, check);
    if (!readFileSync(check).equals(readFileSync(file))) throw new Error("Verification failed for " + key);
    console.log("Verified", key);
  }

  try {
    const file = join(dir, "latest.json");
    let current;
    try {
      s3("get-object", "latest.json", file);
      current = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (!error.stderr?.toString().includes("(NoSuchKey)")) throw error;
      current = {};
    }
    const { manifest, uploads } = prepareDownloads({
      ref: env.GITHUB_REF, event: env.GITHUB_EVENT_NAME, platform: env.DOWNLOAD_PLATFORM,
      run: Number(env.GITHUB_RUN_NUMBER), sha: env.GITHUB_SHA, publishedAt: new Date().toISOString(),
    }, current, "packages");
    if (!uploads.length) return console.log("A matching or newer build is already available.");
    for (const item of uploads) upload(item, 300);
    writeFileSync(file, JSON.stringify(manifest) + "\n");
    upload({ key: "latest.json", file, type: "application/json" }, 60);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await publish();
