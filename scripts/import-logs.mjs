import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const beijing = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "medium",
});

function importRows(events) {
  return events.map((entry) => {
    // Cloudflare can return a structured source or its serialized JSON.
    const source = entry.source ?? entry;
    const batch = typeof source === "string" ? JSON.parse(source) : source;
    const { event, timestamp, received, added, updated = 0, skipped } = batch;
    if (
      event !== "save_batch" || typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp)) ||
      ![received, added, updated, skipped].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      received !== added + updated + skipped
    ) {
      throw new Error("导入日志格式异常，请在 Cloudflare 控制台检查 save_batch。");
    }
    return {
      timestamp, received, added, updated, skipped,
      updatedIds: batch.updated_postids ?? [],
      skippedIds: batch.skipped_postids ?? [],
      fields: batch.updated_fields ?? [],
    };
  }).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

function showImports(hours) {
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
    throw new Error("请输入 1 至 168 的整数小时数，例如 npm run logs:imports -- 48");
  }
  const now = Date.now();
  const filters = [
    { key: "$workers.scriptName", operation: "eq", type: "string", value: "ke-wan-ji" },
    { key: "event", operation: "eq", type: "string", value: "save_batch" },
  ];
  const output = execFileSync("cf", [
    "o11y", "telemetry", "query", "--view", "events", "--query-id", "save-batches",
    "--timeframe-from", String(now - hours * 3600000), "--timeframe-to", String(now),
    "--parameters-filters", JSON.stringify(filters),
  ], { encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
  printImports(JSON.parse(output), hours);
}

export function printImports({ events, run }, hours) {
  if (run?.status !== "COMPLETED" || !Array.isArray(events?.events)) {
    throw new Error("Cloudflare 未返回完整的查询结果，请稍后重试。");
  }
  const rows = importRows(events.events);
  console.log(`ke-wan-ji · 最近 ${hours} 小时 · 按北京时间倒序`);
  if (events.count > rows.length) {
    console.warn(`匹配 ${events.count} 批，仅返回 ${rows.length} 批。合计只包含下表，请缩短查询时间。`);
  }
  if (!rows.length) {
    console.log("未查到 save_batch 日志。请确认账号、时间范围和线上版本。");
    return;
  }
  const table = rows.map(({ timestamp, received, added, updated, skipped }) => ({
    北京时间: beijing.format(new Date(timestamp)),
    提交: received,
    成功: added,
    重复覆盖: updated,
    重复跳过: skipped,
  }));
  const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
  table.push({
    北京时间: `合计 ${rows.length} 批`,
    提交: sum("received"),
    成功: sum("added"),
    重复覆盖: sum("updated"),
    重复跳过: sum("skipped"),
  });
  console.table(table);
  for (const row of rows) {
    const time = beijing.format(new Date(row.timestamp));
    row.updatedIds.forEach((id, i) => {
      console.log(`${time} 覆盖 ${id}（${row.fields[i]?.join("、") || "未记录字段"}）`);
    });
    if (row.skippedIds.length) console.log(`${time} 跳过 ${row.skippedIds.join("、")}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    showImports(Number(process.argv[2] ?? 24));
  } catch (error) {
    if (error.code === "ENOENT") console.error("请安装 Cloudflare CLI (cf) 并登录。");
    else if (error instanceof SyntaxError) console.error("无法解析 Cloudflare 返回的日志。");
    else if (error.cmd) console.error("查询失败，请检查 cf 登录状态、日志读取权限和网络。");
    else console.error(error.message);
    process.exitCode = 1;
  }
}
