import { catalogFetch } from "../platform/catalog.ts";
import { hasOnlyPlayLink, isVideoUrl, type Idea } from "./ideas.ts";
import { mediaLinks } from "./media.ts";

export type HeaderCover = { id: string; sources: string[] };

export function randomBlur(random = Math.random): number {
  return random() < 0.5 ? 12 : 24;
}
export const MAX_BLUR = 40;

export function adjustBlur(blur: number, direction: -1 | 1) {
  return Math.min(MAX_BLUR, Math.max(0, blur + direction * 2));
}

// Mirror the card covers, preferring the full-size still for the wide header.
export function headerCovers(ideas: Pick<Idea, "media_url" | "play_url">[]): HeaderCover[] {
  const covers = new Map<string, HeaderCover>();
  for (const idea of ideas) {
    const url = idea.media_url;
    if (!url || hasOnlyPlayLink(idea)) continue;
    const mirror = mediaLinks(url);
    const sources = isVideoUrl(url) ? (mirror ? [mirror.preview] : []) : mirror ? [mirror.file, url] : [url];
    if (sources.length && !covers.has(sources[0])) covers.set(sources[0], { id: sources[0], sources });
  }
  return [...covers.values()];
}

// Unseen covers come first in random order, then seen ones from least to most recent.
export function coverOrder(covers: HeaderCover[], recent: string[], random = Math.random): HeaderCover[] {
  const seen = new Map(recent.map((id, index) => [id, index]));
  const order = covers.filter((cover) => !seen.has(cover.id));
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const repeats = covers.filter((cover) => seen.has(cover.id)).sort((a, b) => seen.get(a.id)! - seen.get(b.id)!);
  return [...order, ...repeats];
}

export const RECENT_COVERS = 60;

export function rememberRecent(recent: string[], id: string) {
  return [...recent.filter((item) => item !== id), id].slice(-RECENT_COVERS);
}

// Catalog cursors are millisecond timestamps scaled by a million.
export function randomCursor(oldest: number, newest: number, random = Math.random) {
  const stamp = Math.floor(oldest + random() * Math.max(0, newest - oldest));
  return String(stamp) + "000000";
}

async function readIdeas(query: string, signal: AbortSignal): Promise<Idea[]> {
  const response = await catalogFetch("/ideas?" + query, signal);
  if (!response.ok) throw new Error("目录暂时无法加载");
  return (await response.json()).ideas;
}

const TIMELINE_KEY = "header-cover-timeline";
const TIMELINE_TTL = 60 * 60_000;
let timeline: Promise<[number, number]> | undefined;

function storedTimeline(): [number, number] | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(TIMELINE_KEY) ?? "null");
    if (saved && Date.now() - saved.at < TIMELINE_TTL && Number.isFinite(saved.oldest) && Number.isFinite(saved.newest))
      return [saved.oldest, saved.newest];
  } catch {
    // Fall through to a fresh lookup.
  }
}

function catalogTimeline() {
  if (timeline) return timeline;
  const stored = storedTimeline();
  if (stored) return (timeline = Promise.resolve(stored));
  const signal = new AbortController().signal;
  const stamp = (query: string) => readIdeas(query, signal).then((ideas) => Date.parse(ideas[0]?.posted_at ?? ""));
  timeline = Promise.all([stamp("limit=1&sort=oldest"), stamp("limit=1")])
    .then(([oldest, newest]): [number, number] => {
      try {
        localStorage.setItem(TIMELINE_KEY, JSON.stringify({ oldest, newest, at: Date.now() }));
      } catch {
        // Storage may be unavailable.
      }
      return [oldest, newest];
    })
    .catch((error) => {
      timeline = undefined;
      throw error;
    });
  return timeline;
}

// Draw a slice from anywhere in the catalog timeline with an indexed cursor seek.
export async function sampleCovers(signal: AbortSignal): Promise<HeaderCover[]> {
  const [oldest, newest] = await catalogTimeline();
  signal.throwIfAborted();
  if (!Number.isFinite(oldest) || !Number.isFinite(newest)) return [];
  const cursor = randomCursor(oldest, newest);
  const covers = headerCovers(await readIdeas(`limit=20&sort=oldest&cursor=${cursor}`, signal));
  if (covers.length) return covers;
  return headerCovers(await readIdeas(`limit=20&cursor=${cursor}`, signal));
}

export async function latestCovers(signal: AbortSignal): Promise<HeaderCover[]> {
  return headerCovers(await readIdeas("limit=20", signal));
}
