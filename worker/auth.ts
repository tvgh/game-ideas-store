import type { AnalyticsEnv } from "./analytics-reports.ts";
import { base64url } from "jose";
import { handleAdmin, isAdminRoute } from "./admin.ts";
import { addFavorite, personal } from "./favorites.ts";
import { defaultRegisterRole, isConfiguredAdmin, resolveUserRole, type RoleEnv } from "./roles.ts";
import { parseSearch, stringifySearch, validateSearch } from "../web/src/lib/catalog-search.ts";
import { authorizationUrl, exchangeCode, type GoogleConfig, type GoogleFlow } from "./google.ts";

export type AuthEnv = GoogleConfig & RoleEnv & AnalyticsEnv & {
  DB: D1Database;
  AUTH_ORIGIN: string;
  AUTH_PUBLIC_LIMITER: RateLimit;
  AUTH_CALLBACK_LIMITER: RateLimit;
};

const startPath = "/api/auth/google/start";
const callbackPath = "/api/auth/google/callback";
const mePath = "/api/auth/me";
const logoutPath = "/api/auth/logout";
const oauthCookie = "__Host-kwj_oauth";
const sessionCookie = "__Host-kwj_session";
const flowSeconds = 600;
const sessionSeconds = 30 * 86400;
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function failure(status: number, detail: string) {
  return Response.json({ detail }, { status, headers });
}

function redirect(location: string, cookie: string, status = 302) {
  return new Response(null, { status, headers: { ...headers, Location: location, "Set-Cookie": cookie } });
}

function cookie(name: string, value = "", seconds = 0) {
  return name + "=" + value + "; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=" + seconds;
}

function token(request: Request, name: string) {
  const prefix = name + "=";
  const entries = (request.headers.get("Cookie") ?? "").split(";").map(s => s.trim()).filter(s => s.startsWith(prefix));
  const value = entries.length === 1 ? entries[0].slice(prefix.length) : "";
  return /^[\w-]{43}$/.test(value) ? value : null;
}

