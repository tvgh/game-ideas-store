import { stringifySearch } from "./catalog-search.ts";
export { parseSearch, stringifySearch, validateSearch, type GallerySearch } from "./catalog-search.ts";
import { catalogFetch } from "../platform/catalog.ts";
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
