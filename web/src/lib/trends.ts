import { catalogFetch } from "../platform/catalog.ts";

export const TREND_WINDOWS = [7, 30, 90] as const;
export type TrendDays = (typeof TREND_WINDOWS)[number];
export type TrendKind = "game_type" | "platform" | "model" | "tool";
export type BaselineMode = "full" | "daily_avg" | "none";
export type TrendSortMode = "popular" | "rising";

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
  days: TrendDays;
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

export const TREND_DIMENSIONS: readonly {
  kind: TrendKind;
  title: string;
  subtitle: string;
  unit: string;
}[] = [
  {
    kind: "game_type",
    title: "游戏类型",
    subtitle: "已标注类型作品中的玩法品类占比与增幅",
    unit: "款",
  },
  {
    kind: "platform",
    title: "运行平台",
    subtitle: "已注明运行载体的作品平台分布与增幅",
    unit: "款",
  },
  {
    kind: "model",
    title: "AI 模型",
    subtitle: "作品提及的大模型使用热度与份额变化",
    unit: "次提及",
  },
  {
    kind: "tool",
    title: "开发工具",
    subtitle: "引擎、渲染库与编程工具使用热度变化",
    unit: "次提及",
  },
];

export function parseTrendDaysParam(value: unknown): TrendDays | undefined {
  const num = typeof value === "string" ? Number(value) : value;
  if (num === 7 || num === 30 || num === 90) return num;
  return undefined;
}

export async function fetchTrends(
  days: TrendDays,
  fresh: boolean,
  signal: AbortSignal,
): Promise<TrendResponse> {
  const params = new URLSearchParams({ days: String(days) });
  if (fresh) params.set("fresh", "1");
  const response = await catalogFetch("/ideas/trends?" + params, signal);
  if (!response.ok) {
    throw new Error(response.status === 400 ? "趋势时间范围无效" : "趋势数据暂时无法加载，请稍后重试");
  }
  return response.json();
}

export function sortTrendItems(
  items: TrendItem[],
  mode: TrendSortMode,
  totalCurrent: number,
): TrendItem[] {
  if (mode === "popular") {
    return [...items].sort(
      (a, b) => b.current - a.current || b.previous - a.previous || a.label.localeCompare(b.label),
    );
  }
  const minSample = totalCurrent >= 30 ? 3 : 1;
  const candidates = items.filter((item) => item.current >= minSample);
  const pool = candidates.length ? candidates : items;
  return [...pool].sort(
    (a, b) =>
      (b.share_delta_pp ?? -Infinity) - (a.share_delta_pp ?? -Infinity) ||
      (b.growth_rate ?? -Infinity) - (a.growth_rate ?? -Infinity) ||
      b.current - b.previous - (a.current - a.previous) ||
      b.current - a.current ||
      a.label.localeCompare(b.label),
  );
}

export type GrowthBadge = {
  text: string;
  tone: "up" | "down" | "flat" | "new";
};

export function formatGrowthBadge(item: TrendItem, baselineMode: BaselineMode): GrowthBadge | null {
  if (baselineMode === "none") return null;
  if (item.is_new) return { text: "★ 新上榜", tone: "new" };
  if (item.growth_rate === null) return null;
  const pct = Math.round(item.growth_rate * 100);
  if (pct > 0) return { text: `▲ +${pct}%`, tone: "up" };
  if (pct < 0) return { text: `▼ ${pct}%`, tone: "down" };
  return { text: "持平 0%", tone: "flat" };
}

export function formatShareDelta(deltaPp: number | null): string | null {
  if (deltaPp === null) return null;
  if (deltaPp > 0) return `份额 +${deltaPp.toFixed(1)}%p`;
  if (deltaPp < 0) return `份额 ${deltaPp.toFixed(1)}%p`;
  return "份额 0.0%p";
}

export type MetricTooltip = {
  title: string;
  body: string;
};

export function describeDimensionTotal(kind: TrendKind): MetricTooltip {
  switch (kind) {
    case "game_type":
      return {
        title: "已标注类型作品总数",
        body: "当前时间窗口内标注了游戏类型的作品总数（未注明类型的作品不计入占比分母）。",
      };
    case "platform":
      return {
        title: "已注明平台作品总数",
        body: "当前时间窗口内注明了运行载体的作品总数（已剔除“未注明”记录）。",
      };
    case "model":
      return {
        title: "模型累计提及次数",
        body: "当前时间窗口内作品提及 AI 模型的总次数（单款作品若使用多个模型会分别计入）。",
      };
    case "tool":
      return {
        title: "工具累计提及次数",
        body: "当前时间窗口内作品提及引擎、库或辅助工具的总次数（单款作品可包含多个工具）。",
      };
  }
}

