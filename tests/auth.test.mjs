import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import worker from "../worker/index.ts";

const local = "http://localhost:8788";
const site = "https://www.gameidea.net";
const start = "/api/auth/google/start";
const callback = "/api/auth/google/callback";
const me = "/api/auth/me";
const logout = "/api/auth/logout";
const anonymous = { user: null, expires_at: null };
const sha = (text) => createHash("sha256").update(text).digest("base64url");
const keys = await generateKeyPair("RS256");
const rotated = await generateKeyPair("RS256");

// Run the production statements and batch transactions against the real migration.
function setup(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync("migrations/0004_auth.sql", "utf8"));
  db.exec("CREATE TABLE ideas (postid TEXT PRIMARY KEY, payload TEXT NOT NULL)");
  db.exec(readFileSync("migrations/0005_favorites.sql", "utf8"));
  db.exec(readFileSync("migrations/0006_session_avatar.sql", "utf8"));
  db.exec(readFileSync("migrations/0007_user_roles.sql", "utf8"));
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return { bind: (...args) => ({
        first: async () => stmt.get(...args) ?? null,
        all: async () => ({ results: stmt.all(...args) }),
        run: () => ({ meta: { changes: stmt.run(...args).changes } }),
      }) };
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of statements) results.push(stmt.run());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const limit = async () => ({ success: true });
  const env = {
    DB, AUTH_ORIGIN: local, GOOGLE_CLIENT_ID: "958225302161-test.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "test-secret", SAVE_API_KEY: "server-only",
    AUTH_PUBLIC_LIMITER: { limit }, AUTH_CALLBACK_LIMITER: { limit },
  };
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  async function request(path, cookie = "", method = "GET", headers = {}, origin = local, body) {
    return worker.fetch(new Request(origin + path, {
      method, body, headers: { cookie, "CF-Connecting-IP": "192.0.2.1", ...headers },
    }), env, {});
  }
  const google = { calls: [], jwks: 0, claims: {}, kid: "one", signing: keys, published: keys };
  const flows = new Map();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url) === "https://www.googleapis.com/oauth2/v3/certs") {
      google.jwks++;
      if (google.failKeys) return new Response("", { status: 503 });
      const jwk = await exportJWK(google.published.publicKey);
      return Response.json({ keys: [{ ...jwk, kid: google.published === keys ? "one" : "two" }] },
        { headers: { "Cache-Control": "public, max-age=120" } });
    }
    const body = Object.fromEntries(new URLSearchParams(init.body));
    google.calls.push({ url: String(url), method: init.method, body });
    if (google.fail) throw new DOMException("sensitive-provider-error", "TimeoutError");
    if (google.response) return google.response;
    const claims = {
      sub: "123", iss: "https://accounts.google.com", aud: env.GOOGLE_CLIENT_ID,
      exp: Math.floor(Date.now() / 1000) + 600, nonce: flows.get(sha(body.code_verifier)),
      email: "user@example.org", email_verified: true, ...google.claims,
    };
    const id_token = await new SignJWT(claims)
      .setProtectedHeader({ alg: google.alg ?? "RS256", kid: google.kid })
      .sign(google.signing.privateKey);
    google.signed = google.alg ?? "RS256";
    return Response.json({ id_token, access_token: "discard-me" });
  });
  async function begin(target = "/") {
    const res = await request(start + "?return_to=" + encodeURIComponent(target));
    assert.equal(res.status, 302);
    const auth = new URL(res.headers.get("location"));
    const params = Object.fromEntries(auth.searchParams);
    flows.set(params.code_challenge, params.nonce);
    const cookie = res.headers.get("set-cookie").split(";")[0];
    const finish = (query = "code=test-code", browser = cookie) =>
      request(callback + "?state=" + params.state + "&" + query, browser);
    return { res, auth, params, cookie, finish };
  }
  async function login() {
    const res = await (await begin()).finish();
    assert.equal(res.headers.get("location"), "/#auth=ok");
    return res.headers.getSetCookie().find(s => s.startsWith("__Host-kwj_session=")).split(";")[0];
  }
  return { db, env, google, logs, request, begin, login };
}

