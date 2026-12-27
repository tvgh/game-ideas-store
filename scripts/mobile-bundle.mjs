import { execFileSync } from "node:child_process";
import { createPrivateKey } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import config from "../mobile.json" with { type: "json" };
import { fingerprint, sha256, signRelease } from "./mobile-release.mjs";
import { verifyRelease } from "../web/src/platform/release.ts";

const key = createPrivateKey(process.env.MOBILE_SIGNING_KEY ||
  readFileSync(resolve(homedir(), ".config/ke-wan-ji/mobile-signing.pem")));
if (fingerprint(key) !== config.pin) throw new Error("签名密钥与 App 内的公钥指纹不匹配");

const html = readFileSync("dist-app/index.html", "utf8");
const build = Number(html.match(/name="mobile-build" content="(\d+)"/)?.[1]);
const output = resolve("mobile-out");
mkdirSync(output, { recursive: true });
const tmp = resolve(output, "bundle.tmp.zip");
rmSync(tmp, { force: true });
execFileSync("zip", ["-q", "-X", "-r", tmp, ".", "-x", "_redirects", ".*", "*/.*", "*.map"], {
  cwd: "dist-app", env: { PATH: process.env.PATH, COPYFILE_DISABLE: "1" },
});
const checksum = sha256(readFileSync(tmp));
const manifest = signRelease({ native: config.native, build, checksum }, key);
if (!(await verifyRelease(manifest, config.native, 0, config.pin))) throw new Error("更新包签名验证失败");
renameSync(tmp, resolve(output, checksum + ".zip"));
writeFileSync(resolve(output, "latest.json"), JSON.stringify(manifest) + "\n");
console.log("已签名并校验", config.native, build, checksum);
