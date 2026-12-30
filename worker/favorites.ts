const headers = { "Cache-Control": "no-store" };
const fail = (status: number, detail: string) => Response.json({ detail }, { status, headers });

export function addFavorite(db: D1Database, user: string, postid: string) {
  return db.prepare(
    `INSERT INTO favorites (user_id, postid, created_at)
     SELECT ?, postid, ? FROM ideas WHERE postid=?
     ON CONFLICT(user_id, postid) DO NOTHING`,
  ).bind(user, Date.now(), postid);
}

export async function personal(request: Request, url: URL, db: D1Database, user: string) {
  const expected = request.headers.get("X-Expected-User-Id");
  if ((request.method !== "GET" || expected !== null) && expected !== user) {
    return fail(409, "Account changed");
  }
  const done = () => new Response(null, { status: 204, headers });
  if (url.pathname === "/api/me/name") {
    if (request.method !== "PUT") return fail(405, "PUT required");
    if (Number(request.headers.get("Content-Length")) > 1024) return fail(413, "Request too large");
    const body = await request.json<{ name?: unknown }>().catch(() => null);
    if (typeof body?.name !== "string" || body.name.trim().length > 30 || /[\p{Cc}\p{Bidi_Control}]/u.test(body.name)) {
      return fail(400, "Invalid name");
    }
    await db.prepare("UPDATE users SET display_name=?, updated_at=? WHERE id=?")
      .bind(body.name.trim() || null, Date.now(), user).run();
    return done();
  }

  if (url.pathname === "/api/me/favorites") {
    if (request.method !== "GET") return fail(405, "GET required");
    const offset = url.searchParams.get("offset");
    if (offset !== null) {
      if (!/^\d{1,9}$/.test(offset)) return fail(400, "Invalid offset");
      const { results } = await db.prepare(
        `SELECT i.payload FROM favorites f JOIN ideas i ON i.postid=f.postid
         WHERE f.user_id=? ORDER BY f.created_at DESC, f.postid DESC LIMIT 12 OFFSET ?`,
      ).bind(user, Number(offset)).all<{ payload: string }>();
      return Response.json({ ideas: results.map(row => JSON.parse(row.payload)) }, { headers });
    }
    const { results } = await db.prepare(
      "SELECT postid FROM favorites WHERE user_id=? ORDER BY created_at DESC, postid DESC",
    ).bind(user).all<{ postid: string }>();
    return Response.json({ ids: results.map(row => row.postid) }, { headers });
  }

  const postid = url.pathname.split("/").at(-1)!;
  if (request.method === "PUT") {
    const result = await addFavorite(db, user, postid).run();
    if (!result.meta.changes && !await db.prepare("SELECT 1 FROM ideas WHERE postid=?").bind(postid).first()) {
      return fail(404, "Game not found");
    }
  } else if (request.method === "DELETE") {
    await db.prepare("DELETE FROM favorites WHERE user_id=? AND postid=?").bind(user, postid).run();
  } else return fail(405, "PUT or DELETE required");
  return done();
}
