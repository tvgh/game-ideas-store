import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ignored = (path) => /^ideas(?:-[^/]*)?\.json$/.test(path) ||
  path.endsWith(".md") || path.startsWith("docs/");

export function skipBuild(paths) {
  return paths.length > 0 && paths.every(ignored);
}

// Only inputs to the shared web bundle should trigger an automatic OTA.
const mobileFiles = new Set(["index.html", "vite.config.ts", "package.json", "package-lock.json", "mobile.json"]);
export function mobileChanged(paths) {
  return paths.some((path) => !ignored(path) && (path.startsWith("web/") || mobileFiles.has(path)));
}

export function changedPaths(base, head) {
  // Include both sides of renames, including files moved out of web/.
  return execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, head, "--"],
    { encoding: "utf8" }).split("\0").filter(Boolean);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const before = process.env.BEFORE;
  if (!/^[a-f0-9]{40}$/.test(before)) throw new Error("Invalid push base");
  const initial = before === "0".repeat(40);
  if (!initial) execFileSync("git", ["fetch", "--no-tags", "--depth=1", "origin", before]);
  console.log("mobile=" + (initial || mobileChanged(changedPaths(before, "HEAD"))));
}
