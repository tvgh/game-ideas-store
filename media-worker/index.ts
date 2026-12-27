import { MB, maxStorageBytes, maxVideoBytes, mediaLimits } from "../web/src/lib/media-limits.ts";

type Env = { MEDIA: R2Bucket; BUDGET: D1Database; MEDIA_SYNC_TOKEN: string };
const privateHeaders = { "Cache-Control": "private, no-store" };
const empty = (status: number) => new Response(null, { status, headers: privateHeaders });
const json = (data: unknown) => Response.json(data, { headers: privateHeaders });
const lifetime = "public, max-age=31536000, immutable";

// Precharge each Class A operation. Never refund ambiguous or concurrent PUTs.
// A failed deployment, missing ledger, or exhausted D1 allowance fails closed.
export const reserveSQL = `
  UPDATE budget SET bytes = bytes + ?1,
    operations = CASE WHEN day = date('now') THEN operations + 1 ELSE 1 END,
    day = date('now')
  WHERE id = 1 AND bytes + ?1 <= ${maxStorageBytes}
    AND (day < date('now') OR (day = date('now') AND operations < ${mediaLimits.dailyClassA}))
  RETURNING bytes, operations, day`;

async function sync(request: Request, env: Env, url: URL) {
  const encoder = new TextEncoder();
  const received = encoder.encode(request.headers.get("Authorization") ?? "");
  const expected = encoder.encode("Bearer " + env.MEDIA_SYNC_TOKEN);
  if (!env.MEDIA_SYNC_TOKEN || received.length !== expected.length ||
      !crypto.subtle.timingSafeEqual(received, expected)) return empty(401);
  const list = request.method === "GET" && url.pathname === "/sync";
  const size = list ? 0 : Number(request.headers.get("Content-Length"));
  const maximum = url.pathname.endsWith(".mp4") ? maxVideoBytes : mediaLimits.maxUploadImageMB * MB;
  if (!list && (!request.body || !Number.isSafeInteger(size) || size < 1 || size > maximum)) return empty(413);
  const previewOnly = request.headers.get("X-Preview-Only") === "1";
  if (previewOnly && !(url.pathname.startsWith("/v1/v-") && url.pathname.endsWith(".webp"))) return empty(400);
  const budget = await env.BUDGET.prepare(reserveSQL).bind(size).first();
  if (!budget) return empty(429);
  if (list) {
    const result = await env.MEDIA.list({ limit: 1000, cursor: url.searchParams.get("cursor") ?? undefined,
      include: ["customMetadata"] });
    return json({ budget, limits: mediaLimits, objects: result.objects.map(o => [o.key, o.size]),
      previewOnly: result.objects.filter(o => o.customMetadata?.previewOnly === "1").map(o => o.key),
      cursor: result.truncated ? result.cursor : null });
  }
  const written = await env.MEDIA.put(url.pathname.slice(1), request.body, {
    onlyIf: { etagDoesNotMatch: "*" },
    customMetadata: previewOnly ? { previewOnly: "1" } : undefined,
    httpMetadata: { contentType: url.pathname.endsWith(".mp4") ? "video/mp4" : "image/webp", cacheControl: lifetime },
  });
  if (!written) return empty(412);
  return json({ size: written.size, budget });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const key = url.pathname.slice(1);
    const file = /^v1\/(?:v-(?:\d{1,30}|tweet)-[\w-]{1,100}\.(?:mp4|webp)|[it]-[\w-]{1,100}\.webp)$/.test(key);
    try {
      if ((file && request.method === "PUT") || (url.pathname === "/sync" && request.method === "GET")) {
        return await sync(request, env, url);
      }
      if (!file || url.search) return empty(404);
      if (request.method !== "GET" && request.method !== "HEAD") return empty(405);
      // At most one R2 read per incoming request, including seeks and missing objects.
      const range = request.headers.get("Range");
      if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return empty(416);
      const object = request.method === "HEAD"
        ? await env.MEDIA.head(key)
        : await env.MEDIA.get(key, range ? { range: request.headers } : {});
      if (!object) {
        const missing = empty(404);
        // A missing public video poster tells the dialog to use the original URL.
        if (key.startsWith("v1/v-") && key.endsWith(".webp")) {
          missing.headers.set("Access-Control-Allow-Origin", "*");
        }
        return missing;
      }
      const headers = new Headers({
        "Content-Type": key.endsWith(".mp4") ? "video/mp4" : "image/webp",
        "Content-Length": String(object.size),
        "Cache-Control": lifetime, "ETag": object.httpEtag,
        "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff",
      });
      const part = object.range;
      if (key.startsWith("v1/v-") && key.endsWith(".webp")) {
        headers.set("Access-Control-Allow-Origin", "*");
        headers.set("Access-Control-Expose-Headers", "X-Preview-Only");
        if (object.customMetadata?.previewOnly === "1") headers.set("X-Preview-Only", "1");
      }
      if (range && part && "offset" in part && part.offset != null && part.length != null) {
        headers.set("Content-Range", `bytes ${part.offset}-${part.offset + part.length - 1}/${object.size}`);
        headers.set("Content-Length", String(part.length));
      }
      const body = "body" in object ? object.body as ReadableStream : null;
      return new Response(body, { status: headers.has("Content-Range") ? 206 : 200, headers });
    } catch {
      return empty(503);
    }
  },
};
