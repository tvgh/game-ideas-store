import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { skipBuild, changedPaths } from "./build-scope.mjs";

// These tags change production. Native builds only archive files, so they can target older commits.
export function checkReleaseTag(tag, paths, updatesEnabled) {
  const match = /^(web|server|ota)-v[0-9]+\.[0-9]+\.[0-9]+$/.exec(tag);
  if (!match) throw new Error("Invalid deployment tag");
  if (paths.length && !skipBuild(paths)) {
    throw new Error("The tagged code differs from main. Use a new tag on the current production code.");
  }
  if (match[1] !== "server" && updatesEnabled !== "true") {
    throw new Error("This tag requires MOBILE_UPDATES_ENABLED=true");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  execFileSync("git", ["fetch", "--no-tags", "--depth=1", "origin", "main"]);
  checkReleaseTag(process.env.GITHUB_REF_NAME, changedPaths("HEAD", "FETCH_HEAD"), process.env.MOBILE_UPDATES_ENABLED);
}
