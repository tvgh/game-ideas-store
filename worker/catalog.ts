import { canonModel } from "../web/src/lib/ideas.ts";

export class Invalid extends Error {}

type Item = Record<string, unknown>;
function record(value: unknown): value is Item {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function string(value: unknown, field: string, max = 4096) {
  if (value == null) return "";
  if (typeof value !== "string" || value.length > max || value.includes("\0")) {
    throw new Invalid("Invalid " + field);
  }
  return value.trim();
}

function labels(value: unknown) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 32) throw new Invalid("Invalid tag list");
  return [...new Set(value.map((label) => string(label, "label", 80)).filter(Boolean))];
}

function link(value: unknown) {
  const url = string(value, "URL");
  if (!url) return null;
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) throw new Invalid("Invalid URL");
  return url;
}

// Give FTS5 one token per CJK character, so short phrases also match inside a title.
export function tokenize(text: string) {
  return text.normalize("NFKC").replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " $& ");
}

export type NormalizedIdea = {
  payload: Record<string, unknown> & {
    postid: string;
    title: string;
    game_type: string;
    posted_at: string;
    who: string;
    llm: string;
    highlight: string;
    prompt: string;
    hype_note?: string | null;
    models: string[];
    tools: string[];
    platform: string;
    source_lang?: string;
    evidence?: string;
    media_url: string | null;
    post_url: string | null;
    repo_url: string | null;
    play_url: string | null;
    _window: string | null;
    _generated_at: string | null;
  };
  tags: { kind: string; value: string; label: string }[];
  stamp: number;
  search: string;
};

function buildIdeaProjection(payload: NormalizedIdea["payload"], stamp: number): NormalizedIdea {
  const groups = {
    game_type: payload.game_type ? [payload.game_type] : [],
    model: payload.models.map(canonModel),
    tool: payload.tools,
    platform: [payload.platform],
    lang: payload.source_lang ? [payload.source_lang] : [],
    has: [
      payload.play_url ? "play" : "",
      payload.repo_url ? "repo" : "",
      payload.prompt.trim() ? "prompt" : "",
    ].filter(Boolean),
  };
  const tags = Object.entries(groups).flatMap(([kind, items]) =>
    Array.from(new Map(items.map((label) => [label.toLowerCase(), label])), ([value, label]) => ({
      kind,
      value,
      label,
    })),
  );
  const search = tokenize(
    [
      payload.title,
      payload.who,
      payload.highlight,
      payload.llm,
      payload.hype_note,
      ...payload.models,
      ...payload.tools,
    ].join(" "),
  );
  return { payload, tags, stamp, search };
}

// Keep older submissions readable without adding their fields to new records.
function legacyFields(raw: Item, read: typeof string) {
  return {
    ...(raw.source_lang !== undefined && { source_lang: read(raw.source_lang, "source_lang", 80) || "unspecified" }),
    ...(raw.evidence !== undefined && { evidence: read(raw.evidence, "evidence", 80) }),
    ...(raw.hype_note !== undefined && { hype_note: read(raw.hype_note, "hype_note") || null }),
  };
}

function assertIdeaId(raw: unknown): asserts raw is Item & { postid: string } {
  if (!record(raw) || typeof raw.postid !== "string" || !/^\d{1,30}$/.test(raw.postid)) {
    throw new Invalid("Expected a decimal postid");
  }
}

export function normalizeIdea(
  raw: unknown,
  defaults: { window?: string | null; generated?: string | null } = {},
): NormalizedIdea {
  assertIdeaId(raw);
  const title = string(raw.title, "title", 512);
  const posted_at = string(raw.posted_at, "posted_at", 64);
  const stamp = Date.parse(posted_at);
  if (!title || !Number.isFinite(stamp) || stamp < 0 || stamp > 9000000000000)
    throw new Invalid("Missing title or invalid posted_at");
  // Prompts can contain formatted text. Preserve whitespace within the request size limit.
  const prompt = raw.prompt ?? "";
  if (typeof prompt !== "string" || prompt.includes("\0")) throw new Invalid("Invalid prompt");
  const payload: NormalizedIdea["payload"] = {
    ...raw,
    ...legacyFields(raw, string),
    postid: raw.postid,
    title,
    game_type: string(raw.game_type, "game_type", 80),
    posted_at,
    who: string(raw.who, "who", 200),
    llm: string(raw.llm, "llm"),
    highlight: string(raw.highlight, "highlight"),
    prompt,
    models: labels(raw.models),
    tools: labels(raw.tools),
    platform: string(raw.platform, "platform", 80) || "unspecified",
    media_url: link(raw.media_url),
    post_url: link(raw.post_url),
    repo_url: link(raw.repo_url),
    play_url: link(raw.play_url),
    _window: defaults.window ?? (string(raw._window, "_window", 200) || null),
    _generated_at: string(raw._generated_at, "_generated_at", 64) || (defaults.generated ?? null),
  };
  return buildIdeaProjection(payload, stamp);
}

