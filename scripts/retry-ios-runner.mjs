import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function retryIOSRunner(id, api) {
  if (!/^\d+$/.test(id)) throw new Error("Invalid workflow run ID");
  const run = `actions/runs/${id}`;
  const { jobs } = api(`${run}/attempts/1/jobs`);
  const ios = jobs.find(job => job.name === "build (ios)");
  if (!ios || !["cancelled", "failure"].includes(ios.conclusion) ||
      ios.runner_id || ios.runner_name || ios.steps?.length) return false;
  if (jobs.some(job => job.name === "build (android)" && job.conclusion !== "success")) return false;

  const notes = api(`check-runs/${ios.id}/annotations`);
  if (!notes.some(note => note.annotation_level === "failure" &&
    note.message.includes("The job was not acquired by Runner of type hosted"))) return false;

  // A maintainer may already have started a manual rerun.
  const latest = api(run);
  if (latest.run_attempt !== 1 || latest.status !== "completed" || latest.conclusion !== "failure" ||
      latest.path !== ".github/workflows/app-build.yml") return false;
  api(`actions/jobs/${ios.id}/rerun`, "POST");
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const retried = retryIOSRunner(process.env.RUN_ID, (path, method = "GET") => {
    const response = execFileSync("gh", ["api", "--method", method, `repos/${process.env.GITHUB_REPOSITORY}/${path}`],
      { encoding: "utf8" });
    if (method === "GET") return JSON.parse(response);
  });
  console.log(retried ? "Requested one iOS runner retry." : "No eligible runner failure.");
}
