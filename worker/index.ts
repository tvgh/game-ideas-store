import { auth, cleanupAuth, type AuthEnv } from "./auth.ts";
import { importIdeas } from "./imports.ts";
import { mediaChanges } from "./media-changes.ts";
import { Invalid, listQuery, statsSQL } from "./catalog.ts";
import { queryRelated } from "./related.ts";
import { queryTrends } from "./trends.ts";

type Env = AuthEnv & { SAVE_API_KEY: string; MEDIA_CHANGES_TOKEN?: string };
type Stats = { total: number; last_generated_at: string | null; last_updated: string | null };
const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });

async function changes(request: Request, params: URLSearchParams, env: Env) {
  if (request.method !== "GET") return json({ detail: "GET required" }, 405);
  const token = env.MEDIA_CHANGES_TOKEN;
  if (!token || token === env.SAVE_API_KEY) return json({ detail: "Media changes unavailable" }, 503);
  const encoder = new TextEncoder();
  const actual = encoder.encode(request.headers.get("Authorization") ?? "");
  const expected = encoder.encode("Bearer " + token);
  if (actual.length !== expected.length || !crypto.subtle.timingSafeEqual(actual, expected)) {
    return json({ detail: "Unauthorized" }, 401);
  }
  const after = params.get("after");
  if (params.size !== 1 || !after ||
      (after !== "latest" && (!/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))))) {
    return json({ detail: "Invalid after" }, 400);
  }
  try {
    const page = await mediaChanges(env.DB, after === "latest" ? after : Number(after));
    return page ? json(page) : json({ detail: "Rebuild media baseline" }, 409);
  } catch {
    // Never log database exceptions containing batch data or a media URL.
    return json({ detail: "Media changes unavailable" }, 503);
  }
}

async function save(request: Request, env: Env) {
  if (!env.SAVE_API_KEY) return json({ detail: "Writes unavailable" }, 503);
  const encoder = new TextEncoder();
  const actual = encoder.encode(request.headers.get("Authorization") ?? "");
  const expected = encoder.encode("Bearer " + env.SAVE_API_KEY);
  if (actual.length !== expected.length || !crypto.subtle.timingSafeEqual(actual, expected)) {
    return json({ detail: "Unauthorized" }, 401);
  }
  if (Number(request.headers.get("content-length")) > 524288) return json({ detail: "Batch too large" }, 413);
  const text = await request.text();
  if (encoder.encode(text).length > 524288) return json({ detail: "Batch too large" }, 413);
  const saved = await importIdeas(env.DB, text);
  return json({
    status: "ok",
    backend: "d1",
    ...saved,
    store_path: "d1:ideas",
  });
}

async function read(url: URL, db: D1Database) {
  if (url.pathname === "/ideas/trends") {
    return json(await queryTrends(db, url.searchParams));
  }
  const related = /^\/ideas\/(\d{1,30})\/related$/.exec(url.pathname);
  if (related) {
    const data = await queryRelated(db, related[1], url.searchParams);
    return data ? json(data) : json({ detail: "Not found" }, 404);
  }
  const detail = /^\/ideas\/(\d{1,30})$/.exec(url.pathname);
  if (detail) {
    const data = await db
      .prepare("SELECT payload FROM ideas WHERE postid=?")
      .bind(detail[1])
      .first<string>("payload");
    return data ? json(JSON.parse(data)) : json({ detail: "Not found" }, 404);
  }
  if (url.pathname !== "/ideas" && url.pathname !== "/stats") return json({ detail: "Not found" }, 404);
  const stats = await db.prepare(statsSQL).first<Stats>();
  if (!stats) throw new Error("Catalog unavailable");
  if (url.pathname === "/stats") return json({ ...stats, total_ideas: stats.total, store_path: "d1:ideas" });

  const { sql, args, limit, offset, countQuery } = listQuery(url.searchParams);
  const { results } = await db
    .prepare(sql)
    .bind(...args)
    .all<{ payload: string; cursor: string }>();
  const page = results.slice(0, limit);
  const end = page.at(-1);
  const filteredTotal = countQuery
    ? !offset && results.length <= limit
      ? page.length
      : await db.prepare(countQuery.sql).bind(...countQuery.args).first<number>("total")
    : undefined;
  const facets =
    url.searchParams.get("facets") === "1" && !url.searchParams.has("cursor")
      ? (
          await db
            .prepare(
              "SELECT kind,value AS key,label,count FROM facets WHERE kind!='has' ORDER BY count DESC,label",
            )
            .all()
        ).results
      : undefined;
  return json({
    total: stats.total,
    filtered_total: filteredTotal,
    offset,
    limit,
    ideas: page.map((row) => JSON.parse(row.payload)),
    facets,
    next_cursor: results.length > limit && end ? end.cursor : null,
  });
}

async function recordSearchClick(postid: string, db: D1Database) {
  await db
    .prepare(
      `INSERT INTO search_clicks (postid, count, updated_at)
       SELECT postid, 1, ? FROM ideas WHERE postid = ?
       ON CONFLICT(postid) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`,
    )
    .bind(Date.now(), postid)
    .run();
}

export default {
  async scheduled(_event: ScheduledController, env: Env) {
    await cleanupAuth(env.DB);
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/api/media/changes") return changes(request, url.searchParams, env);
      if (url.pathname.startsWith("/api/")) return auth(request, url, env);
      if (url.pathname === "/save") {
        return request.method === "POST" ? await save(request, env) : json({ detail: "POST required" }, 405);
      }
      const searchClick = /^\/ideas\/(\d{1,30})\/search-click$/.exec(url.pathname);
      if (searchClick) {
        if (request.method !== "POST") return json({ detail: "POST required" }, 405);
        await recordSearchClick(searchClick[1], env.DB);
        return new Response(null, {
          status: 204,
          headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
        });
      }
      if (request.method !== "GET") return json({ detail: "GET required" }, 405);
      const isTrends = url.pathname === "/ideas/trends";
      const isRelated = /^\/ideas\/\d{1,30}\/related$/.test(url.pathname);
      const cacheable =
        (url.pathname === "/ideas" && !url.searchParams.has("cursor")) || isTrends || isRelated;
      if (!cacheable || url.searchParams.has("fresh")) {
        return await read(url, env.DB);
      }
      // Cache public first pages for 1 min and trend/related lookups for 5 min. Manual refresh bypasses edge cache.
      url.searchParams.sort();
      const key = new Request(url);
      const cache = caches.default;
      const hit = await cache.match(key);
      if (hit) return hit;
      const response = await read(url, env.DB);
      if (response.ok) {
        response.headers.set(
          "Cache-Control",
          `public, max-age=0, s-maxage=${isTrends || isRelated ? 300 : 60}`,
        );
        ctx.waitUntil(cache.put(key, response.clone()).catch(() => {}));
      }
      return response;
    } catch (error) {
      if (error instanceof Invalid) return json({ detail: error.message }, 400);
      console.error(error);
      return json({ detail: "Catalog unavailable" }, 503);
    }
  },
};
