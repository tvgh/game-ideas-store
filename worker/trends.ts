import { Invalid } from "./catalog.ts";

export const TREND_WINDOWS = [7, 30, 90] as const;
export type TrendWindow = (typeof TREND_WINDOWS)[number];
export const TREND_KINDS = ["game_type", "platform", "model", "tool"] as const;
export type TrendKind = (typeof TREND_KINDS)[number];
export type BaselineMode = "full" | "daily_avg" | "none";

export type TrendItem = {
  key: string;
  label: string;
  current: number;
  previous: number;
  share: number;
  previous_share: number | null;
  growth_rate: number | null;
  share_delta_pp: number | null;
  is_new: boolean;
  series: number[];
};

export type TrendDimension = {
  total_current: number;
  total_previous: number;
  items: TrendItem[];
};

export type TrendResponse = {
  days: TrendWindow;
  as_of: string;
  bucket_days: number;
  window: {
    current_start: string;
    current_end: string;
    previous_start: string;
    previous_end: string;
  };
  coverage: {
    first_day: string | null;
    current_days: number;
    previous_days: number;
    baseline_mode: BaselineMode;
  };
  dimensions: Record<TrendKind, TrendDimension>;
};

const TZ_OFFSET_MS = 28_800_000; // UTC+8
const DAY_MS = 86_400_000;
const MAX_ITEMS_PER_KIND = 24;

export const trendRangeSQL = "SELECT min(day) AS first_day FROM daily_totals";
export const trendTagsSQL = `
  SELECT day, kind, value, count
  FROM daily_tags
  WHERE day BETWEEN ? AND ?
`;
export const trendLabelsSQL = `
  SELECT kind, value, label
  FROM facets
  WHERE kind IN ('game_type', 'model', 'tool', 'platform') AND value != 'unspecified'
`;

export function parseTrendDays(raw: string | null): TrendWindow {
  if (raw === null || raw === "") return 7;
  if (raw === "7" || raw === "30" || raw === "90") return Number(raw) as TrendWindow;
  throw new Invalid("Invalid trend window");
}

export function epochToDay(ms: number): number {
  return Math.floor((ms + TZ_OFFSET_MS) / DAY_MS);
}

