import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { ArrowLeft, ChevronDown, ChevronUp, Flame, TrendingUp } from "lucide-react";
import { stringifySearch } from "../lib/game-link";
import { named, PLATFORM_LABEL } from "../lib/ideas";
import {
  describeCountAndShare,
  describeDimensionTotal,
  describeGrowthBadge,
  describeShareDelta,
  describeSparkline,
  formatGrowthBadge,
  formatShareDelta,
  sortTrendItems,
  TREND_DIMENSIONS,
  TREND_WINDOWS,
  type MetricTooltip,
  type TrendDays,
  type TrendDimension,
  type TrendItem,
  type TrendKind,
  type TrendResponse,
  type TrendSortMode,
} from "../lib/trends";

const DEFAULT_VISIBLE = 8;

const HintContext = createContext<{
  activeId: string | null;
  open: (id: string) => void;
  scheduleClose: (id: string) => void;
}>({
  activeId: null,
  open: () => {},
  scheduleClose: () => {},
});

function Hint({
  tip,
  align = "right",
  className = "",
  children,
}: {
  tip: MetricTooltip | null;
  align?: "left" | "right";
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const { activeId, open, scheduleClose } = useContext(HintContext);
  if (!tip) return <>{children}</>;
  const isOpen = activeId === id;

  return (
    <span
      className={"relative inline-flex items-center " + className}
      onPointerEnter={() => open(id)}
      onPointerLeave={() => scheduleClose(id)}
      onFocus={() => open(id)}
      onBlur={() => scheduleClose(id)}
    >
      {children}
      {isOpen && (
        <span
          id={id}
          role="tooltip"
          onPointerEnter={() => open(id)}
          onPointerLeave={() => scheduleClose(id)}
          className={
            "absolute bottom-full z-30 mb-2 w-64 max-w-[calc(100vw-2.5rem)] border-2 border-black bg-white p-2.5 text-left text-xs leading-relaxed text-black shadow-block sm:w-72 " +
            (align === "right" ? "right-0" : "left-0")
          }
        >
          <strong className="mb-1 block border-b border-black/20 pb-1 text-xs font-black">
            {tip.title}
          </strong>
          <span className="block font-semibold text-black/85 whitespace-normal">{tip.body}</span>
        </span>
      )}
    </span>
  );
}

function displayLabel(kind: TrendKind, raw: string) {
  if (kind === "platform") return named(PLATFORM_LABEL, raw);
  return raw;
}

function Sparkline({ series }: { series: number[] }) {
  if (!series.length) return null;
  const width = 72;
  const height = 24;
  const padX = 3;
  const padY = 3;
  const max = Math.max(...series, 1);
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const step = series.length > 1 ? innerW / (series.length - 1) : 0;
  const points = series.map((val, i) => {
    const x = padX + i * step;
    const y = padY + innerH - (val / max) * innerH;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as const;
  });
  const line = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
  const last = points.at(-1)!;
  const first = points[0];
  const area = `${line} L${last[0]},${height - padY} L${first[0]},${height - padY} Z`;

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
      className="h-6 w-[72px] shrink-0 border border-black/30 bg-inset transition-colors hover:border-black"
    >
      <path d={area} fill="#ffe66d" fillOpacity="0.65" />
      <path d={line} fill="none" stroke="#000" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r="2.2" fill="#000" />
    </svg>
  );
}

function badgeClass(tone: "up" | "down" | "flat" | "new"): string {
  switch (tone) {
    case "up":
      return "border-2 border-black bg-[#b8f3c8] text-black";
    case "new":
      return "border-2 border-black bg-accent text-black";
    case "down":
      return "border border-black bg-paper text-muted";
    case "flat":
      return "border border-gray-400 bg-inset text-muted";
  }
}

const POPULAR_TIP: MetricTooltip = {
  title: "热门排行",
  body: "按当前时间窗口内的新增数量从高到低排序，反映当下主流格局。",
};