const randomToken = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
async function hash(value: string) {
  return base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

function returnTo(input: string | null, origin: string) {
  if (!input || !/^\/(?:[?#]|$)/.test(input) || /[\\\x00-\x1f\x7f]/.test(input)) return "/";
  const url = new URL(input, origin);
  if (url.origin !== origin || url.pathname !== "/") return "/";
  return "/" + stringifySearch(validateSearch(parseSearch(url.search)));
}

async function start(env: AuthEnv, query: URLSearchParams, favorite?: string) {
  if ([...query.keys()].some(key => key !== "return_to") || query.getAll("return_to").length > 1) {
    return failure(400, "Invalid login parameters");
  }
  const state = randomToken();
  const verifier = randomToken();
  const nonce = randomToken();
  const uri = env.AUTH_ORIGIN + callbackPath;
  const target = returnTo(query.get("return_to"), env.AUTH_ORIGIN);
  await env.DB.prepare(
    `INSERT INTO auth_flows (state_hash, provider, code_verifier, nonce, redirect_uri, return_to, expires_at, favorite_postid)
     VALUES (?, 'google', ?, ?, ?, ?, ?, ?)`,
  ).bind(await hash(state), verifier, nonce, uri, target, Date.now() + flowSeconds * 1000, favorite ?? null).run();
  return redirect(authorizationUrl(env.GOOGLE_CLIENT_ID, uri, state, nonce, await hash(verifier)),
    cookie(oauthCookie, state, flowSeconds), favorite ? 303 : 302);
}

async function identify(db: D1Database, sub: string, email: string | null, env: RoleEnv) {
  const lookup = () => db.prepare(
    "SELECT user_id FROM oauth_accounts WHERE provider='google' AND provider_user_id=?",
  ).bind(sub).first<{ user_id: string }>();
  let account = await lookup();
  if (!account) {
    const id = crypto.randomUUID();
    const initialRole = isConfiguredAdmin(id, email, env) ? "admin" : defaultRegisterRole();
    const now = Date.now();
    try {
      await db.batch([
        db.prepare("INSERT INTO users (id, email, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
          .bind(id, email, initialRole, now, now),
        db.prepare(
          "INSERT INTO oauth_accounts (provider, provider_user_id, user_id, created_at) VALUES ('google', ?, ?, ?)",
        ).bind(sub, id, now),
      ]);
      return id;
    } catch (err) {
      // A competing login may have won the unique constraint. D1 rolls back both inserts.
      account = await lookup();
      if (!account) throw err;
    }
  }
  if (isConfiguredAdmin(account.user_id, email, env)) {
    await db.prepare("UPDATE users SET email=?, role='admin', updated_at=? WHERE id=?")
      .bind(email, Date.now(), account.user_id).run();
  } else {
    await db.prepare("UPDATE users SET email=?, updated_at=? WHERE id=?")
      .bind(email, Date.now(), account.user_id).run();
  }
  return account.user_id;
}

async function callback(request: Request, env: AuthEnv, query: URLSearchParams) {
  const states = query.getAll("state");
  const invalid = () => failure(400, "登录请求已失效，请返回游戏点子重新登录。");
  if (states.length !== 1 || states[0] !== token(request, oauthCookie)) return invalid();
  const flow = await env.DB.prepare(
    `DELETE FROM auth_flows WHERE state_hash=? AND provider='google' AND redirect_uri=? AND expires_at>?
     RETURNING return_to, code_verifier, nonce, redirect_uri, favorite_postid`,
  ).bind(await hash(states[0]), env.AUTH_ORIGIN + callbackPath, Date.now())
    .first<GoogleFlow & { favorite_postid: string | null }>();
  if (!flow) return invalid();

  const finish = (result: "ok" | "failed" | "cancelled") =>
    redirect(flow.return_to + "#auth=" + result, cookie(oauthCookie));
  const codes = query.getAll("code");
  const errors = query.getAll("error");
  if (!codes.length && errors.length === 1 && errors[0] === "access_denied") return finish("cancelled");
  if (errors.length || codes.length !== 1 || !codes[0].trim()) return finish("failed");

  let stage = "google";
  try {
    const { sub, email, avatar } = await exchangeCode(env, flow, codes[0]);
    stage = "session";
    const user = await identify(env.DB, sub, email, env);
    const session = randomToken();
    const now = Date.now();
    const insert = env.DB.prepare(
      "INSERT INTO sessions (id_hash, user_id, created_at, expires_at, avatar_url) VALUES (?, ?, ?, ?, ?)",
    ).bind(await hash(session), user, now, now + sessionSeconds * 1000, avatar);
    if (flow.favorite_postid) {
      await env.DB.batch([insert, addFavorite(env.DB, user, flow.favorite_postid)]);
    } else await insert.run();
    const response = finish("ok");
    response.headers.append("Set-Cookie", cookie(sessionCookie, session, sessionSeconds));
    return response;
  } catch {
    console.error({ event: "auth_failure", stage, requestId: crypto.randomUUID() });
    return finish("failed");
  }
}

async function session(request: Request, url: URL, env: AuthEnv) {
  const value = token(request, sessionCookie);
  if (request.method !== "GET" && request.headers.get("Origin") !== env.AUTH_ORIGIN) return failure(403, "Forbidden");
  if (url.pathname === logoutPath) {
    if (value) await env.DB.prepare("DELETE FROM sessions WHERE id_hash=?").bind(await hash(value)).run();
    return new Response(null, { status: 204, headers: { ...headers, "Set-Cookie": cookie(sessionCookie) } });
  }
  const row = value && await env.DB.prepare(
    `SELECT users.id, users.email, users.display_name, users.role, sessions.avatar_url, sessions.expires_at
     FROM sessions JOIN users ON users.id=sessions.user_id
     WHERE sessions.id_hash=? AND sessions.expires_at>?`,
  ).bind(await hash(value), Date.now()).first<{
    id: string; email: string | null; display_name: string | null; role: string; avatar_url: string | null; expires_at: number;
  }>();
  const role = row ? resolveUserRole(row.role, row.id, row.email, env) : null;
  if (isAdminRoute(url.pathname)) {
    if (!row || !role) return failure(401, "Login required");
    return handleAdmin(request, url, env.DB, env, { id: row.id, role });
  }
  if (url.pathname !== mePath) {
    if (!row) return failure(401, "Login required");
    return personal(request, url, env.DB, row.id);
  }
  return Response.json(row && role
    ? {
      user: {
        id: row.id,
        email: row.email,
        role,
        name: row.display_name ?? undefined,
        avatar_url: row.avatar_url ?? undefined,
      },
      expires_at: row.expires_at,
    }
    : { user: null, expires_at: null }, { headers });
}

export async function auth(request: Request, url: URL, env: AuthEnv) {
  const path = url.pathname;
  const favorite = /^\/api\/me\/favorites\/(\d{1,30})\/login$/.exec(path)?.[1];
  const privateRoute = /^\/api\/me\/(?:name|favorites(?:\/\d{1,30})?)$/.test(path) || isAdminRoute(path);
  if (!privateRoute && !favorite && ![startPath, callbackPath, mePath, logoutPath].includes(path)) {
    return failure(404, "Not found");
  }
  const project = env.AUTH_ORIGIN === "https://www.gameidea.net" ? "131644205769"
    : env.AUTH_ORIGIN === "http://localhost:8788" ? "958225302161" : null;
  if (!project) return failure(503, "Auth unavailable");
  if (url.origin !== env.AUTH_ORIGIN) return failure(400, "Invalid origin");
  if (!privateRoute && request.method !== (path === logoutPath || favorite ? "POST" : "GET")) {
    return failure(405, "Method not allowed");
  }
  try {
    if (privateRoute || path === mePath || path === logoutPath) return await session(request, url, env);
    if (favorite) {
      const origin = request.headers.get("Origin");
      const mirror = env.AUTH_ORIGIN === "https://www.gameidea.net" &&
        (origin === "https://ke-wan-ji.yiche.workers.dev" || origin === "https://ke-wan-ji.onrender.com");
      if (origin !== env.AUTH_ORIGIN && !mirror) return failure(403, "Forbidden");
    }
    if (!env.GOOGLE_CLIENT_ID?.startsWith(project + "-") || !env.GOOGLE_CLIENT_SECRET) {
      return failure(503, "Auth unavailable");
    }
    const starting = path !== callbackPath;
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const limiter = starting ? env.AUTH_PUBLIC_LIMITER : env.AUTH_CALLBACK_LIMITER;
    const { success } = await limiter.limit({ key: (starting ? "start:" : "callback:") + ip });
    if (!success) return failure(429, "Too many requests");
    return starting ? await start(env, url.searchParams, favorite) : await callback(request, env, url.searchParams);
  } catch {
    console.error({ event: "auth_failure", stage: "storage_or_limiter", requestId: crypto.randomUUID() });
    return failure(503, "Auth unavailable");
  }
}

export async function cleanupAuth(db: D1Database) {
  const now = Date.now();
  for (const table of ["auth_flows", "sessions"]) {
    const statement = db.prepare(
      `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE expires_at<=? ORDER BY expires_at LIMIT 500)`,
    ).bind(now);
    for (let i = 0; i < 20; i++) {
      if ((await statement.run()).meta.changes < 500) break;
    }
  }
}
