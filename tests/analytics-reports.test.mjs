import assert from "node:assert/strict";
import test from "node:test";
import { handleAdmin } from "../worker/admin.ts";

const now = Date.parse("2026-12-31T04:00:00Z");
const historical = [13, 26, 16, 1, 5].map((pv, i) => ({
  day: "2026-12-" + (26 + i), pv, visits: [13, 18, 9, 1, 3][i],
}));
function sample(sql) {
  if (sql.includes("workersInvocations")) return [{ requests: 25000, site: 4762 }];
  if (sql.includes("d1BackendRequest")) return [{ samples: 18, reads: "1000000", writes: 10000 }];
  if (sql.includes("toDate")) return historical;
  if (sql.includes("GROUP BY refererHost")) return [{ label: "", hits: 40 }, { label: "example.org", hits: 4 }];
  return [{ label: "A", hits: 61 }];
}

function setup(t, rows = sample, time = now) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: time });
  const calls = [];
  const env = {
    ANALYTICS_PLAN: "free",
    ANALYTICS_SQL: {
      async query({ query, params }) {
        calls.push({ query, params });
        const data = await rows(query);
        return { data, rows: data.length, statistics: { abr_multiplier: 1 } };
      },
    },
  };
  async function get(query, refresh = false) {
    const url = new URL("https://www.gameidea.net/api/admin/analytics?report=" + query);
    const request = new Request(url, { headers: refresh ? { "X-Analytics-Refresh": "1" } : {} });
    const res = await handleAdmin(request, url, {}, env, { id: "test", role: "admin" });
    assert.equal(res.status, 200);
    return res.json();
  }
  return { get, env, calls };
}

test("traffic replays the 30 Beijing days, leaving the first 25 missing", async (t) => {
  const { get, calls } = setup(t);
  const report = await get("traffic");
  assert.equal(report.range, "30d");
  assert.equal(report.daily.length, 30);
  assert.deepEqual(report.daily[0], { date: "2026-12-01", pv: null, visits: null });
  assert.ok(report.daily.slice(0, 25).every(day => day.pv === null && day.visits === null));
  assert.deepEqual(report.daily.slice(25), historical.map(({ day, ...values }) => ({ date: day, ...values })));
  assert.deepEqual(report.totals, { pv: 61, visits: 44 });
  assert.deepEqual(report.sources, [{ label: "直接访问或来源未知", hits: 40 }, { label: "example.org", hits: 4 }]);
  assert.equal(calls.length, 5);
  const sql = calls.map(c => c.query).join("\n");
  assert.match(sql, /toDate\(timestamp \+ INTERVAL '8' HOUR\)/);
  assert.match(sql, /countIf\(refererHost != requestHost\)/);
  assert.match(sql, /AND refererHost != requestHost\s+GROUP BY refererHost/);
  for (const dim of ["clientCountryCode", "deviceType", "userAgentBrowser"]) assert.ok(sql.includes("GROUP BY " + dim));
  assert.doesNotMatch(sql, /accountTag|zoneTag|FORMAT/i);
});

test("each range binds the same exclusive UTC window for every main-site dimension", async (t) => {
  const { get, calls } = setup(t, () => []);
  for (const [range, start] of [["today", "12-30"], ["yesterday", "12-29"], ["7d", "12-23"], ["30d", "11-30"]]) {
    const report = await get("traffic&range=" + range);
    assert.equal(report.totals, null);
    assert.equal(report.daily.length, parseInt(range) || 1);
    assert.equal(calls.length, 5);
    for (const { query, params } of calls.splice(0)) {
      assert.match(query, /events.rumPageloadEvents/);
      assert.match(query, /requestHost = 'www.gameidea.net'/);
      assert.match(query, /timestamp >= \$start AND timestamp < \$end/);
      assert.deepEqual(params, { start: "2026-" + start + "T16:00:00.000Z",
        end: range === "today" ? new Date(now).toISOString() : "2026-12-30T16:00:00.000Z" });
    }
  }
});

test("quota uses UTC, counts site fetches once and calculates Free balances", async (t) => {
  const { get, calls } = setup(t);
  const quota = await get("quota");
  assert.equal(quota.start, Date.parse("2026-12-31T00:00Z"));
  assert.equal(quota.reset_at, Date.parse("2027-01-01T00:00Z"));
  assert.equal(quota.queried_at, now);
  assert.equal(quota.workers.site, 4762);
  assert.deepEqual([quota.workers, quota.reads, quota.writes].map(m => [m.used, m.limit, m.remaining, m.percent]), [
    [25000, 100000, 75000, 25], [1000000, 5000000, 4000000, 20], [10000, 100000, 90000, 10],
  ]);
  assert.equal(calls.length, 2);
  for (const { query, params } of calls) {
    assert.deepEqual(params, { start: "2026-12-31T00:00:00.000Z", end: new Date(now).toISOString() });
    assert.match(query, /timestamp >= \$start AND timestamp < \$end/);
    if (query.includes("workersInvocations")) {
      assert.match(query, /invocationType = 'fetch'/);
      assert.match(query, /countIf\(scriptName = 'ke-wan-ji'\)/);
    } else assert.match(query, /SUM\(rowsRead\).*SUM\(rowsWritten\).*events.d1BackendRequest/s);
  }
});

