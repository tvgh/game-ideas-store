// Processing nodes have no catalog, D1 or upload credentials.
import { parseArgs } from "node:util";
import { hostname } from "node:os";
import { resolve, join } from "node:path";
import { stat } from "node:fs/promises";
import { mediaPool as pool } from "../web/src/lib/media-limits.ts";
import { defaultRoot, drain, openQueue, readJob, scan } from "./media-queue.mjs";

const { values } = parseArgs({ options: {
  root: { type: "string" }, id: { type: "string", default: hostname().split(".")[0] },
  lanes: { type: "string", default: "large" }, concurrency: { type: "string" },
  once: { type: "boolean" }, status: { type: "boolean" },
} });
const root = resolve(values.root || defaultRoot);
if (values.status) {
  const jobs = await scan(root);
  const paused = await stat(join(root, "queue", ".paused")).then(() => true, e => {
    if (e.code !== "ENOENT") throw e;
    return false;
  });
  console.log({ root, paused, jobs: jobs.size });
  for (const [key, job] of jobs) {
    const meta = await readJob(job.dir).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!meta) continue;
    const seconds = Math.max(0, Math.floor((Date.now() - meta.queued) / 1000));
    const priority = job.state === "completed" ? 0 : meta.priority;
    console.log(job.state, key, meta.lane, "P" + priority, seconds + "s");
  }
} else if (values.once) {
  await openQueue(root);
  const counts = await drain(root, values.id, values.lanes.split(","), Number(values.concurrency ?? pool.nodeConcurrency));
  if (counts.completed || counts.failed) console.log(new Date().toISOString(), counts);
  if (counts.failed) process.exitCode = 1;
} else throw new Error("Use --once or --status");
