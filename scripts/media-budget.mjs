// Read-only. No access to the upload secret or the production catalog is needed.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

const execute = promisify(execFile);
const database = "695e97ac-7bde-4bd1-aab5-8a900550454f";
const bucket = "ke-wan-ji-media";

// Upper estimate using the announced higher Standard storage rate.
// Usage above each free tier is rounded up by billing unit.
export function estimate(gbMonths, classA, classB) {
  const units = (value, included, size) => Math.ceil(Math.max(0, value - included) / size);
  return units(gbMonths, 10, 1) * 0.0185 +
    units(classA, 1e6, 1e6) * 4.50 +
    units(classB, 10e6, 1e6) * 0.36;
}

async function cf(...args) {
  const { stdout } = await execute("cf", args, { timeout: 90000 });
  return JSON.parse(stdout);
}

async function report() {
  const [ledger, buckets, managed, domains, subscriptions] = await Promise.all([
    cf("d1", "query", database, "--sql", "SELECT bytes, operations, day FROM budget WHERE id=1"),
    cf("r2", "buckets", "list"),
    cf("r2", "buckets", "domains", "managed", "get", bucket),
    cf("r2", "buckets", "domains", "custom", "list", "--bucket-name", bucket),
    cf("accounts", "subscriptions", "get"),
  ]);
  const { bytes, operations, day } = ledger[0].results[0];
  console.log("媒体预留存储 " + (bytes / 1e9).toFixed(3) + " / 9 GB，含在途及未确认写入");
  console.log("最近有同步的 UTC 日期 " + day + "，上传和列目录 " + operations + " / 5000 次");
  const onlyBucket = buckets.buckets.length === 1 && buckets.buckets[0].name === bucket;
  const privateBucket = managed.enabled === false && domains.domains.length === 0;
  const freePlan = subscriptions.every(s => ["free", "teams_free", "r2_paid"].includes(s.rate_plan.id));
  if (!onlyBucket || !privateBucket || !freePlan || bytes > 9e9 || operations > 5000) {
    console.warn("收费条件可能已变化，请核对共享用量、存储桶公开状态和 Workers 套餐。");
    process.exitCode = 1;
    return;
  }
  // A monthly interval may straddle 32 different UTC dates.
  const cost = estimate(9, 5000 * 32, 100000 * 32);
  console.log("按 32 个 UTC 日期估算，A 类最多 16 万次，B 类最多 320 万次。");
  console.log("仅计本站受控路径，预计 R2 每月新增费用 $" + cost.toFixed(2) + "。实际账单以 Cloudflare 为准。");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await report();
