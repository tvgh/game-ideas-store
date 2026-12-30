import { canonModel, gameType, hasOnlyPlayLink, type Idea } from "../web/src/lib/ideas.ts";
import { Invalid, tokenize } from "./catalog.ts";

export type RelatedResponse = {
  ideas: Idea[];
};

const DEFAULT_LIMIT = 3;
const MAX_LIMIT = 6;

const CJK_STOP_PHRASES = [
  "浏览器游戏",
  "网页游戏",
  "小游戏",
  "纯代码",
  "无外部",
  "外部素材",
  "外部模型",
  "浏览器",
  "可试玩",
  "游戏",
  "网页",
  "作品",
  "制作",
  "打造",
  "开发",
  "使用",
  "利用",
  "通过",
  "基于",
  "完全",
  "全部",
  "生成",
  "代码",
  "素材",
  "模型",
  "风格",
  "可玩",
  "试玩",
  "在线",
  "体验",
  "支持",
  "玩家",
  "玩法",
  "模式",
  "版本",
  "演示",
  "开源",
  "免费",
  "小时",
  "分钟",
  "挑战",
  "一个",
  "一款",
  "自己",
  "作者",
  "帖子",
  "视频",
  "画面",
  "效果",
  "系统",
  "功能",
  "项目",
  "工具",
  "引擎",
  "平台",
];

const STOP_WORDS = new Set([
  ...CJK_STOP_PHRASES,
  "game",
  "games",
  "browser",
  "web",
  "play",
  "playable",
  "demo",
  "made",
  "make",
  "built",
  "build",
  "using",
  "used",
  "with",
  "without",
  "from",
  "that",
  "this",
  "into",
  "your",
  "pure",
  "code",
  "vibe",
  "coding",
  "claude",
  "opus",
  "sonnet",
  "haiku",
  "anthropic",
  "gpt",
  "chatgpt",
  "openai",
  "astra",
  "codex",
  "gemini",
  "google",
  "grok",
  "cursor",
  "antigravity",
  "llm",
  "ai",
  "html",
  "css",
  "javascript",
  "typescript",
  "2d",
  "3d",
]);

const WORKFLOW_TOOLS = new Set(["claude code", "codex", "cursor", "antigravity", "windsurf"]);

const segmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter("zh", { granularity: "word" })
    : null;

export function parseRelatedLimit(raw: string | null): number {
  if (raw === null || raw === "") return DEFAULT_LIMIT;
  if (!/^\d+$/.test(raw)) throw new Invalid("Invalid limit");
  const value = Number(raw);
  if (value < 1 || value > MAX_LIMIT) throw new Invalid("Invalid limit");
  return value;
}

function cleanText(raw: string): string {
  let text = raw.normalize("NFKC").replace(/https?:\/\/\S+/gi, " ").replace(/@[\w.-]+/g, " ");
  for (const phrase of CJK_STOP_PHRASES) {
    text = text.replaceAll(phrase, " ");
  }
  return text;
}

function extractFromSegment(raw: string, out: string[], seen: Set<string>, limit: number) {
  if (!raw || out.length >= limit) return;
  const cleaned = cleanText(raw);
  const push = (term: string) => {
    const key = term.toLowerCase();
    if (!key || STOP_WORDS.has(key) || seen.has(key) || /^\d+$/.test(key)) return;
    seen.add(key);
    out.push(key);
  };

  if (segmenter) {
    let singleRun = "";
    const flushRun = () => {
      if (singleRun.length >= 2) {
        for (let i = 0; i < singleRun.length - 1 && out.length < limit; i++) {
          push(singleRun.slice(i, i + 2));
        }
      }
      singleRun = "";
    };

    for (const part of segmenter.segment(cleaned)) {
      if (out.length >= limit) break;
      if (!part.isWordLike) {
        flushRun();
        continue;
      }
      const word = part.segment.trim();
      if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u.test(word)) {
        if (word.length === 1) {
          singleRun += word;
        } else {
          flushRun();
          if (word.length <= 4) push(word);
          else {
            for (let i = 0; i < word.length - 1 && out.length < limit; i += 2) {
              push(word.slice(i, Math.min(i + 2, word.length)));
            }
          }
        }
      } else {
        flushRun();
        const ascii = word.toLowerCase().match(/^[a-z][a-z0-9]{2,24}$/)?.[0];
        if (ascii) push(ascii);
      }
    }
    flushRun();
    return;
  }

  for (const match of cleaned.matchAll(/[A-Za-z][A-Za-z0-9]{2,24}/g)) {
    if (out.length >= limit) break;
    push(match[0]);
  }
  for (const match of cleaned.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    const run = match[0];
    for (let i = 0; i < run.length - 1 && out.length < limit; i++) {
      push(run.slice(i, i + 2));
    }
  }
}