test("anonymous session and four exact routes are isolated from the catalog", async (t) => {
  const { request, env } = setup(t);
  const res = await request(me, "", "GET", { Authorization: "Bearer server-only" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), anonymous);
  for (const path of [start, callback, me, logout]) {
    const wrong = await request(path, "", path === logout ? "GET" : "POST");
    assert.equal(wrong.status, 405);
    assert.equal(wrong.headers.get("cache-control"), "no-store");
  }
  for (const path of ["/api/auth/reauth", "/api/auth/token", "/api/auth/me/", "/delete-account"]) {
    assert.equal((await request(path)).status, 404);
  }
  for (const q of ["platform=app", "app_challenge=x", "reauth=1", "redirect_uri=x", "return_to=/&return_to=/"]) {
    assert.equal((await request(start + "?" + q)).status, 400);
  }
  for (const origin of [site, "http://127.0.0.1:8788", "https://ke-wan-ji.yiche.workers.dev"]) {
    assert.equal((await request(start, "", "GET", { "X-Forwarded-Host": "localhost:8788" }, origin)).status, 400);
  }
  env.AUTH_ORIGIN = site;
  assert.equal((await request(callback)).status, 400);
  assert.equal((await request(start, "", "GET", {}, site)).status, 503);
  env.GOOGLE_CLIENT_ID = "131644205769-test.apps.googleusercontent.com";
  const prod = await request(start, "", "GET", {}, site);
  assert.equal(new URL(prod.headers.get("location")).searchParams.get("redirect_uri"), site + callback);
  for (env.AUTH_ORIGIN of [undefined, "https://example.org", local + "/"]) {
    assert.equal((await request(me)).status, 503);
  }
});

