import { useEffect, useRef, useState } from "react";
import { ChartLine, Gauge, RefreshCw } from "lucide-react";
import type { Auth } from "../auth/account";
import { AccountChanged } from "../auth/api";
import { fetchAnalytics } from "./api";
import { watchReport } from "./analytics-refresh";
import type { Breakdown, DailyTraffic, QuotaReport, TrafficRange, TrafficReport, Usage } from "./analytics-types";

const ranges = { today: "今天", yesterday: "昨天", "7d": "近 7 天", "30d": "近 30 天" } as const;
const number = (value: number | null) => value === null ? "—" : value.toLocaleString("zh-CN");
const beijing = (ms: number) => new Date(ms + 28_800_000).toISOString().slice(0, 19).replace("T", " ");
const pvColor = "#1748ca";
const visitsColor = "#b73723";
const note = "text-xs leading-relaxed font-semibold text-muted";

function TrendChart({ daily }: { daily: DailyTraffic[] }) {
  const [focus, setFocus] = useState<number | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, entry.contentRect.width)));
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  const step = Math.max(1, Math.ceil(Math.max(...daily.map(d => d.pv ?? 0)) / 4));
  const left = 20 + number(step * 4).length * 8;
  const space = width - left - 21;
  const last = daily.length - 1;
  const x = (i: number) => left + (last ? i / last : 0.5) * space;
  const y = (n: number) => 192 - (n * 44) / step;
  const interval = Math.max(1, Math.ceil(last * 52 / space));
  const selected = daily[focus ?? last];
  const describe = (d: DailyTraffic) => d.date + (d.pv === null ? "　无记录" : `　PV ${number(d.pv)}　Visits ${number(d.visits)}`);
  const missing = daily.filter(d => d.pv === null).length;

  return (
    <div ref={container} className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
        <span>{missing ? `${missing} 天无记录，折线留空` : "每日趋势"}</span>
        <output className="bg-inset px-2 py-1 tabular-nums">{describe(selected)}</output>
      </div>
      <svg viewBox={`0 0 ${width} 230`} className="mt-1 block w-full" aria-label="每日浏览量与访问次数，详见每日明细" role="img"
        onPointerLeave={() => setFocus(null)}
        onPointerMove={e => {
          const pos = e.clientX - e.currentTarget.getBoundingClientRect().left;
          setFocus(Math.min(last, Math.max(0, Math.round((pos - left) * last / space))));
        }}>
        {[0, 1, 2, 3, 4].map(n => (
          <g key={n} transform={`translate(0 ${y(n * step)})`}>
            <text x={left - 11} y={4} textAnchor="end" fontSize="11" fontWeight="700">{number(n * step)}</text>
            <line x1={left} x2={width - 21} stroke={n ? "#ccd1da" : "black"} strokeDasharray={n ? "4 4" : undefined} />
          </g>
        ))}
        {daily.map((d, i) => (
          <g key={d.date} transform={`translate(${x(i)} 0)`}>
            <title>{describe(d)}</title>
            {focus === i && <line y1={10} y2={192} stroke="#5c6472" />}
            <line y1={192} y2={198} stroke="black" />
            {(i === last || (i % interval === 0 && last - i >= interval)) && (
              <text y={216} textAnchor="middle" fontSize="11" fontWeight="700">{d.date.slice(5)}</text>
            )}
          </g>
        ))}
        {(["pv", "visits"] as const).map(key => (
          <g key={key} stroke={key === "pv" ? pvColor : visitsColor} fill="white" strokeWidth="2.5">
            {daily.map((d, i) => {
              const value = d[key];
              const prev = daily[i - 1]?.[key];
              if (value === null) return null;
              return (
                <g key={d.date}>
                  {prev != null && <line x1={x(i - 1)} y1={y(prev)} x2={x(i)} y2={y(value)}
                    strokeDasharray={key === "visits" ? "6 4" : undefined} />}
                  {key === "pv" ? <circle cx={x(i)} cy={y(value)} r={4.5} /> :
                    <rect x={x(i) - 2} y={y(value) - 2} width={4} height={4} />}
                </g>
              );
            })}
          </g>
        ))}
      </svg>
      <details className="text-xs font-bold">
        <summary className="w-fit cursor-pointer py-1">每日明细</summary>
        <table className="mt-2 w-full text-right tabular-nums">
          <thead><tr><th className="text-left">北京时间</th><th>PV</th><th>Visits</th></tr></thead>
          <tbody>{daily.map(d => (
            <tr key={d.date} className="border-t border-black/15">
              <th className="py-1 text-left">{d.date}</th>
              {d.pv === null ? <td colSpan={2} className="text-muted">无记录</td> :
                <><td>{number(d.pv)}</td><td>{number(d.visits)}</td></>}
            </tr>
          ))}</tbody>
        </table>
      </details>
    </div>
  );
}

