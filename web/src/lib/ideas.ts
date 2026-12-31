export type Idea = {
  postid: string;
  title: string;
  game_type?: string | null;
  who: string;
  llm: string;
  models: string[];
  tools: string[];
  platform: string;
  source_lang?: string;
  evidence?: string;
  highlight: string;
  hype_note?: string | null;
  post_url: string;
  play_url: string | null;
  media_url: string | null;
  repo_url: string | null;
  prompt?: string;
  posted_at: string;
  _window?: string | null;
  _generated_at?: string | null;
};

export function gameType(idea: Idea): string {
  // Older payloads passed this field through without validation.
  return typeof idea.game_type === "string" ? idea.game_type.trim() : "";
}

export function canonModel(raw: string): string {
  const s = raw.toLowerCase().replace(/[\s._-]+/g, "");
  if (s.includes("opus")) return "Claude Opus 5.6";
  if (s.includes("sonnet")) return "Claude Sonnet 5.6";
  if (s.includes("astra") || s.includes("gpt6")) return "GPT-6.3 Astra";
  if (s === "gpt") return "GPT";
  if (s.includes("gemini")) return "Gemini";
  return raw.trim();
}

export function isVideoUrl(url: string): boolean {
  const path = url.split(/[?#]/, 1)[0].toLowerCase();
  return path.endsWith(".mp4") || path.endsWith(".webm") || path.endsWith(".mov");
}

// Some imports repeat the game page in both fields. Never fetch a game as a thumbnail.
export function hasOnlyPlayLink(idea: Pick<Idea, "play_url" | "media_url">): boolean {
  const url = idea.media_url;
  return !!url && url === idea.play_url && !isVideoUrl(url) &&
    !/\.(?:png|jpe?g|webp|avif|gif|svg)(?:[?#]|$)/i.test(url);
}

export const PLATFORM_LABEL: Record<string, string> = {
  browser: "浏览器",
  unspecified: "未注明",
};

export const EVIDENCE_LABEL: Record<string, string> = {
  playable: "可玩",
};

export const LANG_LABEL: Record<string, string> = {
  en: "英文",
  ja: "日文",
  zh: "中文",
};

export function named(map: Record<string, string>, key: string | null | undefined): string {
  if (!key) return "未注明";
  return map[key] ?? key;
}
