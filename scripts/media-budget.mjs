// Read-only. No access to the upload secret or the production catalog is needed.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { GB, maxStorageBytes, mediaLimits } from "../web/src/lib/media-limits.ts";

const execute = promisify(execFile);
const database = "695e97ac-7bde-4bd1-aab5-8a900550454f";
const bucket = "ke-wan-ji-media";

const { firstWarningGB, secondWarningGB, maxStorageGB, dailyClassA } = mediaLimits;
const newRate = 0.0185;
// The existing subscription predates 2027-01-01.
export function storageRate(date = new Date()) {
  return date.getTime() < Date.parse("2027-03-15T00:00:00Z") ? 0.015 : newRate;
}

// Usage above each free tier is rounded up by billing unit.
export function estimate(gbMonths, classA, classB, rate = newRate) {
  const units = (value, included, size) => Math.ceil(Math.max(0, value - included) / size);
  const total = units(gbMonths, 10, 1) * rate +
    units(classA, 1e6, 1e6) * 4.50 +
    units(classB, 10e6, 1e6) * 0.36;
  // Preserve the four decimal places of the tariff before rounding to cents.
  return Number(total.toFixed(4));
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
  console.log(`媒体预留存储 ${(bytes / GB).toFixed(3)} / ${maxStorageGB} GB，含在途及未确认写入`);
  console.log(`Mac mini 在 ${firstWarningGB} GB 和 ${secondWarningGB} GB 提醒，超出 ${maxStorageGB} GB 时拒绝新增。`);
  console.log(`最近有同步的 UTC 日期 ${day}，上传和列目录 ${operations} / ${dailyClassA} 次`);
  const onlyBucket = buckets.buckets.length === 1 && buckets.buckets[0].name === bucket;
  const privateBucket = managed.enabled === false && domains.domains.length === 0;
  const freePlan = subscriptions.every(s => ["free", "teams_free", "r2_paid"].includes(s.rate_plan.id));
  if (!onlyBucket || !privateBucket || !freePlan || bytes > maxStorageBytes || operations > dailyClassA) {
    console.warn("收费条件可能已变化，请核对共享用量、存储桶公开状态和 Workers 套餐。");
    process.exitCode = 1;
    return;
  }
  // A monthly interval may straddle 32 different UTC dates.
  const a = dailyClassA * 32;
  const b = 100_000 * 32;
  const rate = storageRate();
  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const cost = (gb, price) => usd.format(estimate(gb, a, b, price));
  console.log(`按 32 个 UTC 日期估算，A 类最多 ${a} 次，B 类最多 ${b} 次。`);
  console.log(`按现价，整月保持当前预留量约 ${cost(bytes / GB, rate)}，整月满额约 ${cost(maxStorageGB, rate)}。`);
  if (rate !== newRate) console.log(`2027-03-15 调价后，整月满额约 ${cost(maxStorageGB, newRate)}。`);
  console.log("仅计本站受控路径，实际账单以 Cloudflare 为准。");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await report();
