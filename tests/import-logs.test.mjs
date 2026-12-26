import assert from "node:assert/strict";
import test from "node:test";
import { printImports } from "../scripts/import-logs.mjs";

const run = { status: "COMPLETED" };

test("import report shows newest batches first in Beijing time and totals only returned rows", (t) => {
  t.mock.method(console, "log", () => {});
  const warn = t.mock.method(console, "warn", () => {});
  const table = t.mock.method(console, "table", () => {});
  const first = { event: "save_batch", timestamp: "2026-01-01T15:30:00.000Z", received: 3, added: 2, skipped: 1 };
  const retry = { ...first, timestamp: "2026-01-01T16:30:00.000Z", added: 0, skipped: 3 };
  const events = [{ source: first }, { source: JSON.stringify(retry) }];
  printImports({ run, events: { count: 4, events } }, 24);
  assert.match(warn.mock.calls[0].arguments[0], /匹配 4 批，仅返回 2 批/);
  assert.deepEqual(table.mock.calls[0].arguments[0], [
    { 北京时间: "2026-01-02 00:30:00", 提交: 3, 成功: 0, 重复忽略: 3 },
    { 北京时间: "2026-01-01 23:30:00", 提交: 3, 成功: 2, 重复忽略: 1 },
    { 北京时间: "合计 2 批", 提交: 6, 成功: 2, 重复忽略: 4 },
  ]);
});

test("empty history is distinct from a failed query or malformed record", (t) => {
  const log = t.mock.method(console, "log", () => {});
  const events = { count: 0, events: [] };
  printImports({ run, events }, 24);
  assert.match(log.mock.calls.at(-1).arguments[0], /未查到/);
  assert.throws(() => printImports({ run: { status: "FAILED" }, events }, 24), /查询结果/);
  assert.throws(() => printImports({ run, events: { events: [{}] } }, 24), /日志格式异常/);
});
