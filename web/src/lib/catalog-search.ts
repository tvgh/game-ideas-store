import { defaultParseSearch, defaultStringifySearch } from "@tanstack/router-core";

export const groups = [
  ["game_type", "游戏类型"],
  ["model", "模型"],
  ["tool", "工具"],
  ["platform", "平台"],
] as const;
export type Group = (typeof groups)[number][0];
export const resources = [
  ["playable", "可试玩"],
  ["repo", "有源码"],
  ["prompt", "有提示词"],
] as const;
type Resource = (typeof resources)[number][0];
export type Sort = "oldest" | "favorites" | "favorites_7d" | "favorites_30d" | "searches";
export type Filters = Partial<Record<Group, string[]>> & Partial<Record<Resource, number>> & {
  q?: string;
  sort?: Sort;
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
  for (const [name] of resources) {
    if (source[name] === 1) filters[name] = 1;
  }
  if (
    source.sort === "oldest" ||
    source.sort === "favorites" ||
    source.sort === "favorites_7d" ||
    source.sort === "favorites_30d" ||
    source.sort === "searches"
  ) {
    filters.sort = source.sort;
  }
  return filters;
}

export const TREND_WINDOWS = [7, 30, 90] as const;
export type TrendDays = (typeof TREND_WINDOWS)[number];
export function parseTrendDaysParam(value: unknown): TrendDays | undefined {
  const num = typeof value === "string" ? Number(value) : value;
  if (num === 7 || num === 30 || num === 90) return num;
  return undefined;
}

export type GallerySearch = Filters & {
  game?: string;
  view?: "trends" | "me" | "console";
  days?: TrendDays;
};

// The router normally parses decimal strings as JSON numbers. Post IDs can be 30 digits.
export function parseSearch(search: string) {
  const params = defaultParseSearch(search);
  if ("game" in params) {
    const ids = new URLSearchParams(search).getAll("game");
    if (ids.length === 1 && /^\d{1,30}$/.test(ids[0])) params.game = ids[0];
    else delete params.game;
  }
  return params;
}

export function validateSearch(source: Record<string, unknown>): GallerySearch {
  const filters = parseFilters(source);
  const next: GallerySearch = { ...filters };
  if (typeof source.game === "string") next.game = source.game;
  if (source.view === "me" || source.view === "console") next.view = source.view;
  if (source.view === "trends") {
    next.view = "trends";
    const days = parseTrendDaysParam(source.days);
    if (days) next.days = days;
  }
  return next;
}

export function stringifySearch({ game, ...rest }: GallerySearch) {
  const search = defaultStringifySearch(rest);
  return game ? search + (search ? "&" : "?") + "game=" + encodeURIComponent(game) : search;
}