test("start binds S256, fixed redirect, hashed state and sanitized catalog URL", async (t) => {
  const { db, begin, google } = setup(t);
  const id = "123456789012345678901234567890";
  const { res, auth, params, finish } = await begin("/?q=猫&game_type=RPG&repo=1&playable=1&sort=oldest&view=trends&days=30&game=" + id + "&unknown=bad#x");
  const flow = db.prepare("SELECT * FROM auth_flows").get();
  assert.equal(auth.origin + auth.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(params.redirect_uri, local + callback);
  assert.equal(params.scope, "openid email profile");
  assert.equal(params.prompt, "select_account");
  assert.equal(params.response_type, "code");
  assert.equal(params.code_challenge_method, "S256");
  assert.equal(flow.state_hash, sha(params.state));
  assert.equal(flow.nonce, params.nonce);
  assert.ok(Math.abs(flow.expires_at - Date.now() - 600000) < 2000);
  assert.equal(sha(flow.code_verifier), params.code_challenge);
  assert.equal(new Set([params.state, params.nonce, flow.code_verifier]).size, 3);
  for (const s of [params.state, params.nonce, flow.code_verifier]) assert.match(s, /^[\w-]{43}$/);
  assert.match(res.headers.get("set-cookie"), /^__Host-kwj_oauth=[\w-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=600$/);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("cache-control"), "no-store");
  const result = await finish();
  assert.equal(result.headers.get("location"), flow.return_to + "#auth=ok");
  const target = new URL(flow.return_to, local);
  assert.equal(target.hash, "");
  assert.deepEqual(Object.fromEntries(target.searchParams), {
    game: id, q: "猫", game_type: '["rpg"]', repo: "1", playable: "1", sort: "oldest", view: "trends", days: "30",
  });
  assert.deepEqual(google.calls, [{ url: "https://oauth2.googleapis.com/token", method: "POST", body: {
    code: "test-code", client_id: params.client_id, client_secret: "test-secret", code_verifier: flow.code_verifier,
    grant_type: "authorization_code", redirect_uri: local + callback,
  }}]);
  assert.match(result.headers.getSetCookie().join(" "), /__Host-kwj_session=[\w-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000/);
  for (const path of ["//evil.com", "/\\evil.com", "https://evil.com", "/?q=a\nb", "/x/..", "/other", "/?game=bad#auth=ok"]) {
    const response = await (await begin(path)).finish("error=access_denied");
    assert.equal(response.headers.get("location"), "/#auth=cancelled");
  }
});

test("callback consumes a browser-bound unexpired flow exactly once", async (t) => {
  const { begin, db, google } = setup(t);
  const old = await begin();
  const current = await begin();
  for (const res of [await old.finish("code=a", current.cookie), await old.finish("error=access_denied", ""),
    await old.finish("state=" + old.params.state), await old.finish("code=x", old.cookie + "; " + old.cookie)]) {
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("location"), null);
    assert.equal(res.headers.get("set-cookie"), null);
  }
  db.prepare("UPDATE auth_flows SET expires_at=0 WHERE state_hash=?").run(sha(old.params.state));
  assert.equal((await old.finish()).status, 400);
  const results = await Promise.all([current.finish(), current.finish()]);
  assert.deepEqual(results.map(r => r.status).sort(), [302, 400]);
  assert.equal(google.calls.length, 1);
  const other = await begin();
  db.exec("UPDATE auth_flows SET redirect_uri='https://example.org'");
  assert.equal((await other.finish("error=access_denied")).status, 400);
});

test("rate and storage failures never consume, redirect or expose secrets", async (t) => {
  const { request, env, db, begin, google, logs } = setup(t);
  const flow = await begin();
  const keys = [];
  const reject = async ({ key }) => { keys.push(key); return { success: false }; };
  env.AUTH_PUBLIC_LIMITER.limit = env.AUTH_CALLBACK_LIMITER.limit = reject;
  for (const res of [await request(start), await flow.finish()]) {
    assert.equal(res.status, 429);
    assert.equal(res.headers.get("location"), null);
    assert.equal(res.headers.get("set-cookie"), null);
  }
  assert.equal(new Set(keys).size, 2);
  assert.ok(keys.every(key => key.includes("192.0.2.1")));
  assert.equal(db.prepare("SELECT count(*) n FROM auth_flows").get().n, 1);
  env.AUTH_CALLBACK_LIMITER.limit = async () => ({ success: true });
  env.DB = { prepare() { throw new Error("sensitive-error"); } };
  const error = await flow.finish();
  assert.equal(error.status, 503);
  assert.equal(error.headers.get("location"), null);
  assert.equal(google.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(logs), /sensitive|test-code|test-secret|kwj_oauth|state=/);
});

test("cancel and malformed responses clear only the flow and never exchange codes", async (t) => {
  const { begin, google } = setup(t);
  for (const query of ["", "code=", "code=a&code=b", "error=access_denied&code=", "error=unexpected", "error=x&error=y", "error=access_denied"]) {
    const res = await (await begin("/?game=123")).finish(query);
    assert.equal(res.headers.get("location"), "/?game=123#auth=" + (query === "error=access_denied" ? "cancelled" : "failed"));
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.getSetCookie().length, 1);
    assert.match(res.headers.get("set-cookie"), /^__Host-kwj_oauth=; .*Max-Age=0$/);
  }
  assert.equal(google.calls.length, 0);
});

test("reject bad signatures, claims, exchange and session failures without replacing the current session", async (t) => {
  const { login, request, begin, google, logs, db } = setup(t);
  const session = await login();
  const original = await (await request(me, session)).json();
  async function failure() {
    const flow = await begin();
    const res = await flow.finish("code=test-code", session + "; " + flow.cookie);
    assert.equal(res.headers.get("location"), "/#auth=failed");
    assert.equal(res.headers.getSetCookie().length, 1);
    assert.match(res.headers.get("set-cookie"), /__Host-kwj_oauth=; .*Max-Age=0/);
    assert.deepEqual(await (await request(me, session)).json(), original);
  }
  for (google.claims of [{ iss: "x" }, { aud: "x" }, { azp: "x" }, { exp: 1 }, { exp: undefined },
    { nonce: "wrong" }, { sub: undefined }, { sub: " " }]) await failure();
  google.claims = {};
  google.signing = rotated;
  await failure();
  google.signing = await generateKeyPair("RS512");
  google.alg = "RS512";
  await failure();
  assert.equal(google.signed, "RS512");
  google.signing = keys;
  google.alg = undefined;
  google.fail = true;
  await failure();
  google.fail = false;
  for (google.response of [new Response("", { status: 503 }), new Response("invalid"), Response.json({})]) {
    await failure();
  }
  google.response = null;
  db.exec("CREATE TRIGGER reject BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'sensitive-insert'); END");
  await failure();
  assert.equal(db.prepare("SELECT count(*) n FROM sessions").get().n, 1);
  assert.doesNotMatch(JSON.stringify(logs), /sensitive|test-code|test-secret|kwj_|state=|example.org/);
});

