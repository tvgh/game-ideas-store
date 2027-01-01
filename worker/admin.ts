import { analyticsReport, type AnalyticsEnv } from "./analytics-reports.ts";
import {
  insertSQL,
  Invalid,
  listQuery,
  normalizeIdea,
  projectStoredPayload,
  statsSQL,
} from "./catalog.ts";
import {
  configuredAdminList,
  defaultRegisterRole,
  isConfiguredAdmin,
  normalizeRole,
  resolveUserRole,
  type RoleEnv,
  type UserRole,
} from "./roles.ts";
import { dayToDate, epochToDay } from "./trends.ts";

const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const DAY_MS = 86_400_000;

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers });
}

function fail(status: number, detail: string) {
  return json({ detail }, status);
}

function parseIntParam(value: string | null, fallback: number, min: number, max: number): number | null {
  if (value === null || value === "") return fallback;
  if (!/^\d{1,9}$/.test(value)) return null;
  const num = Number(value);
  return num >= min && num <= max ? num : null;
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

function effectiveRoleSQL(alias: string, emails: string[], userIds: string[]) {
  const checks: string[] = [];
  const bindings: string[] = [];
  if (emails.length) {
    checks.push(`lower(${alias}.email) IN (${emails.map(() => "?").join(",")})`);
    bindings.push(...emails);
  }
  if (userIds.length) {
    checks.push(`${alias}.id IN (${userIds.map(() => "?").join(",")})`);
    bindings.push(...userIds);
  }
  if (!checks.length) return { expr: `${alias}.role`, bindings };
  return {
    expr: `(CASE WHEN ${checks.join(" OR ")} THEN 'admin' ELSE ${alias}.role END)`,
    bindings,
  };
}

async function hasTable(db: D1Database, tableName: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?")
    .bind(tableName)
    .first<{ ok: number }>();
  return Boolean(row?.ok);
}

async function listImports(url: URL, db: D1Database) {
  const offset = parseIntParam(url.searchParams.get("offset"), 0, 0, 100_000_000);
  const limit = parseIntParam(url.searchParams.get("limit"), 20, 1, 50);
  if (offset === null || limit === null) return fail(400, "Invalid pagination");
  const [summary, page] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT count(*) AS batches, coalesce(sum(received),0) AS received,
      coalesce(sum(added),0) AS added, coalesce(sum(updated),0) AS updated,
      coalesce(sum(skipped),0) AS skipped FROM import_batches`),
    db.prepare(`SELECT id, timestamp, received, added, updated, skipped, details
      FROM import_batches ORDER BY id DESC LIMIT ? OFFSET ?`).bind(limit, offset),
  ]);
  return json({
    summary: summary.results[0],
    batches: page.results.map(({ details, ...row }) => ({ ...row, details: JSON.parse(String(details)) })),
  });
}

async function getAdminStats(db: D1Database, env: RoleEnv) {
  const now = Date.now();
  const today = epochToDay(now);
  const day14Start = today - 13;
  const day7Start = today - 6;
  const day30Start = today - 29;
  const ms7d = now - 7 * DAY_MS;
  const ms30d = now - 30 * DAY_MS;
  const ms14d = (day14Start * DAY_MS) - 28_800_000;

  const { emails, userIds } = configuredAdminList(env);
  const roleExpr = effectiveRoleSQL("u", emails, userIds);
  const dailyReady = await hasTable(db, "daily_totals");

  const [
    catalogRes,
    hasFacetsRes,
    topFacetsRes,
    roleCountsRes,
    userWindowRes,
    sessionRes,
    favSummaryRes,
    dailyUsersRes,
    topFavGamesRes,
    recentUsersRes,
    recentFavsRes,
    recentGamesRes,
  ] = await db.batch<Record<string, unknown>>([
    db.prepare(statsSQL),
    db.prepare("SELECT value, count FROM facets WHERE kind='has'"),
    db.prepare(
      `SELECT kind, value AS key, label, count FROM facets
       WHERE kind IN ('game_type', 'platform', 'model', 'tool') AND value != 'unspecified'
       ORDER BY count DESC, label ASC LIMIT 80`,
    ),
    db
      .prepare(`SELECT ${roleExpr.expr} AS effective_role, count(*) AS count FROM users u GROUP BY effective_role`)
      .bind(...roleExpr.bindings),
    db
      .prepare(
        `SELECT
           coalesce(sum(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS new_7d,
           coalesce(sum(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS new_30d
         FROM users`,
      )
      .bind(ms7d, ms30d),
    db
      .prepare(
        `SELECT count(*) AS active_sessions, count(DISTINCT user_id) AS active_users
         FROM sessions WHERE expires_at > ?`,
      )
      .bind(now),
    db
      .prepare(
        `SELECT
           count(*) AS total_favorites,
           count(DISTINCT user_id) AS users_with_favorites,
           coalesce(sum(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS favorites_7d
         FROM favorites`,
      )
      .bind(ms7d),
    db
      .prepare(
        `SELECT CAST((created_at + 28800000) / 86400000 AS INTEGER) AS day, count(*) AS count
         FROM users WHERE created_at >= ? GROUP BY day`,
      )
      .bind(ms14d),
    db.prepare(
      `SELECT f.postid, count(*) AS favorites_count, i.payload
       FROM favorites f JOIN ideas i ON i.postid = f.postid
       GROUP BY f.postid ORDER BY favorites_count DESC, f.postid DESC LIMIT 8`,
    ),
    db.prepare(
      `SELECT id, email, display_name, role, created_at
       FROM users ORDER BY created_at DESC LIMIT 5`,
    ),
    db.prepare(
      `SELECT f.postid, f.created_at, u.email, u.display_name, i.payload
       FROM favorites f
       JOIN users u ON u.id = f.user_id
       JOIN ideas i ON i.postid = f.postid
       ORDER BY f.created_at DESC LIMIT 5`,
    ),
    db.prepare("SELECT payload FROM ideas ORDER BY id DESC LIMIT 5"),
  ]);

  let dailyGameMap = new Map<number, number>();
  let added7d = 0;
  let added30d = 0;
  if (dailyReady) {
    const { results } = await db
      .prepare("SELECT day, count FROM daily_totals WHERE day BETWEEN ? AND ?")
      .bind(day30Start, today)
      .all<{ day: number; count: number }>();
    for (const row of results) {
      if (row.day >= day7Start) added7d += row.count;
      if (row.day >= day30Start) added30d += row.count;
      if (row.day >= day14Start) dailyGameMap.set(row.day, row.count);
    }
  } else {
    const minId30 = String(BigInt(day30Start * DAY_MS - 28_800_000) * 1_000_000n);
    const { results } = await db
      .prepare(
        `SELECT CAST((stamp + 28800000) / 86400000 AS INTEGER) AS day, count(*) AS count
         FROM ideas WHERE id >= CAST(? AS INTEGER) GROUP BY day`,
      )
      .bind(minId30)
      .all<{ day: number; count: number }>();
    for (const row of results) {
      if (row.day >= day7Start) added7d += row.count;
      if (row.day >= day30Start) added30d += row.count;
      if (row.day >= day14Start) dailyGameMap.set(row.day, row.count);
    }
  }

  const catalogRow = (catalogRes.results[0] ?? {
    total: 0,
    last_generated_at: null,
    last_updated: null,
  }) as { total: number; last_generated_at: string | null; last_updated: string | null };

  let playableCount = 0;
  let repoCount = 0;
  for (const row of hasFacetsRes.results as { value: string; count: number }[]) {
    if (row.value === "play") playableCount = Number(row.count) || 0;
    if (row.value === "repo") repoCount = Number(row.count) || 0;
  }

  const byRole: Record<UserRole, number> = { free_user: 0, paid_user: 0, admin: 0 };
  for (const row of roleCountsRes.results as { effective_role: string; count: number }[]) {
    const key = normalizeRole(row.effective_role) ?? "free_user";
    byRole[key] += Number(row.count) || 0;
  }
  const totalUsers = byRole.free_user + byRole.paid_user + byRole.admin;
  const userWin = (userWindowRes.results[0] ?? { new_7d: 0, new_30d: 0 }) as {
    new_7d: number;
    new_30d: number;
  };
  const sessionRow = (sessionRes.results[0] ?? { active_sessions: 0, active_users: 0 }) as {
    active_sessions: number;
    active_users: number;
  };
  const favRow = (favSummaryRes.results[0] ?? {
    total_favorites: 0,
    users_with_favorites: 0,
    favorites_7d: 0,
  }) as { total_favorites: number; users_with_favorites: number; favorites_7d: number };

  const dailyUserMap = new Map<number, number>();
  for (const row of dailyUsersRes.results as { day: number; count: number }[]) {
    dailyUserMap.set(Number(row.day), Number(row.count) || 0);
  }

  const daily_games: { date: string; count: number }[] = [];
  const daily_users: { date: string; count: number }[] = [];
  for (let d = day14Start; d <= today; d++) {
    const date = dayToDate(d);
    daily_games.push({ date, count: dailyGameMap.get(d) ?? 0 });
    daily_users.push({ date, count: dailyUserMap.get(d) ?? 0 });
  }

  const facetsTop: Record<string, { key: string; label: string; count: number }[]> = {
    game_type: [],
    platform: [],
    model: [],
    tool: [],
  };
  for (const row of topFacetsRes.results as { kind: string; key: string; label: string; count: number }[]) {
    const bucket = facetsTop[row.kind];
    if (bucket && bucket.length < 6) {
      bucket.push({ key: row.key, label: row.label, count: Number(row.count) || 0 });
    }
  }

  const top_favorited_games = (
    topFavGamesRes.results as { postid: string; favorites_count: number; payload: string }[]
  ).map((row) => {
    const idea = JSON.parse(row.payload) as Record<string, unknown>;
    return {
      postid: row.postid,
      title: typeof idea.title === "string" ? idea.title : row.postid,
      who: typeof idea.who === "string" ? idea.who : "",
      game_type: typeof idea.game_type === "string" ? idea.game_type : "",
      platform: typeof idea.platform === "string" ? idea.platform : "unspecified",
      favorites_count: Number(row.favorites_count) || 0,
    };
  });

  const recent_users = (
    recentUsersRes.results as {
      id: string;
      email: string | null;
      display_name: string | null;
      role: string;
      created_at: number;
    }[]
  ).map((row) => ({
    id: row.id,
    email: row.email,
    name: row.display_name ?? undefined,
    role: resolveUserRole(row.role, row.id, row.email, env),
    created_at: Number(row.created_at),
  }));

  const recent_favorites = (
    recentFavsRes.results as {
      postid: string;
      created_at: number;
      email: string | null;
      display_name: string | null;
      payload: string;
    }[]
  ).map((row) => {
    const idea = JSON.parse(row.payload) as Record<string, unknown>;
    return {
      postid: row.postid,
      game_title: typeof idea.title === "string" ? idea.title : row.postid,
      user_label: row.display_name || row.email || "匿名账号",
      created_at: Number(row.created_at),
    };
  });

  const recent_games = (recentGamesRes.results as { payload: string }[]).map((row) => {
    const idea = JSON.parse(row.payload) as Record<string, unknown>;
    return {
      postid: typeof idea.postid === "string" ? idea.postid : "",
      title: typeof idea.title === "string" ? idea.title : "",
      who: typeof idea.who === "string" ? idea.who : "",
      game_type: typeof idea.game_type === "string" ? idea.game_type : "",
      platform: typeof idea.platform === "string" ? idea.platform : "unspecified",
      posted_at: typeof idea.posted_at === "string" ? idea.posted_at : "",
    };
  });

  return json({
    generated_at: new Date(now).toISOString(),
    catalog: {
      total: Number(catalogRow.total) || 0,
      last_updated: catalogRow.last_updated,
      last_generated_at: catalogRow.last_generated_at,
      playable_count: playableCount,
      repo_count: repoCount,
      added_7d: added7d,
      added_30d: added30d,
    },
    users: {
      total: totalUsers,
      by_role: byRole,
      new_7d: Number(userWin.new_7d) || 0,
      new_30d: Number(userWin.new_30d) || 0,
      active_sessions: Number(sessionRow.active_sessions) || 0,
      active_users: Number(sessionRow.active_users) || 0,
    },
    engagement: {
      total_favorites: Number(favRow.total_favorites) || 0,
      users_with_favorites: Number(favRow.users_with_favorites) || 0,
      favorites_7d: Number(favRow.favorites_7d) || 0,
    },
    daily_games,
    daily_users,
    top_favorited_games,
    facets_top: facetsTop,
    recent_activity: {
      recent_users,
      recent_favorites,
      recent_games,
    },
  });
}

async function listUsers(url: URL, db: D1Database, env: RoleEnv) {
  const limit = parseIntParam(url.searchParams.get("limit"), 20, 1, 50);
  const offset = parseIntParam(url.searchParams.get("offset"), 0, 0, 100000);
  if (limit === null || offset === null) return fail(400, "Invalid pagination");

  const rawRole = url.searchParams.get("role");
  const roleFilter = rawRole ? normalizeRole(rawRole) : null;
  if (rawRole && !roleFilter) return fail(400, "Invalid role filter");

  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length > 100) return fail(400, "Search query too long");

  const { emails, userIds } = configuredAdminList(env);
  const roleExpr = effectiveRoleSQL("u", emails, userIds);
  const where: string[] = [];
  const whereArgs: (string | number)[] = [];

  if (roleFilter) {
    where.push(`${roleExpr.expr} = ?`);
    whereArgs.push(...roleExpr.bindings, roleFilter);
  }
  if (q) {
    const pattern = "%" + escapeLike(q.toLowerCase()) + "%";
    where.push(
      "(lower(coalesce(u.email, '')) LIKE ? ESCAPE '\\' OR lower(coalesce(u.display_name, '')) LIKE ? ESCAPE '\\' OR lower(u.id) LIKE ? ESCAPE '\\')",
    );
    whereArgs.push(pattern, pattern, pattern);
  }

  const whereClause = where.length ? "WHERE " + where.join(" AND ") : "";
  const now = Date.now();

  const [roleSummaryRes, filteredCountRes, rowsRes] = await db.batch<Record<string, unknown>>([
    db
      .prepare(`SELECT ${roleExpr.expr} AS effective_role, count(*) AS count FROM users u GROUP BY effective_role`)
      .bind(...roleExpr.bindings),
    db.prepare(`SELECT count(*) AS count FROM users u ${whereClause}`).bind(...whereArgs),
    db
      .prepare(
        `SELECT
           u.id,
           u.email,
           u.display_name,
           u.role,
           u.created_at,
           u.updated_at,
           (SELECT count(*) FROM favorites f WHERE f.user_id = u.id) AS favorites_count,
           (SELECT count(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions,
           (SELECT max(s.created_at) FROM sessions s WHERE s.user_id = u.id) AS last_login_at,
           (SELECT s.avatar_url FROM sessions s WHERE s.user_id = u.id AND s.avatar_url IS NOT NULL ORDER BY s.created_at DESC LIMIT 1) AS avatar_url
         FROM users u
         ${whereClause}
         ORDER BY u.created_at DESC, u.id ASC
         LIMIT ? OFFSET ?`,
      )
      .bind(now, ...whereArgs, limit, offset),
  ]);

  const byRole: Record<UserRole, number> = { free_user: 0, paid_user: 0, admin: 0 };
  for (const row of roleSummaryRes.results as { effective_role: string; count: number }[]) {
    const key = normalizeRole(row.effective_role) ?? "free_user";
    byRole[key] += Number(row.count) || 0;
  }
  const totalUsers = byRole.free_user + byRole.paid_user + byRole.admin;
  const filteredTotal = Number((filteredCountRes.results[0] as { count?: number } | undefined)?.count ?? 0);

  const users = (
    rowsRes.results as {
      id: string;
      email: string | null;
      display_name: string | null;
      role: string;
      created_at: number;
      updated_at: number;
      favorites_count: number;
      active_sessions: number;
      last_login_at: number | null;
      avatar_url: string | null;
    }[]
  ).map((row) => {
    const configured = isConfiguredAdmin(row.id, row.email, env);
    return {
      id: row.id,
      email: row.email,
      name: row.display_name ?? undefined,
      role: configured ? ("admin" as const) : (normalizeRole(row.role) ?? "free_user"),
      configured_admin: configured,
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
      favorites_count: Number(row.favorites_count) || 0,
      active_sessions: Number(row.active_sessions) || 0,
      last_login_at: row.last_login_at ? Number(row.last_login_at) : null,
      avatar_url: row.avatar_url ?? undefined,
    };
  });

  return json({
    total: filteredTotal,
    offset,
    limit,
    summary: {
      total: totalUsers,
      by_role: byRole,
      default_role: defaultRegisterRole(),
      configured_admins: emails.length + userIds.length,
    },
    users,
  });
}

async function updateUserRole(
  request: Request,
  db: D1Database,
  env: RoleEnv,
  adminId: string,
  targetId: string,
) {
  if (Number(request.headers.get("Content-Length")) > 1024) return fail(413, "Request too large");
  const body = await request.json<{ role?: unknown }>().catch(() => null);
  const nextRole = normalizeRole(body?.role);
  if (!nextRole) return fail(400, "无效的角色类型");

  const target = await db
    .prepare("SELECT id, email, role FROM users WHERE id=?")
    .bind(targetId)
    .first<{ id: string; email: string | null; role: string }>();
  if (!target) return fail(404, "用户不存在");

  if (target.id === adminId && nextRole !== "admin") {
    return fail(400, "不能移除当前登录账号的 admin 角色");
  }
  if (isConfiguredAdmin(target.id, target.email, env) && nextRole !== "admin") {
    return fail(400, "该账号由 roles.json 配置文件锁定为 admin，请修改配置文件后再调整");
  }

  await db
    .prepare("UPDATE users SET role=?, updated_at=? WHERE id=?")
    .bind(nextRole, Date.now(), target.id)
    .run();
  return json({ id: target.id, role: nextRole });
}

async function revokeUserSessions(db: D1Database, adminId: string, targetId: string) {
  if (targetId === adminId) {
    return fail(400, "不能在此处注销当前登录会话，请使用个人页的退出登录");
  }
  const target = await db.prepare("SELECT id FROM users WHERE id=?").bind(targetId).first();
  if (!target) return fail(404, "用户不存在");
  const res = await db.prepare("DELETE FROM sessions WHERE user_id=?").bind(targetId).run();
  return json({ id: targetId, revoked: res.meta.changes });
}

async function deleteUser(db: D1Database, env: RoleEnv, adminId: string, targetId: string) {
  if (targetId === adminId) return fail(400, "不能删除当前登录的管理员账号");
  const target = await db
    .prepare("SELECT id, email FROM users WHERE id=?")
    .bind(targetId)
    .first<{ id: string; email: string | null }>();
  if (!target) return fail(404, "用户不存在");
  if (isConfiguredAdmin(target.id, target.email, env)) {
    return fail(400, "不能删除配置文件锁定的管理员账号");
  }
  await db.batch([
    db.prepare("DELETE FROM favorites WHERE user_id=?").bind(targetId),
    db.prepare("DELETE FROM sessions WHERE user_id=?").bind(targetId),
    db.prepare("DELETE FROM oauth_accounts WHERE user_id=?").bind(targetId),
    db.prepare("DELETE FROM users WHERE id=?").bind(targetId),
  ]);
  return new Response(null, { status: 204, headers });
}

async function listGames(url: URL, db: D1Database) {
  const limit = parseIntParam(url.searchParams.get("limit"), 20, 1, 50);
  const offset = parseIntParam(url.searchParams.get("offset"), 0, 0, 100000);
  if (limit === null || offset === null) return fail(400, "Invalid pagination");

  const q = (url.searchParams.get("q") ?? "").trim();
  const stats = (await db.prepare(statsSQL).first<{
    total: number;
    last_generated_at: string | null;
    last_updated: string | null;
  }>()) ?? { total: 0, last_generated_at: null, last_updated: null };

  let games: Record<string, unknown>[] = [];
  let hasMore = false;

  // Allow direct exact lookup by decimal postid before FTS5 search.
  if (/^\d{4,30}$/.test(q) && offset === 0) {
    const exact = await db
      .prepare("SELECT payload FROM ideas WHERE postid=?")
      .bind(q)
      .first<string>("payload");
    if (exact) {
      games = [JSON.parse(exact) as Record<string, unknown>];
    }
  }

  if (!games.length) {
    const params = new URLSearchParams();
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    if (q) params.set("q", q);
    const gameType = url.searchParams.get("game_type")?.trim();
    const platform = url.searchParams.get("platform")?.trim();
    const sort = url.searchParams.get("sort");
    if (gameType) params.append("game_type", gameType);
    if (platform) params.append("platform", platform);
    if (sort === "oldest") params.set("sort", "oldest");

    const query = listQuery(params);
    const { results } = await db
      .prepare(query.sql)
      .bind(...query.args)
      .all<{ payload: string; cursor: string }>();
    hasMore = results.length > limit;
    games = results.slice(0, limit).map((row) => JSON.parse(row.payload) as Record<string, unknown>);
  }

  const favMap = new Map<string, number>();
  const ids = games
    .map((g) => (typeof g.postid === "string" ? g.postid : ""))
    .filter(Boolean);
  if (ids.length) {
    const { results } = await db
      .prepare(
        `SELECT postid, count(*) AS count FROM favorites
         WHERE postid IN (${ids.map(() => "?").join(",")}) GROUP BY postid`,
      )
      .bind(...ids)
      .all<{ postid: string; count: number }>();
    for (const row of results) favMap.set(row.postid, Number(row.count) || 0);
  }

  const { results: facetRows } = await db
    .prepare(
      `SELECT kind, value AS key, label, count FROM facets
       WHERE kind IN ('game_type', 'platform') ORDER BY count DESC, label ASC`,
    )
    .all<{ kind: string; key: string; label: string; count: number }>();

  return json({
    total: Number(stats.total) || 0,
    last_updated: stats.last_updated,
    offset,
    limit,
    has_more: hasMore,
    facets: facetRows,
    games: games.map((game) => ({
      ...game,
      favorites_count: typeof game.postid === "string" ? (favMap.get(game.postid) ?? 0) : 0,
    })),
  });
}

async function createGame(request: Request, db: D1Database) {
  if (Number(request.headers.get("Content-Length")) > 65536) return fail(413, "Request too large");
  const text = await request.text();
  if (new TextEncoder().encode(text).length > 65536) return fail(413, "Request too large");
  let raw: unknown;
  try {
    raw = JSON.parse(text, (key, value, context?: { source?: string }) => {
      if (key === "postid" && typeof value === "number") {
        return context?.source ?? (Number.isSafeInteger(value) ? String(value) : null);
      }
      return value;
    });
  } catch {
    return fail(400, "Invalid JSON");
  }
  const timestamp = new Date().toISOString();
  const item =
    typeof raw === "object" && raw !== null && "idea" in raw
      ? (raw as { idea: unknown }).idea
      : raw;
  const record =
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? { ...item, posted_at: (item as Record<string, unknown>).posted_at || timestamp }
      : item;
  const normalized = normalizeIdea(record, { generated: timestamp });

  const [inserted] = await db.batch<Record<string, unknown>>([
    db.prepare(insertSQL).bind(JSON.stringify([normalized])),
    db
      .prepare("UPDATE catalog SET last_generated_at=coalesce(?,last_generated_at), last_updated=? WHERE id=1")
      .bind(timestamp, timestamp),
  ]);
  if (!inserted.results.length) {
    return fail(409, "该帖子编号已存在，请直接编辑现有游戏或更换编号");
  }
  return json({ game: { ...normalized.payload, favorites_count: 0 } }, 201);
}

async function updateGame(request: Request, db: D1Database, postid: string) {
  if (Number(request.headers.get("Content-Length")) > 65536) return fail(413, "Request too large");
  const existing = await db
    .prepare("SELECT CAST(id AS TEXT) AS id_text, postid, stamp, payload FROM ideas WHERE postid=?")
    .bind(postid)
    .first<{ id_text: string; postid: string; stamp: number; payload: string }>();
  if (!existing) return fail(404, "游戏不存在");

  const body = await request.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "Invalid JSON");

  const oldProj = projectStoredPayload(existing.payload, existing.stamp);
  // Keep postid and posted_at anchored to the row's immutable timeline primary key (id / 1000000 = stamp).
  const candidate = {
    ...oldProj.payload,
    ...body,
    postid: existing.postid,
    posted_at: oldProj.payload.posted_at || new Date(existing.stamp).toISOString(),
  };
  const nextProj = normalizeIdea(candidate, {
    window: oldProj.payload._window,
    generated: oldProj.payload._generated_at,
  });

  const oldTagsJson = JSON.stringify(oldProj.tags);
  const nextTagsJson = JSON.stringify(nextProj.tags);
  const timestamp = new Date().toISOString();
  const dailyTagsReady = await hasTable(db, "daily_tags");
  const day = epochToDay(existing.stamp);

  const statements: D1PreparedStatement[] = [
    db
      .prepare("UPDATE ideas SET payload=? WHERE id=CAST(? AS INTEGER)")
      .bind(JSON.stringify(nextProj.payload), existing.id_text),
    db.prepare("UPDATE catalog SET last_updated=? WHERE id=1").bind(timestamp),
    db
      .prepare("INSERT INTO search(search, rowid, search_text) VALUES ('delete', CAST(? AS INTEGER), ?)")
      .bind(existing.id_text, oldProj.search),
    db
      .prepare("INSERT INTO search(rowid, search_text) VALUES (CAST(? AS INTEGER), ?)")
      .bind(existing.id_text, nextProj.search),
  ];

  if (dailyTagsReady) {
    // Decrement old daily_tags before deleting tags; inserting new tags triggers add_tag_daily automatically.
    statements.push(
      db
        .prepare(
          `UPDATE daily_tags SET count = count - 1
           WHERE day = ?1 AND (kind, value) IN (
             SELECT value->>'kind', value->>'value' FROM json_each(?2)
             WHERE (value->>'kind') IN ('game_type', 'model', 'tool', 'platform')
               AND (value->>'value') != 'unspecified'
           )`,
        )
        .bind(day, oldTagsJson),
    );
  }

  statements.push(
    db
      .prepare(
        `DELETE FROM tags WHERE idea_id = CAST(?1 AS INTEGER)
         AND (kind, value) IN (SELECT value->>'kind', value->>'value' FROM json_each(?2))`,
      )
      .bind(existing.id_text, oldTagsJson),
    db
      .prepare(
        `UPDATE facets SET count = count - 1
         WHERE (kind, value) IN (SELECT value->>'kind', value->>'value' FROM json_each(?1))`,
      )
      .bind(oldTagsJson),
    db
      .prepare(
        `INSERT INTO tags(kind, value, idea_id)
         SELECT value->>'kind', value->>'value', CAST(?1 AS INTEGER) FROM json_each(?2) WHERE true
         ON CONFLICT(kind, value, idea_id) DO NOTHING`,
      )
      .bind(existing.id_text, nextTagsJson),
    db
      .prepare(
        `INSERT INTO facets(kind, value, label, count)
         SELECT value->>'kind', value->>'value', value->>'label', 1 FROM json_each(?1) WHERE true
         ON CONFLICT(kind, value) DO UPDATE SET count = count + 1, label = excluded.label`,
      )
      .bind(nextTagsJson),
    db.prepare("DELETE FROM facets WHERE count <= 0"),
  );

  if (dailyTagsReady) {
    statements.push(db.prepare("DELETE FROM daily_tags WHERE day = ? AND count <= 0").bind(day));
  }

  await db.batch(statements);
  const favRow = await db
    .prepare("SELECT count(*) AS count FROM favorites WHERE postid=?")
    .bind(postid)
    .first<{ count: number }>();
  return json({
    game: {
      ...nextProj.payload,
      favorites_count: Number(favRow?.count) || 0,
    },
  });
}

async function deleteGame(db: D1Database, postid: string) {
  const existing = await db
    .prepare("SELECT CAST(id AS TEXT) AS id_text, postid, stamp, payload FROM ideas WHERE postid=?")
    .bind(postid)
    .first<{ id_text: string; postid: string; stamp: number; payload: string }>();
  if (!existing) return fail(404, "游戏不存在");

  const oldProj = projectStoredPayload(existing.payload, existing.stamp);
  const oldTagsJson = JSON.stringify(oldProj.tags);
  const timestamp = new Date().toISOString();
  const day = epochToDay(existing.stamp);
  const dailyTotalsReady = await hasTable(db, "daily_totals");
  const dailyTagsReady = await hasTable(db, "daily_tags");

  const statements: D1PreparedStatement[] = [
    db.prepare("DELETE FROM favorites WHERE postid=?").bind(postid),
    db.prepare("DELETE FROM ideas WHERE id=CAST(? AS INTEGER)").bind(existing.id_text),
    db.prepare("UPDATE catalog SET total = max(0, total - 1), last_updated = ? WHERE id = 1").bind(timestamp),
    db
      .prepare("INSERT INTO search(search, rowid, search_text) VALUES ('delete', CAST(? AS INTEGER), ?)")
      .bind(existing.id_text, oldProj.search),
    db
      .prepare(
        `DELETE FROM tags WHERE idea_id = CAST(?1 AS INTEGER)
         AND (kind, value) IN (SELECT value->>'kind', value->>'value' FROM json_each(?2))`,
      )
      .bind(existing.id_text, oldTagsJson),
    db
      .prepare(
        `UPDATE facets SET count = count - 1
         WHERE (kind, value) IN (SELECT value->>'kind', value->>'value' FROM json_each(?1))`,
      )
      .bind(oldTagsJson),
    db
      .prepare(
        `DELETE FROM facets
         WHERE (kind, value) IN (SELECT value->>'kind', value->>'value' FROM json_each(?1))
           AND count <= 0`,
      )
      .bind(oldTagsJson),
  ];

  if (dailyTotalsReady) {
    statements.push(
      db.prepare("UPDATE daily_totals SET count = count - 1 WHERE day = ?").bind(day),
      db.prepare("DELETE FROM daily_totals WHERE day = ? AND count <= 0").bind(day),
    );
  }
  if (dailyTagsReady) {
    statements.push(
      db
        .prepare(
          `UPDATE daily_tags SET count = count - 1
           WHERE day = ?1 AND (kind, value) IN (
             SELECT value->>'kind', value->>'value' FROM json_each(?2)
             WHERE (value->>'kind') IN ('game_type', 'model', 'tool', 'platform')
               AND (value->>'value') != 'unspecified'
           )`,
        )
        .bind(day, oldTagsJson),
      db.prepare("DELETE FROM daily_tags WHERE day = ? AND count <= 0").bind(day),
    );
  }

  await db.batch(statements);
  return new Response(null, { status: 204, headers });
}

export function isAdminRoute(pathname: string): boolean {
  return (
    pathname === "/api/admin/analytics" ||
    pathname === "/api/admin/imports" ||
    pathname === "/api/admin/stats" ||
    pathname === "/api/admin/users" ||
    /^\/api\/admin\/users\/[0-9a-fA-F-]{1,64}(?:\/(?:role|sessions))?$/.test(pathname) ||
    pathname === "/api/admin/games" ||
    /^\/api\/admin\/games\/\d{1,30}$/.test(pathname)
  );
}

export async function handleAdmin(
  request: Request,
  url: URL,
  db: D1Database,
  env: RoleEnv & AnalyticsEnv,
  actor: { id: string; role: UserRole },
): Promise<Response> {
  if (actor.role !== "admin") return fail(403, "需要 admin 权限");

  const expected = request.headers.get("X-Expected-User-Id");
  if ((request.method !== "GET" || expected !== null) && expected !== actor.id) {
    return fail(409, "Account changed");
  }

  try {
    const path = url.pathname;
    if (path === "/api/admin/analytics") {
      return request.method === "GET" ? analyticsReport(request, url, env) : fail(405, "GET required");
    }
    if (path === "/api/admin/imports") {
      return request.method === "GET" ? await listImports(url, db) : fail(405, "GET required");
    }
    if (path === "/api/admin/stats") {
      return request.method === "GET" ? await getAdminStats(db, env) : fail(405, "GET required");
    }
    if (path === "/api/admin/users") {
      return request.method === "GET" ? await listUsers(url, db, env) : fail(405, "GET required");
    }
    const roleMatch = /^\/api\/admin\/users\/([0-9a-fA-F-]{1,64})\/role$/.exec(path);
    if (roleMatch) {
      return request.method === "PATCH"
        ? await updateUserRole(request, db, env, actor.id, roleMatch[1])
        : fail(405, "PATCH required");
    }
    const sessionMatch = /^\/api\/admin\/users\/([0-9a-fA-F-]{1,64})\/sessions$/.exec(path);
    if (sessionMatch) {
      return request.method === "DELETE"
        ? await revokeUserSessions(db, actor.id, sessionMatch[1])
        : fail(405, "DELETE required");
    }
    const userMatch = /^\/api\/admin\/users\/([0-9a-fA-F-]{1,64})$/.exec(path);
    if (userMatch) {
      return request.method === "DELETE"
        ? await deleteUser(db, env, actor.id, userMatch[1])
        : fail(405, "DELETE required");
    }
    if (path === "/api/admin/games") {
      if (request.method === "GET") return await listGames(url, db);
      if (request.method === "POST") return await createGame(request, db);
      return fail(405, "GET or POST required");
    }
    const gameMatch = /^\/api\/admin\/games\/(\d{1,30})$/.exec(path);
    if (gameMatch) {
      if (request.method === "PUT") return await updateGame(request, db, gameMatch[1]);
      if (request.method === "DELETE") return await deleteGame(db, gameMatch[1]);
      return fail(405, "PUT or DELETE required");
    }
    return fail(404, "Not found");
  } catch (err) {
    if (err instanceof Invalid) return fail(400, err.message);
    throw err;
  }
}