function Distribution({ title, rows, visits }: { title: string; rows: Breakdown | null; visits?: boolean }) {
  return (
    <section className="min-w-0 border-t-2 border-black pt-3">
      <h3 className="mb-3 flex justify-between font-black">
        {title}<span className={note}>前 20 · {visits ? "Visits" : "PV"}</span>
      </h3>
      {!rows?.length ? <p className={note}>{rows ? "无记录" : "暂不可用"}</p> : (
        <ol className="max-h-64 space-y-1.5 overflow-y-auto">
          {rows.map(({ label, hits }) => (
            <li className="relative flex items-center justify-between gap-2 px-2 py-1 text-sm font-bold" key={label}>
              <span className={"absolute inset-y-0 left-0 " + (visits ? "bg-coral/25" : "bg-blue-100")}
                style={{ width: `${100 * hits / (rows[0].hits || 1)}%` }} />
              <span className="relative break-all">{label}</span>
              <span className="relative tabular-nums">{number(hits)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Traffic({ data, stale }: { data: TrafficReport; stale: boolean }) {
  const first = beijing(data.start).slice(0, 10);
  const last = data.range === "today" ? beijing(data.end) : beijing(data.end - 1).slice(0, 10);
  return (
    <>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-black">主站访问趋势</h2>
          <p className={note}>
            www.gameidea.net<span className="max-sm:hidden"> · </span>
            <span className="max-sm:block">北京时间 {data.range === "today" ? `${first} 00:00 至 ${last.slice(11)}`
              : first === last ? first : `${first} 至 ${last}`}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 sm:gap-x-6">
          {(["pv", "visits"] as const).map(key => (
            <div className="flex items-baseline gap-1 font-bold sm:gap-2" key={key} style={{ color: key === "pv" ? pvColor : visitsColor }}>
              <span className={"my-auto w-3 border-t-[3px] sm:w-5 " + (key === "visits" ? "border-dashed" : "")} />
              <span className="text-sm">{key === "pv" ? "浏览量 PV" : "访问次数 Visits"}</span>
              <strong className="text-2xl font-black tabular-nums">{number(data.totals?.[key] ?? null)}</strong>
            </div>
          ))}
        </div>
      </div>
      {data.daily && <TrendChart daily={data.daily} />}
      <p className={note + " mt-2"}>
        Visits 估算直接访问与外部来源的访问次数，不代表独立访客。统计可能包含管理员访问和单页路由变化。
      </p>
      <div className="mt-5 grid gap-x-8 gap-y-6 sm:grid-cols-2">
        <Distribution title="来源域名" rows={data.sources} visits />
        <Distribution title="国家或地区" rows={data.countries} />
        <Distribution title="设备" rows={data.devices} />
        <Distribution title="浏览器" rows={data.browsers} />
      </div>
      <p className={note + " mt-5"}>
        {data.daily && <>{stale && "已过期 · "}最近成功查询 {beijing(data.queried_at)}（北京时间）。</>}
        Cloudflare 可能采样并自动加权，数据可能延迟。
      </p>
    </>
  );
}

type Reading<T> = { value: T; time: number; stale: boolean };
type QuotaState = Pick<QuotaReport, "start" | "reset_at"> & {
  [K in "workers" | "reads" | "writes"]: Reading<NonNullable<QuotaReport[K]>> | null;
};

function quotaReadings(data: QuotaReport | null, previous: QuotaState | null, start: number): QuotaState {
  function reading<T>(value: T | null | undefined, old?: Reading<T> | null) {
    if (data && value != null) return { value, time: data.queried_at, stale: false };
    return old && old.time >= start ? { ...old, stale: true } : null;
  }
  return {
    start, reset_at: data?.reset_at ?? start + 86_400_000,
    workers: reading(data?.workers, previous?.workers),
    reads: reading(data?.reads, previous?.reads),
    writes: reading(data?.writes, previous?.writes),
  };
}

function QuotaRow({ title, unit, reading }: { title: string; unit: string; reading: Reading<Usage & { site?: number }> | null }) {
  const usage = reading?.value;
  return (
    <section className="grid items-center gap-x-8 gap-y-3 border-b border-black/25 py-5 sm:grid-cols-[14rem_1fr]">
      <div>
        <h3 className="font-black">{title}</h3>
        {reading && <p className={note}>最近成功查询 {beijing(reading.time).slice(5)}</p>}
        {reading?.stale && <strong className="text-sm text-red-800">已过期，本次查询失败</strong>}
      </div>
      {!usage ? <p role="status" className="font-bold text-red-800">暂不可用</p> : (
        <div className="text-sm font-bold tabular-nums">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span>已用 <strong className="text-xl font-black">{number(usage.used)}</strong> {unit}</span>
            {usage.limit !== null &&
              <span>{usage.excess ? "超出 " + number(usage.excess) + " " + unit + " · " : ""}剩余 {number(usage.remaining)} {unit}</span>}
          </div>
          {usage.limit !== null && (
            <>
              <div className="my-2 h-4 border-2 border-black bg-inset">
                <div className={"h-full " + (usage.excess ? "bg-coral" : "bg-[#1748ca]")}
                  style={{ width: Math.min(usage.percent, 100) + "%" }} />
              </div>
              <div className="flex justify-between text-xs">
                <span>使用率 {usage.percent.toLocaleString("zh-CN", { maximumFractionDigits: 3 })}%</span>
                <span>日上限 {number(usage.limit)} {unit}</span>
              </div>
            </>
          )}
          {usage.site !== undefined && <p className={note + " mt-2"}>其中本站 ke-wan-ji 占 {number(usage.site)} 次，已计入账号总量。</p>}
        </div>
      )}
    </section>
  );
}

function Quota({ data }: { data: QuotaState }) {
  return (
    <>
      <h2 className="mt-5 text-lg font-black">账号当日额度</h2>
      <p className={note}>
        北京时间 {beijing(data.start)} 起算，<span className="inline-block">下次重置 {beijing(data.reset_at)}。</span>
      </p>
      <QuotaRow title="Workers 请求" unit="次" reading={data.workers} />
      <QuotaRow title="D1 读取" unit="行" reading={data.reads} />
      <QuotaRow title="D1 写入" unit="行" reading={data.writes} />
      <p className={note + " mt-4"}>
        用量估算，Cloudflare 数据可能延迟或采样。查询时间仅表示取数时间。页面可见时每 60 秒刷新，后台查询也消耗请求额度。
      </p>
    </>
  );
}

function ReportPanel({ auth, selection, children }: {
  auth: Auth; selection: TrafficRange | "quota"; children: React.ReactNode;
}) {
  const user = auth.user!.id;
  const retry = auth.retry;
  const [traffic, setTraffic] = useState<TrafficReport | null>(null);
  const [quota, setQuota] = useState<QuotaState | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [denied, setDenied] = useState(false);
  const watcher = useRef<ReturnType<typeof watchReport> | null>(null);

  useEffect(() => {
    const isQuota = selection === "quota";
    const view = watchReport(document, isQuota, async (signal, manual) => {
      const dayStart = Math.floor(Date.now() / 86_400_000) * 86_400_000;
      if (isQuota) {
        setQuota(old => old?.start === dayStart ? old : null);
      }
      setLoading(true);
      let data: TrafficReport | QuotaReport | null = null;
      try {
        data = await fetchAnalytics(user, selection, signal, manual);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof AccountChanged) {
          view.stop();
          setQuota(null);
          setTraffic(null);
          setDenied(true);
          void retry();
          return;
        }
      }
      if (signal.aborted) return;
      if (isQuota) {
        if (Date.now() >= dayStart + 86_400_000) return;
        const result = data && "workers" in data && data.start === dayStart ? data : null;
        setQuota(old => quotaReadings(result, old, dayStart));
      } else {
        const result = data && "daily" in data && data.range === selection ? data : null;
        setFailed(!result?.daily);
        setTraffic(old => result?.daily ? result : old ?? result);
      }
      setLoading(false);
    });
    watcher.current = view;
    return () => view.stop();
  }, [selection, user, retry]);

  if (denied) return <p role="alert">登录状态已变化，请重新确认管理员身份。</p>;
  return (
    <div className="border-4 border-black bg-white p-4 shadow-card sm:p-6" aria-busy={loading}>
      <div className="flex flex-wrap items-center gap-3 border-b-2 border-black pb-4">
        {children}
        <button type="button" className="key key-small" onClick={() => watcher.current?.refresh()} disabled={loading}>
          <RefreshCw aria-hidden="true" size={15} className={loading ? "motion-safe:animate-spin" : ""} />刷新
        </button>
      </div>
      {loading && !traffic && !quota && <p role="status" className="py-12 text-center font-bold">正在查询…</p>}
      {failed && <p role="alert" className="mt-4 font-bold text-red-800">
        访问趋势暂不可用，请稍后刷新。{traffic?.daily && "下方数据已过期。"}
      </p>}
      {traffic && <Traffic data={traffic} stale={failed} />}
      {quota && <Quota data={quota} />}
    </div>
  );
}

export function AnalyticsModule({ auth }: { auth: Auth }) {
  const [quota, setQuota] = useState(false);
  const [range, setRange] = useState<TrafficRange>("30d");
  const selection = quota ? "quota" : range;
  return (
    <ReportPanel key={selection} auth={auth} selection={selection}>
      <div role="group" aria-label="访问分析报表" className="mr-auto flex gap-2">
        <button className="key key-small" aria-pressed={!quota} onClick={() => setQuota(false)}>
          <ChartLine size={16} aria-hidden="true" />访问统计
        </button>
        <button className="key key-small" aria-pressed={quota} onClick={() => setQuota(true)}>
          <Gauge size={16} aria-hidden="true" />当日额度
        </button>
      </div>
      {!quota && (
        <div className="flex flex-wrap gap-2 max-sm:order-last" role="group" aria-label="访问统计日期范围">
          {(Object.keys(ranges) as TrafficRange[]).map(item => (
            <button className="key key-small px-2 text-xs" key={item} aria-pressed={range === item}
              onClick={() => setRange(item)}>{ranges[item]}</button>
          ))}
        </div>
      )}
    </ReportPanel>
  );
}