test("concurrent sign-ins share only the same subject, not a verified email", async (t) => {
  const { login, db, env, google, request } = setup(t);
  // Make both lookups miss before either batch commits.
  const ready = Promise.withResolvers();
  const batch = env.DB.batch;
  let attempts = 0;
  env.DB.batch = async statements => {
    if (++attempts === 2) ready.resolve();
    await ready.promise;
    return batch(statements);
  };
  const [a, b] = await Promise.all([login(), login()]);
  assert.equal(attempts, 2);
  assert.notEqual(a, b);
  assert.equal(db.prepare("SELECT count(*) n FROM users").get().n, 1);
  const profile = async cookie => (await (await request(me, cookie)).json()).user;
  const first = await profile(a);
  assert.deepEqual(await profile(b), first);
  assert.equal(first.email, "user@example.org");
  assert.equal(first.role, "free_user");
  google.claims = { sub: "456" };
  assert.notEqual((await profile(await login())).id, first.id);
  google.claims = { email_verified: "true" };
  assert.deepEqual(await profile(await login()), { id: first.id, email: null, role: "free_user" });
  google.claims = { email: "new@example.org", iss: "accounts.google.com" };
  assert.deepEqual(await profile(await login()), { id: first.id, email: "new@example.org", role: "free_user" });
});

test("Google pictures are optional, limited to Google image hosts and scoped to the login session", async t => {
  const { google, login, request, db } = setup(t);
  const profile = async cookie => (await (await request(me, cookie)).json()).user;
  const picture = "https://lh3.googleusercontent.com/a/test=s96-c";
  google.claims = { picture, name: "Google name" };
  const first = await login();
  const { id } = await profile(first);
  assert.deepEqual(await profile(first), { id, email: "user@example.org", role: "free_user", avatar_url: picture });
  for (const invalid of [undefined, null, {}, "invalid", "http://lh3.googleusercontent.com/a",
    "https://lh3.googleusercontent.com.example.org/a", "https://user@lh3.googleusercontent.com/a",
    "https://lh3.googleusercontent.com@evil.example/a", picture.repeat(100)]) {
    google.claims = { picture: invalid };
    assert.deepEqual(await profile(await login()), { id, email: "user@example.org", role: "free_user" });
  }
  const updated = "https://lh3.googleusercontent.com/a-/new=s96-c";
  google.claims = { picture: updated };
  assert.equal((await profile(await login())).avatar_url, updated);
  assert.equal((await profile(first)).avatar_url, picture);
  await request(logout, first, "POST", { Origin: local });
  assert.equal(db.prepare("SELECT 1 FROM sessions WHERE avatar_url=?").get(picture), undefined);
});

