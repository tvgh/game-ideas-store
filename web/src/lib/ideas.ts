export type Idea = {
  postid: string;
  title: string;
  who: string;
  llm: string;
  models: string[];
  tools: string[];
  platform: string;
  source_lang: string;
  evidence: string;
  highlight: string;
  hype_note: string | null;
  post_url: string;
  play_url: string | null;
  media_url: string | null;
  repo_url: string | null;
  posted_at: string;
  _window?: string | null;
  _generated_at?: string | null;
};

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
  const path = url.split("?")[0].toLowerCase();
  return path.endsWith(".mp4") || path.endsWith(".webm") || path.endsWith(".mov");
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
