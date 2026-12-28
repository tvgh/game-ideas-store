import { changedPaths, mobileChanged } from "./build-scope.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import config from "../mobile.json" with { type: "json" };

const { MOBILE_R2_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, GITHUB_SHA: sha } = process.env;
if (!token || !/^[a-f0-9]{32}$/.test(account) || !/^[a-f0-9]{40}$/.test(sha)) {
  throw new Error("Missing upload configuration");
}
delete process.env.MOBILE_R2_TOKEN;
const manifest = JSON.parse(readFileSync("mobile-out/latest.json", "utf8"));
if (!/^[a-f0-9]{64}$/.test(manifest.checksum)) throw new Error("Invalid bundle checksum");

// R2's S3 interface accepts bucket-scoped object credentials. Keep both values out of arguments and logs.
const auth = await fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", {
  headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(15000),
});
if (!auth.ok) throw new Error("R2 token verification failed: HTTP " + auth.status);
const { result } = await auth.json();
if (result?.status !== "active" || !result.id) throw new Error("Inactive R2 token");
const credentials = {
  AWS_ACCESS_KEY_ID: result.id,
  AWS_SECRET_ACCESS_KEY: createHash("sha256").update(token).digest("hex"),
  AWS_REQUEST_CHECKSUM_CALCULATION: "when_required",
};

async function publish(key, type) {
  const file = "mobile-out/" + key;
  execFileSync("aws", [
    "s3api", "put-object", "--bucket", "ke-wan-ji-updates", "--key", key,
    "--body", file, "--content-type", type, "--region", "auto",
    "--endpoint-url", "https://" + account + ".r2.cloudflarestorage.com",
  ], { env: { ...process.env, ...credentials }, stdio: ["ignore", "ignore", "inherit"] });
  const response = await fetch(config.origin + "/" + key, { redirect: "error", signal: AbortSignal.timeout(60000) });
  if (!response.ok || !Buffer.from(await response.arrayBuffer()).equals(readFileSync(file))) {
    throw new Error("Public R2 object does not match " + key);
  }
  console.log("Verified", key, "for", sha);
}

await publish(manifest.checksum + ".zip", "application/zip");
execFileSync("git", ["fetch", "--no-tags", "--depth=1", "origin", "main"]);
// A data import or backend-only push does not schedule another mobile release.
if (mobileChanged(changedPaths(sha, "FETCH_HEAD"))) {
  if (process.env.GITHUB_REF_TYPE === "tag") {
    throw new Error("The frontend advanced during this tagged release. The live manifest was not replaced.");
  }
  console.log("A newer frontend is queued. Leaving the current manifest in place.");
} else {
  await publish("latest.json", "application/json");
}