test("only same-origin POST logs out one session, fixed expiry, cleanup and restore revoke credentials", async (t) => {
  const { request, login, db, env, begin } = setup(t);
  const a = await login();
  const b = await login();
  const c = await login();
  const token = a.split("=")[1];
  const row = db.prepare("SELECT * FROM sessions WHERE id_hash=?").get(sha(token));
  const session = await (await request(me, a)).json();
  assert.equal(session.expires_at, row.created_at + 2592000000);
  assert.equal((await request("/save", a, "POST")).status, 401);
  for (const headers of [{}, { Origin: "null" }, { Origin: site }]) {
    assert.equal((await request(logout, a, "POST", headers)).status, 403);
  }
  assert.deepEqual(await (await request(me, a)).json(), session);
  const res = await request(logout, a, "POST", { Origin: local });
  assert.equal(res.status, 204);
  assert.match(res.headers.get("set-cookie"), /^__Host-kwj_session=; .*Max-Age=0$/);
  assert.deepEqual(await (await request(me, a)).json(), anonymous);
  assert.ok((await (await request(me, b)).json()).user);
  db.prepare("UPDATE sessions SET expires_at=? WHERE id_hash=?").run(Date.now(), sha(b.split("=")[1]));
  assert.deepEqual(await (await request(me, b)).json(), anonymous);
  await begin();
  db.exec("UPDATE auth_flows SET expires_at=0");
  const active = await begin();
  await worker.scheduled({}, env);
  assert.equal(db.prepare("SELECT count(*) n FROM sessions").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM auth_flows").get().n, 1);
  db.exec("DELETE FROM sessions; DELETE FROM auth_flows;");
  assert.deepEqual(await (await request(me, c)).json(), anonymous);
  assert.equal((await active.finish()).status, 400);
  assert.equal(db.prepare("SELECT count(*) n FROM users").get().n, 1);
});

test("Google key cache respects max-age and limits unknown kid refreshes", async (t) => {
  const { google, begin, login } = setup(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 86400000 });
  await login();
  await login();
  assert.equal(google.jwks, 1);
  t.mock.timers.tick(31000);
  google.signing = google.published = rotated;
  google.kid = "two";
  await login();
  assert.equal(google.jwks, 2);
  google.kid = "unknown";
  assert.equal((await (await begin()).finish()).headers.get("location"), "/#auth=failed");
  assert.equal(google.jwks, 2);
  t.mock.timers.tick(121000);
  google.failKeys = true;
  google.kid = "two";
  assert.equal((await (await begin()).finish()).headers.get("location"), "/#auth=failed");
  assert.equal(google.jwks, 3);
  // Restore the fixture key before resetting the simulated clock.
  google.failKeys = false;
  google.kid = "one";
  google.signing = google.published = keys;
  await login();
});