export function describeSparkline(
  item: TrendItem,
  data: Pick<TrendResponse, "days" | "bucket_days" | "window">,
  unit: string,
): MetricTooltip {
  const peak = Math.max(...item.series, 0);
  const title =
    data.bucket_days === 1
      ? `近 ${data.days} 天按日新增走势`
      : `近 ${data.days} 天分段走势（每点 = ${data.bucket_days} 天）`;
  const intro =
    data.bucket_days === 1
      ? `共 ${item.series.length} 个点，从左到右对应 ${data.window.current_start} 至 ${data.window.current_end} 每日新增，最右黑点为今天。`
      : `共 ${item.series.length} 个点，从左到右每点代表连续 ${data.bucket_days} 天新增合计（${data.window.current_start} 至 ${data.window.current_end}），最右黑点为最近 ${data.bucket_days} 天。`;
  const detail = `纵轴按自身单段峰值（${peak} ${unit}）缩放；各段依次为：${item.series.join(" → ")}（合计 ${item.current} ${unit}）。`;
  return { title, body: `${intro} ${detail}` };
}

export function describeCountAndShare(
  item: TrendItem,
  dimension: Pick<TrendDimension, "total_current">,
  window: TrendResponse["window"],
  unit: string,
): MetricTooltip {
  const pct = (item.share * 100).toFixed(1);
  return {
    title: "本期数量与维度内占比",
    body: `${window.current_start} 至 ${window.current_end} 内新增 ${item.current.toLocaleString("zh-CN")} ${unit}；占本卡片本期总数（${dimension.total_current.toLocaleString("zh-CN")} ${unit}）的 ${pct}%。`,
  };
}

export function describeShareDelta(
  item: TrendItem,
  window: TrendResponse["window"],
): MetricTooltip | null {
  if (item.share_delta_pp === null || item.previous_share === null) return null;
  const currPct = (item.share * 100).toFixed(1);
  const prevPct = (item.previous_share * 100).toFixed(1);
  const signed =
    item.share_delta_pp > 0
      ? `+${item.share_delta_pp.toFixed(1)}%p`
      : `${item.share_delta_pp.toFixed(1)}%p`;
  return {
    title: "份额变化（百分点 %p）",
    body: `本期占比 ${currPct}% − 上期（${window.previous_start} 至 ${window.previous_end}）占比 ${prevPct}% = ${signed}。正值表示在大盘中扩大份额，可排除全站收录总量波动的干扰。`,
  };
}

export function describeGrowthBadge(
  item: TrendItem,
  coverage: TrendResponse["coverage"],
  window: TrendResponse["window"],
  unit: string,
): MetricTooltip | null {
  if (coverage.baseline_mode === "none") return null;
  if (item.is_new) {
    const scope =
      coverage.baseline_mode === "full"
        ? `上一周期（${window.previous_start} 至 ${window.previous_end}）`
        : `上一周期已覆盖的 ${coverage.previous_days} 天内`;
    return {
      title: "新上榜标签",
      body: `${scope}记录为 0 ${unit}，本期新增 ${item.current.toLocaleString("zh-CN")} ${unit}。`,
    };
  }
  if (item.growth_rate === null) return null;
  const pct = Math.round(item.growth_rate * 100);
  const signed = pct > 0 ? `+${pct}%` : `${pct}%`;
  if (coverage.baseline_mode === "full") {
    return {
      title: "自身数量环比涨跌幅",
      body: `对比上一等长周期（${window.previous_start} 至 ${window.previous_end}）：(本期 ${item.current} − 上期 ${item.previous}) ÷ 上期 ${item.previous} = ${signed}。`,
    };
  }
  const currAvg = (item.current / Math.max(1, coverage.current_days)).toFixed(2);
  const prevAvg = (item.previous / Math.max(1, coverage.previous_days)).toFixed(2);
  return {
    title: "日均数量环比涨跌幅",
    body: `上期历史仅覆盖 ${coverage.previous_days} 天，已按日均折算：本期日均 ${currAvg} ${unit}/天（${item.current}÷${coverage.current_days}天）对比上期日均 ${prevAvg} ${unit}/天（${item.previous}÷${coverage.previous_days}天），变化 ${signed}。`,
  };
}
