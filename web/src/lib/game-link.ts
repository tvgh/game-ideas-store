import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router";
import { catalogFetch } from "../platform/catalog.ts";
import { parseFilters, type Filters } from "./filters.ts";
import type { Idea } from "./ideas";

type GallerySearch = Filters & { game?: string };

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
  const game = source.game;
  return typeof game === "string" ? { ...filters, game } : filters;
}

export function stringifySearch({ game, ...filters }: GallerySearch) {
  const search = defaultStringifySearch(filters);
  return game ? search + (search ? "&" : "?") + "game=" + encodeURIComponent(game) : search;
}

export function gameLink(postid: string) {
  return "/" + stringifySearch({ game: postid });
}

export async function fetchIdea(postid: string, signal: AbortSignal): Promise<Idea | null> {
  const response = await catalogFetch("/ideas/" + postid, signal);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("游戏详情暂时无法加载");
  return response.json();
}