export function dayToDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function bucketStep(days: TrendWindow): number {
  if (days === 7) return 1;
  if (days === 30) return 3;
  return 6;
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

type RawDailyTag = { day: number; kind: string; value: string; count: number };
type RawFacetLabel = { kind: string; value: string; label: string };

export function buildTrends(
  days: TrendWindow,
  nowMs: number,
  firstDay: number | null,
  rows: RawDailyTag[],
  labels: RawFacetLabel[],
): TrendResponse {
  const endDay = epochToDay(nowMs);
  const currStart = endDay - days + 1;
  const prevEnd = currStart - 1;
  const prevStart = currStart - days;
  const step = bucketStep(days);
  const bucketCount = days / step;

  const currentCovered =
    firstDay === null ? 0 : Math.max(0, Math.min(days, endDay - Math.max(currStart, firstDay) + 1));
  const previousCovered =
    firstDay === null ? 0 : Math.max(0, Math.min(days, prevEnd - Math.max(prevStart, firstDay) + 1));
  const baselineMode: BaselineMode =
    previousCovered === 0
      ? "none"
      : previousCovered >= Math.ceil(days * 0.8)
        ? "full"
        : "daily_avg";

  const labelMap = new Map<string, string>();
  for (const item of labels) {
    labelMap.set(item.kind + "\0" + item.value, item.label);
  }

  type Acc = {
    current: number;
    previous: number;
    series: number[];
  };
  const byKind: Record<TrendKind, Map<string, Acc>> = {
    game_type: new Map(),
    platform: new Map(),
    model: new Map(),
    tool: new Map(),
  };

  for (const row of rows) {
    if (!(row.kind in byKind)) continue;
    const map = byKind[row.kind as TrendKind];
    let acc = map.get(row.value);
    if (!acc) {
      acc = { current: 0, previous: 0, series: Array<number>(bucketCount).fill(0) };
      map.set(row.value, acc);
    }
    if (row.day >= currStart && row.day <= endDay) {
      acc.current += row.count;
      const index = Math.floor((row.day - currStart) / step);
      if (index >= 0 && index < bucketCount) acc.series[index] += row.count;
    } else if (row.day >= prevStart && row.day <= prevEnd) {
      acc.previous += row.count;
    }
  }

  const dimensions = {} as Record<TrendKind, TrendDimension>;
  for (const kind of TREND_KINDS) {
    const entries = [...byKind[kind].entries()];
    let totalCurrent = 0;
    let totalPrevious = 0;
    for (const [, acc] of entries) {
      totalCurrent += acc.current;
      totalPrevious += acc.previous;
    }

    const allItems: TrendItem[] = entries
      .filter(([, acc]) => acc.current > 0)
      .map(([key, acc]) => {
        const share = totalCurrent > 0 ? round(acc.current / totalCurrent, 4) : 0;
        const previousShare =
          baselineMode !== "none" && totalPrevious > 0 ? round(acc.previous / totalPrevious, 4) : null;
        const shareDeltaPp =
          previousShare !== null ? round((share - previousShare) * 100, 1) : null;

        let growthRate: number | null = null;
        let isNew = false;
        if (baselineMode === "full") {
          if (acc.previous > 0) {
            growthRate = round((acc.current - acc.previous) / acc.previous, 4);
          } else if (acc.current > 0) {
            isNew = true;
          }
        } else if (baselineMode === "daily_avg" && currentCovered > 0 && previousCovered > 0) {
          if (acc.previous > 0) {
            const currAvg = acc.current / currentCovered;
            const prevAvg = acc.previous / previousCovered;
            growthRate = round((currAvg - prevAvg) / prevAvg, 4);
          } else if (acc.current > 0) {
            isNew = true;
          }
        }

        return {
          key,
          label: labelMap.get(kind + "\0" + key) ?? key,
          current: acc.current,
          previous: acc.previous,
          share,
          previous_share: previousShare,
          growth_rate: growthRate,
          share_delta_pp: shareDeltaPp,
          is_new: isNew,
          series: acc.series,
        };
      });

    // Keep top items by volume AND top items by share gain so client switching is instant.
    const byPopular = [...allItems].sort(
      (a, b) => b.current - a.current || b.previous - a.previous || a.label.localeCompare(b.label),
    );
    const byRising = [...allItems].sort(
      (a, b) =>
        (b.share_delta_pp ?? -Infinity) - (a.share_delta_pp ?? -Infinity) ||
        (b.growth_rate ?? -Infinity) - (a.growth_rate ?? -Infinity) ||
        b.current - a.current ||
        a.label.localeCompare(b.label),
    );
    const selected = new Map<string, TrendItem>();
    for (const item of byPopular.slice(0, MAX_ITEMS_PER_KIND)) selected.set(item.key, item);
    for (const item of byRising.slice(0, MAX_ITEMS_PER_KIND)) {
      if (!selected.has(item.key)) selected.set(item.key, item);
    }

    dimensions[kind] = {
      total_current: totalCurrent,
      total_previous: totalPrevious,
      items: [...selected.values()].sort(
        (a, b) => b.current - a.current || b.previous - a.previous || a.label.localeCompare(b.label),
      ),
    };
  }

  return {
    days,
    as_of: new Date(nowMs).toISOString(),
    bucket_days: step,
    window: {
      current_start: dayToDate(currStart),
      current_end: dayToDate(endDay),
      previous_start: dayToDate(prevStart),
      previous_end: dayToDate(prevEnd),
    },
    coverage: {
      first_day: firstDay === null ? null : dayToDate(firstDay),
      current_days: currentCovered,
      previous_days: previousCovered,
      baseline_mode: baselineMode,
    },
    dimensions,
  };
}

export async function queryTrends(
  db: D1Database,
  params: URLSearchParams,
  nowMs = Date.now(),
): Promise<TrendResponse> {
  const days = parseTrendDays(params.get("days"));
  const endDay = epochToDay(nowMs);
  const prevStart = endDay - days * 2 + 1;
  const [rangeRes, tagsRes, labelsRes] = await db.batch<Record<string, unknown>>([
    db.prepare(trendRangeSQL),
    db.prepare(trendTagsSQL).bind(prevStart, endDay),
    db.prepare(trendLabelsSQL),
  ]);
  const rawFirst = rangeRes.results[0]?.first_day;
  const firstDay = typeof rawFirst === "number" ? rawFirst : null;
  return buildTrends(
    days,
    nowMs,
    firstDay,
    tagsRes.results as unknown as RawDailyTag[],
    labelsRes.results as unknown as RawFacetLabel[],
  );
}
