import type { Breakdown, QuotaReport, TrafficRange, TrafficReport, Usage } from "../web/src/admin/analytics-types.ts";
import { dayToDate, epochToDay } from "./trends.ts";

export type AnalyticsEnv = {
  ANALYTICS_SQL?: AnalyticsSQLBinding;
  ANALYTICS_PLAN?: string;
};

const DAY = 86_400_000;
const BEIJING_OFFSET = 8 * 3_600_000;
const HOST = "www.gameidea.net";
const windowSQL = "timestamp >= $start AND timestamp < $end";
const trafficSQL = `FROM events.rumPageloadEvents WHERE requestHost = '${HOST}' AND ${windowSQL}`;
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

// The binding supplies account scope. Only server-generated dates are parameters.
function queries(env: AnalyticsEnv, start: number, end: number) {
  const params = { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
  return async (query: string) => {
    if (!env.ANALYTICS_SQL) return null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await Promise.race([
        env.ANALYTICS_SQL.query({ query, params }),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 7000); }),
      ]);
      return result && Array.isArray(result.data) ? result.data : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

function count(value: unknown) {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

type Dimension = "refererHost" | "clientCountryCode" | "deviceType" | "userAgentBrowser";

function labelFor(dimension: Dimension, value: unknown) {
  const label = typeof value === "string" ? value.trim() : "";
  if (dimension === "refererHost") {
    // Never relay URLs, IP literals or credentials from an untrusted referrer.
    if (label.length <= 253 && /^(?:[a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]{0,62}$/i.test(label)) {
      return label.toLowerCase();
    }
    return "直接访问或来源未知";
  }
  return /^[\p{L}\d ._()+-]{1,64}$/u.test(label) && !/\d+\.\d+\.\d+\.\d+/.test(label) ? label : "未知";
}

async function distribution(run: ReturnType<typeof queries>, dimension: Dimension): Promise<Breakdown | null> {
  const excludeSelf = dimension === "refererHost" ? "AND refererHost != requestHost" : "";
  const rows = await run(`SELECT ${dimension} AS label, COUNT(*) AS hits ${trafficSQL}
    ${excludeSelf} GROUP BY ${dimension} ORDER BY hits DESC LIMIT 20`);
  if (!rows) return null;
  const groups = new Map<string, number>();
  for (const row of rows) {
    const hits = count(row.hits);
    if (hits === null) return null;
    const label = labelFor(dimension, row.label);
    groups.set(label, (groups.get(label) ?? 0) + hits);
  }
  return Array.from(groups, ([label, hits]) => ({ label, hits })).sort((a, b) => b.hits - a.hits);
}

function trend(rows: Record<string, unknown>[] | null, first: number, days: number) {
  if (!rows) return null;
  const daily = Array.from({ length: days }, (_, i) => dayToDate(first + i));
  const values = new Map<string, { pv: number; visits: number }>();
  for (const row of rows) {
    const pv = count(row.pv);
    const visits = count(row.visits);
    if (typeof row.day !== "string" || !daily.includes(row.day) || values.has(row.day) ||
        pv === null || visits === null) return null;
    values.set(row.day, { pv, visits });
  }
  return daily.map(date => ({ date, ...(values.get(date) ?? { pv: null, visits: null }) }));
}

async function traffic(env: AnalyticsEnv, range: TrafficRange, now: number): Promise<TrafficReport> {
  const days = range === "30d" ? 30 : range === "7d" ? 7 : 1;
  const first = epochToDay(now) - (range === "today" ? 0 : days);
  const start = first * DAY - BEIJING_OFFSET;
  const end = range === "today" ? now : start + days * DAY;
  const run = queries(env, start, end);
  const [rows, sources, countries, devices, browsers] = await Promise.all([
    run(`SELECT toDate(timestamp + INTERVAL '8' HOUR) AS day, COUNT(*) AS pv,
      countIf(refererHost != requestHost) AS visits ${trafficSQL} GROUP BY day ORDER BY day LIMIT 30`),
    distribution(run, "refererHost"),
    distribution(run, "clientCountryCode"),
    distribution(run, "deviceType"),
    distribution(run, "userAgentBrowser"),
  ]);
  const daily = trend(rows, first, days);
  const totals = daily && rows?.length ? daily.reduce((sum, d) => ({
    pv: sum.pv + (d.pv ?? 0), visits: sum.visits + (d.visits ?? 0),
  }), { pv: 0, visits: 0 }) : null;
  return { range, start, end, queried_at: now, daily, totals, sources, countries, devices, browsers };
}

async function quota(env: AnalyticsEnv, now: number): Promise<QuotaReport> {
  const start = Math.floor(now / DAY) * DAY;
  const run = queries(env, start, now);
  const [workers, d1] = await Promise.all([
    run(`SELECT COUNT(*) AS requests, countIf(scriptName = 'ke-wan-ji') AS site
      FROM events.workersInvocations WHERE invocationType = 'fetch' AND ${windowSQL}`),
    run(`SELECT COUNT(*) AS samples, SUM(rowsRead) AS reads, SUM(rowsWritten) AS writes
      FROM events.d1BackendRequest WHERE ${windowSQL}`),
  ]);
  function usage(used: number, limit: number): Usage {
    if (env.ANALYTICS_PLAN !== "free") return { used, limit: null };
    return { used, limit, remaining: Math.max(0, limit - used), percent: 100 * used / limit, excess: Math.max(0, used - limit) };
  }
  const requests = count(workers?.[0]?.requests);
  const site = count(workers?.[0]?.site);
  const sample = count(d1?.[0]?.samples) ? d1?.[0] : null;
  const reads = count(sample?.reads);
  const writes = count(sample?.writes);
  return {
    start, reset_at: start + DAY, queried_at: now,
    workers: requests && site !== null && site <= requests ? { ...usage(requests, 100_000), site } : null,
    reads: reads === null ? null : usage(reads, 5_000_000),
    writes: writes === null ? null : usage(writes, 100_000),
  };
}

function validRange(value: string): value is TrafficRange {
  return ["today", "yesterday", "7d", "30d"].includes(value);
}

export async function analyticsReport(request: Request, url: URL, env: AnalyticsEnv) {
  const params = url.searchParams;
  const report = params.get("report");
  const range = params.get("range") ?? "30d";
  const keys = [...params.keys()];
  if ((report !== "traffic" && report !== "quota") || !validRange(range) ||
      new Set(keys).size !== keys.length || keys.some(key => key !== "report" && !(report === "traffic" && key === "range"))) {
    return Response.json({ detail: "报表参数无效" }, { status: 400, headers });
  }

  // A named cache stores complete snapshots only. Never use the public request or response as a cache entry.
  const now = Date.now();
  const isQuota = report === "quota";
  const day = (time: number) => isQuota ? Math.floor(time / DAY) : epochToDay(time);
  const ttl = isQuota ? 30 : 900;
  const scope = isQuota ? (env.ANALYTICS_PLAN === "free" ? "free" : "unknown") : range;
  const key = new Request(`https://${HOST}/_reports/${report}/${scope}/${day(now)}`);
  function respond(data: TrafficReport | QuotaReport) {
    if (day(Date.now()) !== day(data.queried_at)) {
      return Response.json({ detail: "统计日期已切换，请刷新" }, { status: 503, headers });
    }
    return Response.json(data, { headers });
  }
  let cache: Cache | undefined;
  try {
    if (env.ANALYTICS_SQL && typeof caches !== "undefined") cache = await caches.open("admin-analytics-v1");
  } catch { /* The binding can still serve live results. */ }
  if (cache && request.headers.get("X-Analytics-Refresh") !== "1") {
    try {
      const hit = await cache.match(key);
      const saved = await hit?.json<TrafficReport | QuotaReport>();
      if (saved && day(saved.queried_at) === day(now) && Date.now() - saved.queried_at < ttl * 1000) {
        return respond(saved);
      }
    } catch { /* Cache failures do not block a live query. */ }
  }

  const data = isQuota ? await quota(env, now) : await traffic(env, range, now);
  const complete = "workers" in data ? data.workers && data.reads && data.writes
    : data.daily && data.sources && data.countries && data.devices && data.browsers;
  if (cache && complete && day(Date.now()) === day(now)) {
    const cached = Response.json(data, { headers: { "Cache-Control": `max-age=${ttl}` } });
    try { await cache.put(key, cached); } catch { /* Return fresh data even when storage fails. */ }
  }
  return respond(data);
}