export function extractKeywords(idea: Pick<Idea, "title" | "highlight">): {
  titleTerms: string[];
  allTerms: string[];
} {
  const seen = new Set<string>();
  const titleTerms: string[] = [];
  const head = idea.title.split(/[：:—–\-|]/, 1)[0] ?? idea.title;
  extractFromSegment(head, titleTerms, seen, 6);
  extractFromSegment(idea.title, titleTerms, seen, 8);

  const allTerms = [...titleTerms];
  extractFromSegment(idea.highlight || "", allTerms, seen, 12);
  return { titleTerms, allTerms };
}

export function buildFtsMatchQuery(terms: string[]): string | null {
  const clauses: string[] = [];
  for (const term of terms) {
    const safe = term.replace(/[^\p{L}\p{N}]/gu, "");
    if (!safe) continue;
    const phrase = tokenize(safe).trim().replace(/\s+/g, " ");
    if (phrase) clauses.push(`"${phrase}"`);
  }
  return clauses.length ? clauses.join(" OR ") : null;
}

export function normalizeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_\w+|ref|source|fbclid|gclid)$/i.test(key)) {
        url.searchParams.delete(key);
      }
    }
    url.searchParams.sort();
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const query = url.searchParams.toString();
    return `${url.hostname.toLowerCase()}${path}${query ? "?" + query : ""}`;
  } catch {
    return raw.trim().toLowerCase() || null;
  }
}

function normalizeTitleKey(title: string): string {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function isSameGame(a: Idea, b: Idea): boolean {
  if (a.postid === b.postid) return true;
  const playA = normalizeExternalUrl(a.play_url);
  const playB = normalizeExternalUrl(b.play_url);
  if (playA && playB && playA === playB) return true;

  const repoA = normalizeExternalUrl(a.repo_url);
  const repoB = normalizeExternalUrl(b.repo_url);
  if (repoA && repoB && repoA === repoB) return true;

  const titleA = normalizeTitleKey(a.title);
  const titleB = normalizeTitleKey(b.title);
  if (titleA.length >= 6 && titleA === titleB) return true;

  return false;
}

export type CandidateRow = {
  id: string;
  idea: Idea;
  ftsRank?: number;
};

export function rankRelatedIdeas(target: Idea, candidates: CandidateRow[], limit: number): Idea[] {
  const targetType = gameType(target).toLowerCase();
  const targetTools = new Set((target.tools ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean));
  const targetModels = new Set((target.models ?? []).map(canonModel));
  const targetPlatform = (target.platform ?? "").trim().toLowerCase();
  const targetWho = (target.who ?? "").trim().toLowerCase();
  const { titleTerms } = extractKeywords(target);

  const scored: { id: bigint; score: number; idea: Idea; who: string }[] = [];
  for (const { id, idea, ftsRank } of candidates) {
    if (isSameGame(target, idea)) continue;

    let score = 0;
    if (ftsRank !== undefined && Number.isFinite(ftsRank)) {
      const bm25 = Math.max(0, -ftsRank);
      score += Math.min(10, 2.5 + bm25 * 0.75);
    }

    if (titleTerms.length) {
      const hayTitle = idea.title.normalize("NFKC").toLowerCase();
      let titleHits = 0;
      for (const term of titleTerms) {
        if (hayTitle.includes(term)) titleHits++;
      }
      score += Math.min(4.5, titleHits * 1.5);
    }

    const candType = gameType(idea).toLowerCase();
    if (targetType && candType === targetType) {
      score += 6;
    }

    if (targetTools.size && Array.isArray(idea.tools)) {
      let toolBoost = 0;
      const seenTools = new Set<string>();
      for (const rawTool of idea.tools) {
        const key = rawTool.trim().toLowerCase();
        if (!key || seenTools.has(key) || !targetTools.has(key)) continue;
        seenTools.add(key);
        toolBoost += WORKFLOW_TOOLS.has(key) ? 1.2 : 3;
      }
      score += Math.min(7.5, toolBoost);
    }

    const candWho = (idea.who ?? "").trim().toLowerCase();
    if (targetWho && candWho === targetWho) {
      score += 2;
    }

    const candPlatform = (idea.platform ?? "").trim().toLowerCase();
    if (targetPlatform && targetPlatform !== "unspecified" && candPlatform === targetPlatform) {
      score += targetPlatform === "browser" || targetPlatform === "web" ? 0.5 : 2;
    }

    if (targetModels.size && Array.isArray(idea.models)) {
      const hasSharedModel = idea.models.some((m) => targetModels.has(canonModel(m)));
      if (hasSharedModel) score += 0.75;
    }

    if (idea.play_url) score += 1;
    if (idea.media_url && !hasOnlyPlayLink(idea)) score += 1;

    let sortId = 0n;
    try {
      sortId = BigInt(id);
    } catch {
      sortId = 0n;
    }
    scored.push({ id: sortId, score, idea, who: candWho });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.id > a.id ? 1 : b.id < a.id ? -1 : 0;
  });

  const picked: Idea[] = [];
  const usedAuthors = new Set<string>();

  for (const item of scored) {
    if (picked.length >= limit) break;
    if (item.who && usedAuthors.has(item.who)) continue;
    if (picked.some((existing) => isSameGame(existing, item.idea))) continue;
    picked.push(item.idea);
    if (item.who) usedAuthors.add(item.who);
  }

  if (picked.length < limit) {
    for (const item of scored) {
      if (picked.length >= limit) break;
      if (picked.some((existing) => isSameGame(existing, item.idea))) continue;
      picked.push(item.idea);
    }
  }

  return picked;
}

