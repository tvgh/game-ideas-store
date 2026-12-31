import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { retryIOSRunner } from "../scripts/retry-ios-runner.mjs";

const now = Date.parse("2027-02-10T08:00:00Z");
const repo = "owner/app";
function simulate({ attempt = 1, job, android = "success", note, run, latest, paginate = false } = {}) {
  const trigger = {
    id: 42, run_attempt: attempt, status: "completed", conclusion: "failure",
    event: "push", path: ".github/workflows/app-build.yml", head_repository: { full_name: repo },
    created_at: "2027-02-10T07:30:00Z", ...run,
  };
  const writes = [];
  const reads = {
    [`actions/runs/42/attempts/${attempt}/jobs`]: { jobs: [
      { id: 700 + attempt, name: "build (ios)", conclusion: "cancelled", runner_id: 0, runner_name: "", steps: [], ...job },
      ...(android ? [{ id: 8, name: "build (android)", conclusion: android }] : []),
    ] },
    [`check-runs/${700 + attempt}/annotations`]: [{
      annotation_level: "failure",
      message: "The job was not acquired by Runner of type hosted even after multiple attempts",
      ...note,
    }],
    "actions/runs/42": { ...trigger, ...latest },
  };
  retryIOSRunner(repo, (path, method) => {
    if (method === "POST") return writes.push(path);
    if (path.startsWith("actions/workflows/app-build.yml/runs?")) {
      const params = new URLSearchParams(path.split("?")[1]);
      assert.equal(params.get("status"), "failure");
      assert.equal(params.get("created"), ">=2027-01-11T08:00:00.000Z");
      if (paginate && params.get("page") === "1") {
        return { workflow_runs: Array.from({ length: 100 }, () => ({ ...trigger, run_attempt: 51 })) };
      }
      return { workflow_runs: [trigger] };
    }
    assert.ok(path in reads, path);
    return reads[path];
  }, now);
  return writes;
}

test("poll every five minutes without overlapping scans", () => {
  const yaml = readFileSync(".github/workflows/retry-ios-runner.yml", "utf8");
  assert.match(yaml, /cron: ["']\*\/5 \* \* \* \*["']/);
  assert.match(yaml, /cancel-in-progress: false/);
  assert.doesNotMatch(yaml, /workflow_run:/);
});

test("use the current iOS job for retries 1 through 50, including iOS-only dispatch", () => {
  for (const attempt of [1, 2, 49, 50]) {
    assert.deepEqual(simulate({ attempt }), [`actions/jobs/${700 + attempt}/rerun`]);
  }
  assert.deepEqual(simulate({ attempt: 51 }), []);
  assert.deepEqual(simulate({ android: null, run: { event: "workflow_dispatch" }, paginate: true }), ["actions/jobs/701/rerun"]);
});

test("skip unrelated runs, active builds, manual cancellations, stale attempts and expired runs", () => {
  for (const scenario of [
    { job: { runner_id: 11 } }, { job: { steps: [{ name: "Set up job" }] } },
    { job: { conclusion: "success" } }, { android: "failure" },
    { note: { annotation_level: "notice" } }, { note: { message: "Internal server error" } },
    { run: { conclusion: "cancelled" } }, { run: { status: "queued" } },
    { run: { path: ".github/workflows/ci.yml" } }, { run: { event: "pull_request" } },
    { run: { head_repository: { full_name: "other/app" } } }, { run: { created_at: "2026-12-25T00:00:00Z" } },
    { latest: { run_attempt: 2 } }, { latest: { status: "in_progress" } }, { latest: { conclusion: "success" } },
  ]) assert.deepEqual(simulate(scenario), []);
});
