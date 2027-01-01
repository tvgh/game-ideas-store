import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import type { Auth } from "../auth/account";
import { AccountChanged } from "../auth/api";
import { fetchAdminImports, type ImportBatch } from "./api";

const pageSize = 20;
const beijing = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "medium",
});
const columns = [
  ["received", "提交"], ["added", "插入"], ["skipped", "跳过"], ["updated", "覆盖"],
] as const;
const labels: Record<string, string> = {
  prompt: "提示词", title: "标题", posted_at: "发布时间", who: "作者", game_type: "游戏类型",
  models: "模型", tools: "工具", platform: "平台", highlight: "亮点", llm: "模型说明",
  media_url: "媒体链接", post_url: "原帖链接", play_url: "试玩链接", repo_url: "仓库链接",
  source_lang: "原文语言", hype_note: "备注", evidence: "依据", other: "其他字段",
};

type OpenGame = (postid: string) => void;

function BatchRow({ batch, onOpen }: { batch: ImportBatch; onOpen: OpenGame }) {
  const [open, setOpen] = useState(false);
  const { details } = batch;
  const groups = [
    { label: "插入", ids: details.added_postids },
    { label: "跳过", ids: details.skipped_postids },
    { label: "覆盖", ids: details.updated_postids, fields: details.updated_fields },
  ];
  const [date, time] = beijing.format(new Date(batch.timestamp)).split(" ");
  return (
    <>
      <tr className="border-b border-black/20 hover:bg-inset">
        <th scope="row" className="text-left">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
            className="flex min-h-12 items-center gap-1 px-1 py-2 text-left sm:gap-3 sm:px-4">
            {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            <time dateTime={batch.timestamp}>
              {date} <span className="block text-muted sm:inline">{time}</span>
            </time>
          </button>
        </th>
        {columns.map(([key]) => (
          <td key={key} className={batch[key] ? "font-extrabold" : "text-muted"}>{batch[key].toLocaleString("zh-CN")}</td>
        ))}
      </tr>
      {open && (
        <tr className="border-b-2 bg-inset">
          <td colSpan={5} className="p-3 text-left sm:px-6">
            {!batch.received && <p>本批未提交游戏。</p>}
            {groups.map(({ label, ids, fields }) => ids?.length > 0 && (
              <div key={label} className="flex items-baseline gap-3 py-1">
                <strong className="shrink-0">{label}</strong>
                <ul className="flex max-h-60 min-w-0 flex-wrap gap-x-4 gap-y-1 overflow-auto p-1">
                  {ids.map((id, index) => (
                    <li key={index} className="min-w-0">
                      <button type="button" className="break-all font-bold underline underline-offset-2 hover:bg-accent"
                        onClick={() => onOpen(id)}>{id}</button>
                      {fields?.[index] && <span className="ml-2 text-muted">
                        {fields[index].map(key => labels[key] ?? key).join("、")}
                      </span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </td>
        </tr>
      )}
    </>
  );
}

export function ImportsModule({ auth, onOpen }: { auth: Auth; onOpen: OpenGame }) {
  const user = auth.user!.id;
  const client = useQueryClient();
  function openCurrentGame(postid: string) {
    // A batch can change a game while its previous detail is still marked fresh.
    client.removeQueries({ queryKey: ["idea", postid], exact: true });
    onOpen(postid);
  }
  const [page, setPage] = useState(0);
  const { data, isFetching, refetch, error } = useQuery({
    queryKey: ["admin", "imports", user, page],
    queryFn: ({ signal }) => fetchAdminImports(user, page * pageSize, pageSize, signal),
  });
  useEffect(() => {
    if (error instanceof AccountChanged) void auth.retry();
  }, [error, auth]);
  const pages = Math.ceil((data?.summary.batches ?? 0) / pageSize);

  return (
    <div className="border-4 border-black bg-white shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div>
          <h2 className="text-xl font-black sm:text-2xl">游戏入库统计</h2>
          <p className="mt-1 text-xs font-semibold text-muted">北京时间，最新在前。点击时间查看明细。</p>
        </div>
        <button type="button" className="key key-dark" disabled={isFetching}
          onClick={() => page ? setPage(0) : void refetch()}>
          <RefreshCw size={16} className={isFetching ? "motion-safe:animate-spin" : ""} />刷新最新批次
        </button>
      </div>
      {error ? <p className="border-t-2 p-6 text-center font-bold" role="alert">{error.message}</p>
        : !data ? <p className="border-t-2 p-6 text-center" role="status">正在读取入库记录…</p>
        : !data.summary.batches ? <p className="border-t-2 p-8 text-center font-bold">暂无入库记录。下一批成功提交后会显示在这里。</p>
        : (
          <>
            <table className="w-full table-fixed border-collapse text-center text-xs tabular-nums sm:text-sm" aria-label="游戏入库批次">
              <thead className="bg-black text-white">
                <tr>
                  <th className="w-[38%] py-3 pl-2 text-left sm:w-[32%] sm:pl-6">入库时间</th>
                  {columns.map(([key, label]) => <th key={key} scope="col">{label}</th>)}
                </tr>
              </thead>
              <tbody>
                <tr className="border-b-2 bg-accent font-black sm:text-base">
                  <th scope="row" className="py-3 pl-2 text-left sm:pl-6">累计 {data.summary.batches.toLocaleString("zh-CN")} 批</th>
                  {columns.map(([key]) => <td key={key} className="break-all">{data.summary[key].toLocaleString("zh-CN")}</td>)}
                </tr>
                {data.batches.map(batch => <BatchRow key={batch.id} batch={batch} onOpen={openCurrentGame} />)}
              </tbody>
            </table>
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs font-bold">
              <p className="text-muted">统计自功能启用起成功提交的批次。同一 ID 多次提交按次数计算。</p>
              {pages > 1 && (
                <div className="flex items-center gap-3">
                  <button className="key key-square" aria-label="上一页" disabled={!page} onClick={() => setPage(page - 1)}>
                    <ChevronLeft size={16} />
                  </button>
                  第 {page + 1} / {pages} 页
                  <button className="key key-square" aria-label="下一页" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
                    <ChevronRight size={16} />
                  </button>
                </div>
              )}
            </div>
          </>
        )}
    </div>
  );
}