export function projectStoredPayload(payloadText: string, fallbackStamp: number): NormalizedIdea {
  const parsed = JSON.parse(payloadText, (key, value, context?: { source?: string }) => {
    if (key === "postid" && typeof value === "number") {
      return context?.source ?? (Number.isSafeInteger(value) ? String(value) : null);
    }
    return value;
  }) as Record<string, unknown>;
  const safeStr = (val: unknown) => (typeof val === "string" ? val.trim() : "");
  const safeArr = (val: unknown) =>
    Array.isArray(val)
      ? [...new Set(val.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean))]
      : [];
  const posted_at = safeStr(parsed.posted_at);
  const parsedStamp = Date.parse(posted_at);
  const stamp = Number.isFinite(parsedStamp) ? parsedStamp : fallbackStamp;
  return buildIdeaProjection(
    {
      ...parsed,
      ...legacyFields(parsed, safeStr),
      postid: safeStr(parsed.postid),
      title: safeStr(parsed.title),
      game_type: safeStr(parsed.game_type),
      posted_at,
      who: safeStr(parsed.who),
      llm: safeStr(parsed.llm),
      highlight: safeStr(parsed.highlight),
      prompt: typeof parsed.prompt === "string" ? parsed.prompt : "",
      models: safeArr(parsed.models),
      tools: safeArr(parsed.tools),
      platform: safeStr(parsed.platform) || "unspecified",
      media_url: safeStr(parsed.media_url) || null,
      post_url: safeStr(parsed.post_url) || null,
      repo_url: safeStr(parsed.repo_url) || null,
      play_url: safeStr(parsed.play_url) || null,
      _window: safeStr(parsed._window) || null,
      _generated_at: safeStr(parsed._generated_at) || null,
    },
    stamp,
  );
}

export function parseImport(text: string) {
  let input: unknown;
  try {
    // JSON.parse rounds 19-digit integer IDs. Read the original JSON token instead.
    input = JSON.parse(text, (key, value, context?: { source?: string }) => {
      if (key === "postid" && typeof value === "number") {
        return context?.source ?? (Number.isSafeInteger(value) ? String(value) : null);
      }
      return value;
    });
  } catch {
    throw new Invalid("Invalid JSON");
  }
  if (!record(input) || !Array.isArray(input.ideas) || input.ideas.length > 1000) {
    throw new Invalid("Expected an ideas array with at most 1000 items");
  }
  const generated = string(input.generated_at ?? input.last_generated_at, "generated_at", 64) || null;
  if (generated && !Number.isFinite(Date.parse(generated))) throw new Invalid("Invalid generated_at");
  const window = string(input.window, "window", 200) || null;
  const ideas = input.ideas.map((raw: unknown) => {
    assertIdeaId(raw);
    return raw;
  });
  return { ideas, generated, window };
}

export function parseBatch(text: string) {
  const { ideas, generated, window } = parseImport(text);
  const rows = ideas.map(raw => normalizeIdea(raw, { window, generated }));
  return { rows, generated };
}

// All statements in a D1 batch are transactional. Duplicate IDs never fire the insert trigger.
// Encoding time in rowid lets FTS5 and tag indexes stream results in date order.
// Reserve a million positions per millisecond. SQL alone handles the 64-bit values.
// Each batch starts above previously committed rows with the same timestamp.
export const insertSQL = `
  WITH incoming AS MATERIALIZED (
    SELECT key, value, (value->>'stamp')*1000000 AS base FROM json_each(?)
  )
  INSERT INTO ideas(id, postid, stamp, payload, tags, search_text)
  SELECT coalesce((SELECT max(id)+1 FROM ideas WHERE id BETWEEN base AND base+999999),base)+key,
    value->>'$.payload.postid', value->>'stamp', value->'payload', value->'tags', value->>'search'
  FROM incoming WHERE true
  ON CONFLICT(postid) DO NOTHING RETURNING postid`;

export const statsSQL = "SELECT total, last_generated_at, last_updated FROM catalog WHERE id=1";

function numberParam(value: string | null, fallback: number, min: number, max: number) {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value) || +value < min || +value > max) throw new Invalid("Invalid pagination");
  return +value;
}

