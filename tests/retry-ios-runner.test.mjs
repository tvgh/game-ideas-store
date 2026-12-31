import assert from "node:assert/strict";
import test from "node:test";
import { retryIOSRunner } from "../scripts/retry-ios-runner.mjs";

function simulate({ job, android = "success", note, run } = {}) {
  const writes = [];
  const reads = {
    "actions/runs/42/attempts/1/jobs": { jobs: [
      { id: 7, name: "build (ios)", conclusion: "cancelled", runner_id: 0, runner_name: "", steps: [], ...job },
      { id: 8, name: "build (android)", conclusion: android },
    ] },
    "check-runs/7/annotations": [{
      annotation_level: "failure",
      message: "The job was not acquired by Runner of type hosted even after multiple attempts",
      ...note,
    }],
    "actions/runs/42": {
      run_attempt: 1, status: "completed", conclusion: "failure", path: ".github/workflows/app-build.yml", ...run,
    },
  };
  retryIOSRunner("42", (path, method) => method === "POST" ? writes.push(path) : reads[path]);
  return writes;
}

test("hosted runner acquisition failure retries just the unstarted iOS job", () => {
  assert.deepEqual(simulate(), ["actions/jobs/7/rerun"]);
});

test("never retry an actual build, capacity notice, manual cancellation or later attempt", () => {
  for (const scenario of [
    { job: { runner_id: 11 } }, { job: { steps: [{ name: "Set up job" }] } },
    { job: { conclusion: "success" } }, { android: "failure" },
    { note: { annotation_level: "notice" } }, { note: { message: "Internal server error" } },
    { run: { conclusion: "cancelled" } }, { run: { run_attempt: 2 } }, { run: { status: "queued" } },
    { run: { path: ".github/workflows/ci.yml" } },
  ]) assert.deepEqual(simulate(scenario), []);
});