test("PKCE S256 matches RFC 7636 Appendix B", async (t) => {
  const { begin } = setup(t);
  const random = crypto.getRandomValues.bind(crypto);
  let count = 0;
  t.mock.method(crypto, "getRandomValues", bytes => {
    if (++count !== 2) return random(bytes);
    bytes.set(Buffer.from("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", "base64url"));
    return bytes;
  });
  assert.equal((await begin()).params.code_challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("favorites and settings are private, bound to the active user and require same-origin writes", async t => {
  const { login, request, db, google } = setup(t);
  const id = "999999999999999999999999999999";
  const base = "/api/me/favorites";
  const item = base + "/" + id;
  const a = await login();
  const user = (await (await request(me, a)).json()).user;
  const headers = { Origin: local, "X-Expected-User-Id": user.id };
  assert.equal((await request(base)).status, 401);
  db.prepare("INSERT INTO ideas (postid,payload) VALUES (?,?)").run(id, JSON.stringify({postid:id}));
  assert.equal((await request(item, a, "PUT")).status, 403);
  assert.equal((await request(item, a, "PUT", { ...headers, Origin: site })).status, 403);
  assert.equal((await request(item, a, "PUT", { Origin: local })).status, 409);
  assert.equal((await request(base + "/123", a, "PUT", headers)).status, 404);
  for (let i = 0; i < 2; i++) assert.equal((await request(item, a, "PUT", headers)).status, 204);
  const second = await login();
  const list = await request(base, second, "GET", headers);
  assert.equal(list.headers.get("cache-control"), "no-store");
  assert.deepEqual(await list.json(), { ids: [id] });
  assert.deepEqual(await (await request(base + "?offset=0", a, "GET", headers)).json(), { ideas: [{postid:id}] });
  google.claims = { sub: "other" };
  const b = await login();
  assert.equal((await request(item, b, "DELETE", headers)).status, 409);
  assert.deepEqual(await (await request(base, b)).json(), { ids: [] });
  const changeName = name => request("/api/me/name", a, "PUT", headers, local, JSON.stringify({ name }));
  assert.equal((await changeName("x".repeat(31))).status, 400);
  assert.equal((await changeName("  玩家甲  ")).status, 204);
  assert.equal((await (await request(me, second)).json()).user.name, "玩家甲");
  assert.equal((await (await request(me, b)).json()).user.name, undefined);
  assert.equal((await changeName("")).status, 204);
  assert.deepEqual((await (await request(me, second)).json()).user, user);
  assert.equal((await request(item, a, "DELETE", headers)).status, 204);
  assert.deepEqual(await (await request(base, second)).json(), { ids: [] });
  await request(item, a, "PUT", headers);
  db.prepare("DELETE FROM users WHERE id=?").run(user.id);
  assert.equal(db.prepare("SELECT count(*) n FROM favorites").get().n, 0);
});

test("guest favorite intent requires a trusted POST and only completes after successful login", async t => {
  const { db, request, google } = setup(t);
  const path = "/api/me/favorites/123/login?return_to=%2F%3Fq%3Dtest";
  assert.equal((await request(path)).status, 405);
  db.exec("INSERT INTO ideas (postid,payload) VALUES ('123','{}')");
  assert.equal((await request(path, "", "POST", {Origin:"https://other.example"})).status, 403);
  for (const query of ["error=access_denied", "code=bad", "code=valid"]) {
    const r = await request(path, "", "POST", { Origin: local });
    assert.equal(r.status, 303);
    const u = new URL(r.headers.get("location"));
    const cookie = r.headers.get("set-cookie").split(";")[0];
    google.claims = { nonce: u.searchParams.get("nonce") };
    google.fail = query === "code=bad";
    const result = await request(callback + "?state=" + u.searchParams.get("state") + "&" + query, cookie);
    assert.ok(result.headers.get("location").startsWith("/?q=test#auth="));
    assert.equal(db.prepare("SELECT count(*) n FROM favorites").get().n, query === "code=valid" ? 1 : 0);
  }
});

test("favorite pages use stable ordering and stay private after logout", async t => {
  const { login, request, db } = setup(t);
  const cookie = await login();
  const user = (await (await request(me, cookie)).json()).user;
  const url = "/api/me/favorites?offset=";
  for (let n = 1; n <= 13; n++) {
    const postid = String(n);
    db.prepare("INSERT INTO ideas (postid,payload) VALUES (?,?)").run(postid, JSON.stringify({ postid }));
    db.prepare("INSERT INTO favorites VALUES (?, ?, ?)").run(user.id, postid, n);
  }
  const first = await (await request(url + "0", cookie)).json();
  assert.equal(first.ideas.length, 12);
  assert.equal(first.ideas[0].postid, "13");
  assert.deepEqual((await (await request(url + "12", cookie)).json()).ideas, [{ postid: "1" }]);
  assert.equal((await request(url + "-1", cookie)).status, 400);
  await request(logout, cookie, "POST", { Origin: local });
  assert.equal((await request(url + "0", cookie)).status, 401);
});

test("only the main site can accept guest favorite forms from trusted mirrors", async t => {
  const { env, request } = setup(t);
  const endpoint = "/api/me/favorites/123/login";
  for (const Origin of ["https://ke-wan-ji.yiche.workers.dev", "https://ke-wan-ji.onrender.com"]) {
    env.AUTH_ORIGIN = local;
    assert.equal((await request(endpoint, "", "POST", { Origin })).status, 403);
    env.AUTH_ORIGIN = site;
    env.GOOGLE_CLIENT_ID = "131644205769-test.apps.googleusercontent.com";
    const start = await request(endpoint, "", "POST", { Origin }, site);
    assert.equal(start.status, 303);
    assert.equal(start.headers.get("referrer-policy"), "no-referrer");
    assert.equal((await request("/api/me/favorites/123", "", "PUT", { Origin }, site)).status, 403);
  }
});