const RISING_TIP: MetricTooltip = {
  title: "飙升排行",
  body: "优先按份额升幅（%p）与环比增速从高到低排序，并自动过滤极小样本噪点，发现近期快速崛起的新黑马。",
};

function DimensionCard({
  kind,
  title,
  subtitle,
  unit,
  dimension,
  report,
  onSelectTag,
}: {
  kind: TrendKind;
  title: string;
  subtitle: string;
  unit: string;
  dimension: TrendDimension;
  report: TrendResponse;
  onSelectTag: (kind: TrendKind, key: string) => void;
}) {
  const [sortMode, setSortMode] = useState<TrendSortMode>("popular");
  const [expanded, setExpanded] = useState(false);
  const baselineMode = report.coverage.baseline_mode;
  const effectiveMode: TrendSortMode = baselineMode === "none" ? "popular" : sortMode;
  const sorted = sortTrendItems(dimension.items, effectiveMode, dimension.total_current);
  const visible = expanded ? sorted : sorted.slice(0, DEFAULT_VISIBLE);
  const maxCount = Math.max(...sorted.map((item) => item.current), 1);
  const totalTip = describeDimensionTotal(kind);
  const barTip: MetricTooltip = {
    title: "相对体量比例条",
    body: `以当前榜单第 1 名（${maxCount.toLocaleString("zh-CN")} ${unit}）为 100% 满格宽度，直观对比同维度内各标签的体量差距。`,
  };

  return (
    <article className="border-4 border-black bg-white p-4 shadow-card sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-4 border-black pb-3.5">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xl leading-tight font-black sm:text-2xl">{title}</h3>
            <Hint tip={totalTip} align="left">
              <span className="cursor-help border-2 border-black bg-inset px-2 py-0.5 text-xs font-extrabold underline decoration-dotted decoration-muted underline-offset-2 tabular-nums">
                本期 {dimension.total_current.toLocaleString("zh-CN")} {unit}
              </span>
            </Hint>
          </div>
          <p className="text-xs font-semibold text-muted">{subtitle}</p>
        </div>

        {baselineMode !== "none" && dimension.items.length > 1 && (
          <div role="group" aria-label={title + "排序方式"} className="flex shrink-0 items-center gap-1.5">
            <Hint tip={POPULAR_TIP} align="right">
              <button
                type="button"
                className="key key-small text-xs"
                aria-pressed={effectiveMode === "popular"}
                onClick={() => setSortMode("popular")}
              >
                <Flame size={14} aria-hidden="true" />
                热门
              </button>
            </Hint>
            <Hint tip={RISING_TIP} align="right">
              <button
                type="button"
                className="key key-small text-xs"
                aria-pressed={effectiveMode === "rising"}
                onClick={() => setSortMode("rising")}
              >
                <TrendingUp size={14} aria-hidden="true" />
                飙升
              </button>
            </Hint>
          </div>
        )}
      </div>

      {visible.length > 0 ? (
        <>
          <ol role="list" className="divide-y-2 divide-gray-200">
            {visible.map((item: TrendItem, index: number) => {
              const rank = index + 1;
              const name = displayLabel(kind, item.label);
              const sharePct = (item.share * 100).toFixed(1) + "%";
              const barPct = Math.max(4, Math.round((item.current / maxCount) * 100));
              const badge = formatGrowthBadge(item, baselineMode);
              const deltaText = baselineMode !== "none" ? formatShareDelta(item.share_delta_pp) : null;
              const href = "/" + stringifySearch({ [kind]: [item.key] });

              const sparkTip = describeSparkline(item, report, unit);
              const shareTip = describeCountAndShare(item, dimension, report.window, unit);
              const deltaTip = baselineMode !== "none" ? describeShareDelta(item, report.window) : null;
              const growthTip = describeGrowthBadge(item, report.coverage, report.window, unit);

              return (
                <li key={item.key}>
                  <a
                    href={href}
                    onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                      if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                      event.preventDefault();
                      onSelectTag(kind, item.key);
                    }}
                    className="group block -mx-2 px-2 py-3 transition-colors hover:bg-[#fffceb] focus-visible:bg-[#fffceb]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={
                            "inline-flex size-6 shrink-0 items-center justify-center text-xs font-black tabular-nums " +
                            (rank <= 3 ? "border-2 border-black bg-accent" : "border border-black bg-inset")
                          }
                        >
                          {rank}
                        </span>
                        <span className="truncate text-sm font-extrabold group-hover:underline sm:text-base">
                          {name}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-2.5">
                        <Hint tip={sparkTip} align="right" className="hidden cursor-help sm:inline-flex">
                          <Sparkline series={item.series} />
                        </Hint>

                        <div className="flex flex-col items-end tabular-nums">
                          <Hint tip={shareTip} align="right" className="cursor-help">
                            <span className="text-sm font-black underline decoration-dotted decoration-muted underline-offset-2">
                              {item.current.toLocaleString("zh-CN")}
                              <span className="ml-1 text-xs font-bold text-muted">({sharePct})</span>
                            </span>
                          </Hint>
                          {deltaText && (
                            <Hint tip={deltaTip} align="right" className="cursor-help">
                              <span className="text-[11px] font-bold text-muted underline decoration-dotted decoration-muted/70 underline-offset-2">
                                {deltaText}
                              </span>
                            </Hint>
                          )}
                        </div>

                        {badge && (
                          <Hint tip={growthTip} align="right" className="cursor-help">
                            <span
                              className={
                                "inline-flex min-w-[4.75rem] items-center justify-center px-1.5 py-0.5 text-xs font-black whitespace-nowrap tabular-nums " +
                                badgeClass(badge.tone)
                              }
                            >
                              {badge.text}
                            </span>
                          </Hint>
                        )}
                      </div>
                    </div>

                    <Hint tip={barTip} align="left" className="mt-2 flex w-full">
                      <span
                        aria-hidden="true"
                        className="block h-2 w-full overflow-hidden border border-black bg-inset"
                      >
                        <span
                          className={"trend-bar-fill block h-full " + (rank <= 3 ? "bg-coral" : "bg-black")}
                          style={{ "--bar-width": `${barPct}%` } as CSSProperties}
                        />
                      </span>
                    </Hint>
                  </a>
                </li>
              );
            })}
          </ol>

          {sorted.length > DEFAULT_VISIBLE && (
            <div className="mt-4 border-t-2 border-gray-200 pt-3 text-center">
              <button
                type="button"
                className="key key-small text-xs"
                aria-expanded={expanded}
                onClick={() => setExpanded((prev) => !prev)}
              >
                {expanded ? (
                  <>
                    收起列表 <ChevronUp size={15} aria-hidden="true" />
                  </>
                ) : (
                  <>
                    展开全部 {sorted.length} 项 <ChevronDown size={15} aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="mt-4 border-2 border-black bg-inset p-6 text-center text-sm font-bold text-muted">
          该时间窗口暂无已标注的{title}数据
        </div>
      )}
    </article>
  );
}

export function TrendsView({
  days,
  data,
  isPending,
  isRefreshing,
  error,
  onChangeDays,
  onBack,
  onRetry,
  onSelectTag,
}: {
  days: TrendDays;
  data: TrendResponse | undefined;
  isPending: boolean;
  isRefreshing: boolean;
  error: string | undefined;
  onChangeDays: (next: TrendDays) => void;
  onBack: () => void;
  onRetry: () => void;
  onSelectTag: (kind: TrendKind, key: string) => void;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const closeTimer = useRef<number | null>(null);

  function clearCloseTimer() {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }

  function open(id: string) {
    clearCloseTimer();
    setActiveId(id);
  }

  function scheduleClose(id: string) {
    clearCloseTimer();
    closeTimer.current = window.setTimeout(() => {
      setActiveId((curr) => (curr === id ? null : curr));
    }, 90);
  }

  useEffect(() => () => clearCloseTimer(), []);

  // WCAG 1.4.13: Allow dismissing active hover/focus tooltip via Escape without losing focus.
  useEffect(() => {
    if (!activeId) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setActiveId(null);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeId]);

  const bucketLabel =
    data?.bucket_days === 1 ? "按日走势" : data ? `每 ${data.bucket_days} 日走势` : "";

  return (
    <HintContext.Provider value={{ activeId, open, scheduleClose }}>
      <div>
        <div className="catalog-toolbar max-md:sticky max-md:top-0 max-md:z-10 max-md:-mx-4 max-md:bg-paper/95 max-md:px-4 max-md:pt-3 max-md:backdrop-blur-sm">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3 border-b-4 pb-3">
            <div className="flex flex-wrap items-baseline gap-3">
              <h2 id="games-title" className="text-[22px] leading-tight font-black tracking-tight md:text-4xl">
                趋势分析
              </h2>
              {data && (
                <span className="text-xs font-bold text-muted sm:text-sm">
                  {data.window.current_start} 至 {data.window.current_end} · {bucketLabel}
                </span>
              )}
            </div>

            <button type="button" onClick={onBack} className="key max-sm:px-2.5 max-sm:text-xs">
              <ArrowLeft size={16} aria-hidden="true" />
              返回游戏列表
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-2">
            <div role="group" aria-label="统计时间窗口" className="flex items-center gap-2 sm:gap-3">
              {TREND_WINDOWS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className="key max-sm:px-3 max-sm:text-xs"
                  aria-pressed={days === option}
                  onClick={() => onChangeDays(option)}
                >
                  最近 {option} 天
                </button>
              ))}
            </div>

            {data?.coverage.baseline_mode === "daily_avg" && (
              <p className="border-2 border-black bg-accent px-3 py-1 text-xs font-extrabold shadow-key">
                上期历史覆盖 {data.coverage.previous_days} 天，环比增速已按日均折算
              </p>
            )}
            {data?.coverage.baseline_mode === "none" && (
              <p className="border-2 border-black bg-inset px-3 py-1 text-xs font-bold text-muted">
                建库未满 {days} 天
                {data.coverage.first_day ? `（始于 ${data.coverage.first_day}）` : ""}
                ，当前仅展示区间占比与走势
              </p>
            )}
          </div>
        </div>

        {isPending && !data ? (
          <div className="mt-7 grid gap-7 lg:grid-cols-2 lg:gap-8 md:mt-8" aria-busy="true">
            {TREND_DIMENSIONS.map(({ kind }) => (
              <div key={kind} className="game-card gap-4" aria-hidden="true">
                <div className="h-8 w-1/2 bg-paper" />
                <div className="h-64 bg-inset" />
              </div>
            ))}
          </div>
        ) : error && !data ? (
          <div className="mt-8 border-4 bg-white p-8 text-center shadow-card">
            <p className="mb-4 text-lg font-bold" role="alert">
              {error}
            </p>
            <button type="button" className="key key-dark" onClick={onRetry}>
              再试一次
            </button>
          </div>
        ) : data ? (
          <>
            <p className="mt-4 text-xs font-bold text-muted">
              鼠标悬停在走势折线、占比、份额或涨跌徽章上可查看指标计算说明；点击任意标签可筛选对应游戏作品。
            </p>
            <div
              className="mt-4 grid gap-7 lg:grid-cols-2 lg:gap-8 md:mt-6"
              aria-busy={isRefreshing}
            >
              {TREND_DIMENSIONS.map(({ kind, title, subtitle, unit }) => (
                <DimensionCard
                  key={kind}
                  kind={kind}
                  title={title}
                  subtitle={subtitle}
                  unit={unit}
                  dimension={data.dimensions[kind]}
                  report={data}
                  onSelectTag={onSelectTag}
                />
              ))}
            </div>
            {error && (
              <p role="alert" className="mt-4 text-center text-sm font-bold text-muted">
                {error}
              </p>
            )}
          </>
        ) : null}
      </div>
    </HintContext.Provider>
  );
}
