import { catalogFetch } from "../platform/catalog.ts";
import type { Idea } from "./ideas";

export const groups = [
  ["game_type", "游戏类型"],
  ["model", "模型"],
  ["tool", "工具"],
  ["platform", "平台"],
] as const;
export type Group = (typeof groups)[number][0];
export type Filters = Partial<Record<Group, string[]>> & {
  q?: string;
  playable?: number;
  repo?: number;
  sort?: "oldest";
};
export type Page = {
  total: number;
  ideas: Idea[];
  next_cursor: string | null;
  facets?: { kind: Group; key: string; label: string; count: number }[];
};

export function parseFilters(source: Record<string, unknown>): Filters {
  const filters: Filters = {};
  for (const [name] of groups) {
    const value = source[name];
    const selected = (Array.isArray(value) ? value : [value])
      .filter((x): x is string => typeof x === "string" && !!x)
      .map((x) => x.toLowerCase());
    if (selected.length) filters[name] = selected;
  }
  if (typeof source.q === "string" || typeof source.q === "number") filters.q = String(source.q).slice(0, 80);
  if (source.playable === 1) filters.playable = 1;
  if (source.repo === 1) filters.repo = 1;
  if (source.sort === "oldest") filters.sort = "oldest";
  return filters;
}

export async function fetchTotal(signal: AbortSignal): Promise<number> {
  const response = await catalogFetch("/stats", signal);
  if (!response.ok) throw new Error("目录总数暂时无法加载");
  return (await response.json()).total;
}

export function refreshNotice(previous: number | undefined, total: number) {
  if (previous === undefined || total < previous) return "";
  return total > previous ? `全库新增 ${total - previous} 款游戏` : "已是最新";
}

export async function fetchPage(filters: Filters, cursor: string | null, signal: AbortSignal): Promise<Page> {
  const params = new URLSearchParams({ limit: "20" });
  if (cursor) params.set("cursor", cursor);
  else {
    params.set("facets", "1");
    params.set("fresh", "1");
  }
  for (const [key, value] of Object.entries(filters)) {
    if (value != null) for (const item of [value].flat()) params.append(key, String(item));
  }
  const response = await catalogFetch("/ideas?" + params, signal);
  if (!response.ok)
    throw new Error(response.status === 400 ? "请检查搜索词和筛选条件" : "目录暂时无法加载，请稍后重试");
  return response.json();
}
