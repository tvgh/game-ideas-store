import { stringifySearch } from "./catalog-search.ts";
export { parseSearch, stringifySearch, validateSearch, type GallerySearch } from "./catalog-search.ts";
import { catalogFetch, shareUrl } from "../platform/catalog.ts";
import type { Idea } from "./ideas";

export function gameLink(postid: string) {
  return "/" + stringifySearch({ game: postid });
}

export async function fetchIdea(postid: string, signal: AbortSignal): Promise<Idea | null> {
  const response = await catalogFetch("/ideas/" + postid, signal);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("游戏详情暂时无法加载");
  return response.json();
}

export async function fetchRelatedIdeas(postid: string, signal: AbortSignal): Promise<Idea[]> {
  const response = await catalogFetch("/ideas/" + postid + "/related", signal);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error("相关游戏暂时无法加载");
  const data = (await response.json()) as { ideas?: Idea[] };
  return Array.isArray(data.ideas) ? data.ideas : [];
}

export function recordSearchClick(postid: string) {
  if (!/^\d{1,30}$/.test(postid)) return;
  void fetch(shareUrl("/ideas/" + postid + "/search-click"), {
    method: "POST",
    keepalive: true,
  }).catch(() => {});
}