export function listQuery(params: URLSearchParams, now = Date.now()) {
  const limit = numberParam(params.get("limit"), 50, 1, 100);
  const offset = numberParam(params.get("offset"), 0, 0, 100000);
  const after = params.get("cursor");
  const sort = params.get("sort");
  const asc = sort === "oldest";
  const dir = asc ? "ASC" : "DESC";
  const args: (string | number)[] = [];
  const where: string[] = [];
  const bind = (value: string | number) => "?" + args.push(value);
  let branches: string[] = [];
  const q = string(params.get("q"), "q", 80);
  let from = "ideas i";
  let timeline = "i.id";
  if (q) {
    const words = q.normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length) throw new Invalid("Search requires letters or numbers");
    from = "search CROSS JOIN ideas i ON i.id=search.rowid";
    timeline = "search.rowid";
    const phrase = words.map((word) => '"' + tokenize(word).trim() + '"*').join(" AND ");
    where.push("search MATCH " + bind(phrase));
  }

  const groups = ["game_type", "model", "tool", "platform", "lang"].map((kind) => ({
    kind,
    values: params
      .getAll(kind)
      .filter(Boolean)
      .map((s) => (kind === "model" ? canonModel(s) : s).toLowerCase()),
  }));
  if (params.get("playable") === "1") groups.push({ kind: "has", values: ["play"] });
  if (params.get("repo") === "1") groups.push({ kind: "has", values: ["repo"] });
  if (params.get("prompt") === "1") groups.push({ kind: "has", values: ["prompt"] });
  if (groups.flatMap((g) => g.values).length > 32) throw new Invalid("Too many filters");
  // Merge ordered streams for multi-select instead of scanning the whole timeline.
  // Numbered placeholders let each UNION branch reuse the other predicates.
  for (const { kind, values } of groups.sort((a, b) => a.values.length - b.values.length)) {
    if (!values.length) continue;
    const kindParam = bind(kind);
    if (!q && timeline === "i.id") {
      from = "tags t CROSS JOIN ideas i ON i.id=t.idea_id";
      timeline = "t.idea_id";
      branches = values.map((value) => `t.kind=${kindParam} AND t.value=${bind(value)}`);
    } else {
      where.push(`EXISTS (SELECT 1 FROM tags f WHERE f.kind=${kindParam}
        AND f.value IN (${values.map(bind).join(",")}) AND f.idea_id=i.id)`);
    }
  }
  // Capture the matching set before sort and pagination add parameters.
  const predicates = [...where];
  if (branches.length) predicates.push("(" + branches.join(" OR ") + ")");
  const countQuery = !after && predicates.length
    ? {
        sql: `SELECT COUNT(DISTINCT ${timeline}) AS total FROM ${from} WHERE ${predicates.join(" AND ")}`,
        args: [...args],
      }
    : undefined;
  const metricExpr =
    sort === "favorites"
      ? "(SELECT count(*) FROM favorites f WHERE f.postid = i.postid)"
      : sort === "favorites_7d"
        ? `(SELECT count(*) FROM favorites f WHERE f.postid = i.postid AND f.created_at >= ${bind(now - 7 * 86_400_000)})`
        : sort === "favorites_30d"
          ? `(SELECT count(*) FROM favorites f WHERE f.postid = i.postid AND f.created_at >= ${bind(now - 30 * 86_400_000)})`
          : sort === "searches"
            ? "coalesce((SELECT count FROM search_clicks sc WHERE sc.postid = i.postid), 0)"
            : null;
  if (metricExpr) {
    let afterClause = "";
    if (after) {
      const match = /^(\d{1,10}):(\d{1,19})$/.exec(after);
      if (!match || offset) throw new Invalid("Invalid cursor");
      const countParam = bind(match[1]);
      const idParam = bind(match[2]);
      afterClause = `WHERE (metric_count < CAST(${countParam} AS INTEGER) OR (metric_count = CAST(${countParam} AS INTEGER) AND sort_id < CAST(${idParam} AS INTEGER)))`;
    }
    const parts = (branches.length ? branches : [""]).map((predicate) => {
      const clauses = [...where, predicate].filter(Boolean);
      return `SELECT i.payload, i.id AS sort_id, ${metricExpr} AS metric_count
        FROM ${from} ${clauses.length ? "WHERE " + clauses.join(" AND ") : ""}`;
    });
    const sql = `SELECT payload, CAST(metric_count AS TEXT) || ':' || CAST(sort_id AS TEXT) AS cursor FROM (
      ${parts.join(" UNION ")}
    ) ${afterClause} ORDER BY metric_count DESC, sort_id DESC LIMIT ${bind(limit + 1)} OFFSET ${bind(offset)}`;
    return { sql, args, limit, offset, countQuery };
  }
  if (after) {
    if (!/^\d{1,19}$/.test(after) || offset) throw new Invalid("Invalid cursor");
    where.push(`${timeline} ${asc ? ">" : "<"} CAST(${bind(after)} AS INTEGER)`);
  }
  const parts = (branches.length ? branches : [""]).map((predicate) => {
    const clauses = [...where, predicate].filter(Boolean);
    return `SELECT i.payload, CAST(i.id AS TEXT) AS cursor, ${timeline} AS sort_key
      FROM ${from} ${clauses.length ? "WHERE " + clauses.join(" AND ") : ""}`;
  });
  const sql = `SELECT payload,cursor FROM (
    ${parts.join(" UNION ")} ORDER BY sort_key ${dir} LIMIT ${bind(limit + 1)} OFFSET ${bind(offset)}
  )`;
  return { sql, args, limit, offset, countQuery };
}
