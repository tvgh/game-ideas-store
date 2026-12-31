import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const maxRetries = 50;
const retryWindow = 30 * 86_400_000;
// Do not revive failed builds from before app-v1.0.0.
const rollout = Date.parse("2026-12-31T05:16:59Z");

function eligible(run, repo, since) {
  return run.status === "completed" && run.conclusion === "failure" &&
    run.path === ".github/workflows/app-build.yml" && run.head_repository?.full_name === repo &&
    ["push", "workflow_dispatch"].includes(run.event) && Date.parse(run.created_at) >= since &&
    Number.isInteger(run.run_attempt) && run.run_attempt >= 1 && run.run_attempt <= maxRetries;
}

function retryRun(run, api, repo, since) {
  const path = `actions/runs/${run.id}`;
  const { jobs } = api(`${path}/attempts/${run.run_attempt}/jobs`);
  const ios = jobs.find(job => job.name === "build (ios)");
  if (!ios || !["cancelled", "failure"].includes(ios.conclusion) ||
      ios.runner_id || ios.runner_name || ios.steps?.length) return;
  if (jobs.some(job => job.name === "build (android)" && job.conclusion !== "success")) return;

  const notes = api(`check-runs/${ios.id}/annotations`);
  if (!notes.some(note => note.annotation_level === "failure" &&
    note.message.includes("The job was not acquired by Runner of type hosted"))) return;

  // A maintainer may have started a manual rerun during the scan.
  const latest = api(path);
  if (latest.run_attempt !== run.run_attempt || !eligible(latest, repo, since)) return;
  api(`actions/jobs/${ios.id}/rerun`, "POST");
  console.log(`Run ${run.id}: requested iOS retry ${run.run_attempt}/${maxRetries}`);
}

export function retryIOSRunner(repo, api, now = Date.now()) {
  const since = Math.max(rollout, now - retryWindow);
  const created = encodeURIComponent(">=" + new Date(since).toISOString());
  const query = `actions/workflows/app-build.yml/runs?status=failure&created=${created}&per_page=100`;
  // Gather the pages before rerunning any jobs, which changes the failure list.
  const pending = new Map();
  for (let page = 1; page <= 10; page++) {
    const { workflow_runs: runs } = api(`${query}&page=${page}`);
    for (const run of runs) {
      if (eligible(run, repo, since)) pending.set(run.id, run);
    }
    if (runs.length < 100) break;
  }

  const failed = [];
  for (const run of pending.values()) {
    try {
      retryRun(run, api, repo, since);
    } catch (error) {
      console.error(`Unable to check run ${run.id}: ${error.message}`);
      failed.push(run.id);
    }
  }
  if (failed.length) throw new Error(`Failed to process runs: ${failed.join(", ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.env.GITHUB_REPOSITORY;
  retryIOSRunner(repo, (path, method = "GET") => {
    const response = execFileSync("gh", ["api", "--method", method, `repos/${repo}/${path}`],
      { encoding: "utf8", timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    if (method === "GET") return JSON.parse(response);
  });
}