test("excess, unknown plan and missing usage are distinct from verified zero", async (t) => {
  const { get, env } = setup(t, sql => sql.includes("workersInvocations")
    ? [{ requests: 111111, site: 0 }] : [{ samples: 2, reads: null, writes: 0 }]);
  const quota = await get("quota");
  assert.equal(quota.workers.remaining, 0);
  assert.equal(quota.workers.excess, 11111);
  assert.equal(quota.reads, null);
  assert.equal(quota.writes.used, 0);
  delete env.ANALYTICS_PLAN;
  assert.deepEqual((await get("quota")).workers, { used: 111111, site: 0, limit: null });
  env.ANALYTICS_SQL.query = async () => ({ data: [{ samples: 0, reads: 0, writes: 0, requests: 0, site: 0 }] });
  const missing = await get("quota");
  assert.equal(missing.reads, null);
  assert.equal(missing.workers, null);
});

test("D1 timeout and a failed traffic dimension stay local and never leak upstream errors", async (t) => {
  const { get, env } = setup(t, sql => {
    if (sql.includes("d1BackendRequest")) return new Promise(() => {});
    if (sql.includes("deviceType")) throw Error("private failure");
    if (sql.includes("GROUP BY refererHost")) return [{ label: "192.0.2.1", hits: 1 }, { label: "https://private/", hits: 2 }];
    return sample(sql);
  });
  const pending = get("quota");
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(8000);
  const quota = await pending;
  assert.equal(quota.workers.used, 25000);
  assert.equal(quota.reads, null);
  assert.equal(quota.writes, null);
  const traffic = await get("traffic");
  assert.equal(traffic.devices, null);
  assert.equal(traffic.totals.visits, 44);
  assert.doesNotMatch(JSON.stringify(traffic), /private|192\.0/);
  delete env.ANALYTICS_SQL;
  assert.equal((await get("traffic")).daily, null);
  assert.equal((await get("quota")).workers, null);
});

test("manual refresh, TTL and day boundaries invalidate only the affected aggregate", async (t) => {
  const { get, calls } = setup(t, sql => sql.includes("rumPageloadEvents") ? [] : sample(sql), Date.parse("2026-12-31T15:59:58Z"));
  const cache = new Map();
  const previous = globalThis.caches;
  globalThis.caches = { open: async () => ({
    match(key) { return cache.get(key.url)?.clone(); },
    put(key, res) { cache.set(key.url, res); },
  }) };
  t.after(() => { globalThis.caches = previous; });
  await get("traffic");
  await get("traffic&range=30d");
  assert.equal(calls.length, 5);
  t.mock.timers.tick(3000);
  await get("traffic");
  assert.equal(calls.length, 10);
  await get("traffic", true);
  assert.equal(calls.length, 15);
  t.mock.timers.tick(900000);
  await get("traffic");
  assert.equal(calls.length, 20);
  t.mock.timers.setTime(Date.parse("2026-12-31T23:59:20Z"));
  await get("quota");
  t.mock.timers.tick(29999);
  await get("quota");
  assert.equal(calls.length, 22);
  t.mock.timers.tick(1);
  await get("quota");
  assert.equal(calls.length, 24);
  t.mock.timers.tick(11000);
  assert.equal((await get("quota")).start, Date.parse("2027-01-01T00:00Z"));
  assert.equal(calls.length, 26);
});

test("quota refresh merges clicks, pauses while hidden and cancels a late UTC-day request", async (t) => {
  const { watchReport } = await import("../web/src/admin/analytics-refresh.ts");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-31T23:57:50Z") });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const loads = [];
  const view = watchReport(doc, true, async (signal, manual) => {
    loads.push({ signal, manual });
    if (manual) await new Promise(resolve => signal.addEventListener("abort", resolve));
  });
  assert.equal(loads.length, 1);
  await Promise.resolve();
  t.mock.timers.tick(60000);
  assert.equal(loads.length, 2);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(60000);
  assert.equal(loads.length, 2);
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(loads.length, 3);
  await Promise.resolve();
  view.refresh();
  view.refresh();
  assert.equal(loads.length, 4);
  assert.ok(loads[3].manual);
  t.mock.timers.tick(10000);
  assert.ok(loads[3].signal.aborted);
  assert.equal(loads.length, 5);
  view.stop();
  t.mock.timers.tick(60000);
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(loads.length, 5);
});

test("traffic never polls or refreshes on focus", async (t) => {
  const { watchReport } = await import("../web/src/admin/analytics-refresh.ts");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  let loads = 0;
  const view = watchReport(doc, false, async () => { loads++; });
  await Promise.resolve();
  t.mock.timers.tick(900000);
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(loads, 1);
  view.refresh();
  assert.equal(loads, 2);
  view.stop();
});

test("a missing named cache does not prevent live usage queries", async (t) => {
  const { get } = setup(t);
  const previous = globalThis.caches;
  globalThis.caches = { default: {} };
  t.after(() => { globalThis.caches = previous; });
  assert.equal((await get("quota")).workers.used, 25000);
});

test("a cache lookup finishing after UTC midnight never returns yesterday's quota", async (t) => {
  const { env } = setup(t, sample, Date.parse("2026-12-31T23:59:59Z"));
  const previous = globalThis.caches;
  globalThis.caches = { open: async () => ({
    match() {
      const hit = Response.json({ queried_at: Date.now(), workers: { used: 12345 } });
      t.mock.timers.tick(1500);
      return hit;
    },
  }) };
  t.after(() => { globalThis.caches = previous; });
  const url = new URL("https://www.gameidea.net/api/admin/analytics?report=quota");
  const response = await handleAdmin(new Request(url), url, {}, env, { role: "admin" });
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /12345/);
});