const targetSQL = "SELECT payload FROM ideas WHERE postid = ?";
const ftsRecallSQL = `
  SELECT CAST(i.id AS TEXT) AS id, i.payload, s.rank AS rank
  FROM search s
  JOIN ideas i ON i.id = s.rowid
  WHERE search MATCH ? AND i.postid != ?
  ORDER BY s.rank
  LIMIT 36
`;
const tagRecallSQL = `
  SELECT CAST(i.id AS TEXT) AS id, i.payload
  FROM tags t
  CROSS JOIN ideas i ON i.id = t.idea_id
  WHERE t.kind = ? AND t.value = ? AND i.postid != ?
  ORDER BY t.idea_id DESC
  LIMIT ?
`;
const recentRecallSQL = `
  SELECT CAST(i.id AS TEXT) AS id, i.payload
  FROM ideas i
  WHERE i.postid != ?
  ORDER BY i.id DESC
  LIMIT 18
`;

export async function queryRelated(
  db: D1Database,
  postid: string,
  params: URLSearchParams,
): Promise<RelatedResponse | null> {
  const limit = parseRelatedLimit(params.get("limit"));
  const rawTarget = await db.prepare(targetSQL).bind(postid).first<string>("payload");
  if (!rawTarget) return null;

  const target = JSON.parse(rawTarget) as Idea;
  const { allTerms } = extractKeywords(target);
  const ftsQuery = buildFtsMatchQuery(allTerms);
  const typeValue = gameType(target).toLowerCase();
  const toolValues = [
    ...new Set((target.tools ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)),
  ].slice(0, 3);

  const statements: D1PreparedStatement[] = [];
  let hasFts = false;
  if (ftsQuery) {
    hasFts = true;
    statements.push(db.prepare(ftsRecallSQL).bind(ftsQuery, postid));
  }
  if (typeValue) {
    statements.push(db.prepare(tagRecallSQL).bind("game_type", typeValue, postid, 24));
  }
  for (const tool of toolValues) {
    statements.push(db.prepare(tagRecallSQL).bind("tool", tool, postid, 18));
  }
  statements.push(db.prepare(recentRecallSQL).bind(postid));

  const batchResults = await db.batch<{ id: string; payload: string; rank?: number }>(statements);
  const byPostId = new Map<string, CandidateRow>();

  batchResults.forEach((group, groupIndex) => {
    const isFtsGroup = hasFts && groupIndex === 0;
    for (const row of group.results) {
      const idea = JSON.parse(row.payload) as Idea;
      const existing = byPostId.get(idea.postid);
      if (!existing) {
        byPostId.set(idea.postid, {
          id: row.id,
          idea,
          ftsRank: isFtsGroup && typeof row.rank === "number" ? row.rank : undefined,
        });
      } else if (isFtsGroup && typeof row.rank === "number" && existing.ftsRank === undefined) {
        existing.ftsRank = row.rank;
      }
    }
  });

  return {
    ideas: rankRelatedIdeas(target, [...byPostId.values()], limit),
  };
}
