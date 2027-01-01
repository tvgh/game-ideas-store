import { catalogFetch } from "../platform/catalog.ts";
import type { Idea } from "./ideas";

import type { Filters, Group } from "./catalog-search.ts";
export { groups, resources, parseFilters, type Filters, type Group } from "./catalog-search.ts";

export type Page = {
  total: number;
  filtered_total?: number;
  ideas: Idea[];
  next_cursor: string | null;
  facets?: { kind: Group; key: string; label: string; count: number }[];
};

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
