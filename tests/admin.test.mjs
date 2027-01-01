import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import worker from "../worker/index.ts";
import {
  configuredAdminList,
  defaultRegisterRole,
  isConfiguredAdmin,
  normalizeRole,
  resolveUserRole,
} from "../worker/roles.ts";

const local = "http://localhost:8788";
const start = "/api/auth/google/start";
const callback = "/api/auth/google/callback";
const me = "/api/auth/me";
const sha = (text) => createHash("sha256").update(text).digest("base64url");
const keys = await generateKeyPair("RS256");

function sqliteBindings(sql, args) {
  // Support both positional ? and numbered ?1, ?2 placeholders in node:sqlite.
  if (/\?\d+/.test(sql)) {
    return Object.fromEntries(args.map((value, i) => ["?" + (i + 1), value]));
  }
  return args;
}

function setupFull(t, extraEnv = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const name of [
    "0001_catalog",
    "0002_game_type",
    "0003_trends",
    "0004_auth",
    "0005_favorites",
    "0006_session_avatar",
    "0007_user_roles",
  ]) {
    db.exec(readFileSync(`migrations/${name}.sql`, "utf8"));
  }

  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const makeBound = (...args) => ({
        sql,
        args,
        first: async (col) => {
          const bound = sqliteBindings(sql, args);
          const row = Array.isArray(bound) ? stmt.get(...bound) : stmt.get(bound);
          if (!row) return null;
          return col ? (row[col] ?? null) : row;
        },
        all: async () => {
          const bound = sqliteBindings(sql, args);
          const results = Array.isArray(bound) ? stmt.all(...bound) : stmt.all(bound);
          return { results };
        },
        run: () => {
          const bound = sqliteBindings(sql, args);
          const res = Array.isArray(bound) ? stmt.run(...bound) : stmt.run(bound);
          return { meta: { changes: res.changes } };
        },
        runBatch: () => {
          const bound = sqliteBindings(sql, args);
          if (/^\s*(?:SELECT|WITH\b[\s\S]*RETURNING\b|INSERT\b[\s\S]*RETURNING\b|DELETE\b[\s\S]*RETURNING\b|UPDATE\b[\s\S]*RETURNING\b)/i.test(sql)) {
            const results = Array.isArray(bound) ? stmt.all(...bound) : stmt.all(bound);
            return { results, meta: { changes: results.length } };
          }
          const res = Array.isArray(bound) ? stmt.run(...bound) : stmt.run(bound);
          return { results: [], meta: { changes: res.changes } };
        },
      });
      return {
        ...makeBound(),
        bind: (...args) => makeBound(...args),
      };
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of statements) results.push(stmt.runBatch());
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
    DB,
    AUTH_ORIGIN: local,
    GOOGLE_CLIENT_ID: "958225302161-test.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "test-secret",
    SAVE_API_KEY: "server-only",
    ADMIN_EMAILS: "boss@example.org",
    AUTH_PUBLIC_LIMITER: { limit },
    AUTH_CALLBACK_LIMITER: { limit },
    ...extraEnv,
  };

  const flows = new Map();
  let currentClaims = {};
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url) === "https://www.googleapis.com/oauth2/v3/certs") {
      const jwk = await exportJWK(keys.publicKey);
      return Response.json(
        { keys: [{ ...jwk, kid: "one" }] },
        { headers: { "Cache-Control": "public, max-age=120" } },
      );
    }
    const body = Object.fromEntries(new URLSearchParams(init.body));
    const claims = {
      sub: "sub-default",
      iss: "https://accounts.google.com",
      aud: env.GOOGLE_CLIENT_ID,
      exp: Math.floor(Date.now() / 1000) + 600,
      nonce: flows.get(sha(body.code_verifier)),
      email: "free@example.org",
      email_verified: true,
      ...currentClaims,
    };
    const id_token = await new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "one" })
      .sign(keys.privateKey);
    return Response.json({ id_token });
  });

  async function request(path, cookie = "", method = "GET", headers = {}, body) {
    return worker.fetch(
      new Request(env.AUTH_ORIGIN + path, {
        method,
        body,
        headers: { cookie, "CF-Connecting-IP": "192.0.2.1", ...headers },
      }),
      env,
      { waitUntil() {} },
    );
  }

  async function loginAs(sub, email) {
    currentClaims = { sub, email };
    const startRes = await request(start + "?return_to=%2F%3Fview%3Dconsole");
    const authUrl = new URL(startRes.headers.get("location"));
    const params = Object.fromEntries(authUrl.searchParams);
    flows.set(params.code_challenge, params.nonce);
    const oauthCookie = startRes.headers.get("set-cookie").split(";")[0];
    const cbRes = await request(`${callback}?state=${params.state}&code=ok`, oauthCookie);
    assert.equal(cbRes.headers.get("location"), "/?view=console#auth=ok");
    const sessionCookie = cbRes.headers
      .getSetCookie()
      .find((s) => s.startsWith("__Host-kwj_session="))
      .split(";")[0];
    const meJson = await (await request(me, sessionCookie)).json();
    return { cookie: sessionCookie, user: meJson.user };
  }

  return { db, env, request, loginAs };
}

test("role normalization and config file resolution handle free user, paid user, and admin", () => {
  assert.equal(normalizeRole("free user"), "free_user");
  assert.equal(normalizeRole("free_user"), "free_user");
  assert.equal(normalizeRole("paid user"), "paid_user");
  assert.equal(normalizeRole("paid puser"), "paid_user");
  assert.equal(normalizeRole("paid_user"), "paid_user");
  assert.equal(normalizeRole("ADMIN"), "admin");
  assert.equal(normalizeRole("superadmin"), null);

  const customConfig = {
    default_role: "free user",
    admins: { emails: ["Admin@GameIdea.net"], user_ids: ["uuid-admin-1"] },
  };
  assert.equal(defaultRegisterRole(customConfig), "free_user");
  // default_role can never implicitly grant admin to everyone
  assert.equal(defaultRegisterRole({ default_role: "admin" }), "free_user");
  assert.equal(isConfiguredAdmin("uuid-2", "admin@gameidea.net", {}, customConfig), true);
  assert.equal(isConfiguredAdmin("uuid-admin-1", null, {}, customConfig), true);
  assert.equal(
    isConfiguredAdmin("uuid-3", "extra@example.org", { ADMIN_EMAILS: "extra@example.org" }, customConfig),
    true,
  );
  assert.equal(resolveUserRole("free_user", "uuid-2", "ADMIN@gameidea.net", {}, customConfig), "admin");
  assert.equal(resolveUserRole("paid_user", "uuid-9", "paid@example.org", {}, customConfig), "paid_user");
  assert.ok(configuredAdminList({}, customConfig).emails.includes("admin@gameidea.net"));
});

test("admin endpoints enforce authentication, admin role, same-origin CSRF, and user management rules", async (t) => {
  const { request, loginAs, env } = setupFull(t);

  // Anonymous rejected with 401
  assert.equal((await request("/api/admin/stats")).status, 401);
  assert.equal((await request("/api/admin/users")).status, 401);
  assert.equal((await request("/api/admin/games")).status, 401);

  // Default user registers as free_user and cannot access /api/admin/*
  const freeLogin = await loginAs("sub-free", "free@example.org");
  assert.equal(freeLogin.user.role, "free_user");
  assert.equal((await request("/api/admin/stats", freeLogin.cookie)).status, 403);
  assert.equal((await request("/api/admin/users", freeLogin.cookie)).status, 403);

  // Configured admin logs in and receives role = 'admin'
  const adminLogin = await loginAs("sub-boss", "BOSS@example.org");
  assert.equal(adminLogin.user.role, "admin");
  const adminHeaders = {
    Origin: local,
    "X-Expected-User-Id": adminLogin.user.id,
    "Content-Type": "application/json",
  };

  // List users & verify summary
  const usersRes = await request("/api/admin/users", adminLogin.cookie, "GET", {
    "X-Expected-User-Id": adminLogin.user.id,
  });
  assert.equal(usersRes.status, 200);
  const usersBody = await usersRes.json();
  assert.equal(usersBody.summary.total, 2);
  assert.equal(usersBody.summary.by_role.free_user, 1);
  assert.equal(usersBody.summary.by_role.admin, 1);

  // Cross-origin write blocked (403), mismatched X-Expected-User-Id blocked (409)
  assert.equal(
    (
      await request(
        `/api/admin/users/${freeLogin.user.id}/role`,
        adminLogin.cookie,
        "PATCH",
        { "X-Expected-User-Id": adminLogin.user.id, "Content-Type": "application/json" },
        JSON.stringify({ role: "paid_user" }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await request(
        `/api/admin/users/${freeLogin.user.id}/role`,
        adminLogin.cookie,
        "PATCH",
        { Origin: local, "X-Expected-User-Id": "wrong-id", "Content-Type": "application/json" },
        JSON.stringify({ role: "paid_user" }),
      )
    ).status,
    409,
  );

  // Upgrade free user -> paid user, verify /api/auth/me reflects paid_user and persists on re-login
  const upgradeRes = await request(
    `/api/admin/users/${freeLogin.user.id}/role`,
    adminLogin.cookie,
    "PATCH",
    adminHeaders,
    JSON.stringify({ role: "paid user" }),
  );
  assert.equal(upgradeRes.status, 200);
  assert.deepEqual(await upgradeRes.json(), { id: freeLogin.user.id, role: "paid_user" });
  assert.equal((await (await request(me, freeLogin.cookie)).json()).user.role, "paid_user");
  const reloginPaid = await loginAs("sub-free", "free@example.org");
  assert.equal(reloginPaid.user.role, "paid_user");
  assert.equal((await request("/api/admin/stats", reloginPaid.cookie)).status, 403);

  // Cannot demote self or config-locked admin
  const selfDemote = await request(
    `/api/admin/users/${adminLogin.user.id}/role`,
    adminLogin.cookie,
    "PATCH",
    adminHeaders,
    JSON.stringify({ role: "free_user" }),
  );
  assert.equal(selfDemote.status, 400);

  // Even another DB-promoted admin cannot demote or delete a config-locked admin
  await request(
    `/api/admin/users/${freeLogin.user.id}/role`,
    adminLogin.cookie,
    "PATCH",
    adminHeaders,
    JSON.stringify({ role: "admin" }),
  );
  const secondAdminHeaders = {
    Origin: local,
    "X-Expected-User-Id": freeLogin.user.id,
    "Content-Type": "application/json",
  };
  assert.equal(
    (
      await request(
        `/api/admin/users/${adminLogin.user.id}/role`,
        reloginPaid.cookie,
        "PATCH",
        secondAdminHeaders,
        JSON.stringify({ role: "free_user" }),
      )
    ).status,
    400,
  );
  assert.equal(
    (await request(`/api/admin/users/${adminLogin.user.id}`, reloginPaid.cookie, "DELETE", secondAdminHeaders))
      .status,
    400,
  );

  // Dynamic promotion via config without re-login: set third user email in env.ADMIN_EMAILS after registration
  const third = await loginAs("sub-third", "later-admin@example.org");
  assert.equal(third.user.role, "free_user");
  env.ADMIN_EMAILS = "boss@example.org, later-admin@example.org";
  assert.equal((await (await request(me, third.cookie)).json()).user.role, "admin");
  env.ADMIN_EMAILS = "boss@example.org";

  // Revoke sessions & delete user
  const revokeRes = await request(
    `/api/admin/users/${third.user.id}/sessions`,
    adminLogin.cookie,
    "DELETE",
    adminHeaders,
  );
  assert.equal(revokeRes.status, 200);
  assert.equal((await revokeRes.json()).revoked, 1);
  assert.equal((await (await request(me, third.cookie)).json()).user, null);

  const delUserRes = await request(
    `/api/admin/users/${third.user.id}`,
    adminLogin.cookie,
    "DELETE",
    adminHeaders,
  );
  assert.equal(delUserRes.status, 204);
});

test("admin game management creates, edits, deletes games while keeping FTS5, facets, and daily trends exact", async (t) => {
  const { db, request, loginAs } = setupFull(t);
  const admin = await loginAs("sub-boss", "boss@example.org");
  const player = await loginAs("sub-player", "player@example.org");
  const headers = {
    Origin: local,
    "X-Expected-User-Id": admin.user.id,
    "Content-Type": "application/json",
  };

  // 1. Create a game via POST /api/admin/games
  const nowIso = new Date().toISOString();
  const createRes = await request(
    "/api/admin/games",
    admin.cookie,
    "POST",
    headers,
    JSON.stringify({
      idea: {
        postid: "8888888888888888888",
        title: "量子猫咪冒险",
        who: "@catdev",
        game_type: "解谜",
        platform: "browser",
        posted_at: nowIso,
        models: ["Gemini"],
        tools: ["Three.js"],
        play_url: "https://example.org/play-cat",
        repo_url: "https://github.com/example/cat",
        highlight: "用量子叠加态解开迷宫",
        prompt: "  让猫咪同时出现在两个房间。\n",
      },
    }),
  );
  assert.equal(createRes.status, 201);

  // Duplicate postid returns 409
  const dupRes = await request(
    "/api/admin/games",
    admin.cookie,
    "POST",
    headers,
    JSON.stringify({
      idea: { postid: "8888888888888888888", title: "重复", posted_at: nowIso },
    }),
  );
  assert.equal(dupRes.status, 409);

  // Player favorites the game
  assert.equal(
    (
      await request("/api/me/favorites/8888888888888888888", player.cookie, "PUT", {
        Origin: local,
        "X-Expected-User-Id": player.user.id,
      })
    ).status,
    204,
  );

  // Search by exact postid and by keyword in admin games API
  const byId = await (
    await request("/api/admin/games?q=8888888888888888888", admin.cookie, "GET", {
      "X-Expected-User-Id": admin.user.id,
    })
  ).json();
  assert.equal(byId.games.length, 1);
  assert.equal(byId.games[0].favorites_count, 1);

  // Dynamic stats reflect catalog, users, favorites, and daily series
  const stats1 = await (
    await request("/api/admin/stats", admin.cookie, "GET", { "X-Expected-User-Id": admin.user.id })
  ).json();
  assert.equal(stats1.catalog.total, 1);
  assert.equal(stats1.catalog.playable_count, 1);
  assert.equal(stats1.catalog.repo_count, 1);
  assert.equal(stats1.catalog.added_7d, 1);
  assert.equal(stats1.engagement.total_favorites, 1);
  assert.equal(stats1.top_favorited_games[0].postid, "8888888888888888888");
  assert.equal(stats1.daily_games.length, 14);
  assert.equal(stats1.daily_users.length, 14);

  // 2. Edit the game via PUT /api/admin/games/:postid (change title, game_type, tools, remove repo_url)
  const editRes = await request(
    "/api/admin/games/8888888888888888888",
    admin.cookie,
    "PUT",
    headers,
    JSON.stringify({
      title: "星际飞船指挥官",
      who: "@spacedev",
      game_type: "策略",
      platform: "browser",
      models: ["Claude Opus 5.6"],
      tools: ["Godot"],
      play_url: "https://example.org/play-space",
      repo_url: null,
      highlight: "太空舰队即时战术",
    }),
  );
  assert.equal(editRes.status, 200);
  const edited = (await editRes.json()).game;
  assert.equal(edited.title, "星际飞船指挥官");
  assert.equal(edited.prompt, "  让猫咪同时出现在两个房间。\n");
  for (const key of ["source_lang", "evidence", "hype_note"]) assert.equal(key in edited, false);
  assert.equal(edited.favorites_count, 1);

  // Verify public search FTS5 & facets & daily_tags updated cleanly without stale tokens or double-counting
  const oldSearch = await (await request("/ideas?q=猫咪&fresh=1")).json();
  assert.equal(oldSearch.ideas.length, 0);
  const newSearch = await (await request("/ideas?q=飞船&fresh=1")).json();
  assert.equal(newSearch.ideas.length, 1);
  assert.equal(newSearch.ideas[0].title, "星际飞船指挥官");

  const facetsAfterEdit = db.prepare("SELECT kind, value, count FROM facets ORDER BY kind, value").all();
  assert.deepEqual(
    facetsAfterEdit.map((r) => [r.kind, r.value, r.count]),
    [
      ["game_type", "策略", 1],
      ["has", "play", 1],
      ["has", "prompt", 1],
      ["model", "claude opus 5.6", 1],
      ["platform", "browser", 1],
      ["tool", "godot", 1],
    ],
  );
  const dailyTagsAfterEdit = db.prepare("SELECT kind, value, count FROM daily_tags ORDER BY kind, value").all();
  assert.deepEqual(
    dailyTagsAfterEdit.map((r) => [r.kind, r.value, r.count]),
    [
      ["game_type", "策略", 1],
      ["model", "claude opus 5.6", 1],
      ["platform", "browser", 1],
      ["tool", "godot", 1],
    ],
  );

  // 3. Delete the game via DELETE /api/admin/games/:postid
  const delRes = await request("/api/admin/games/8888888888888888888", admin.cookie, "DELETE", headers);
  assert.equal(delRes.status, 204);

  assert.equal(db.prepare("SELECT total FROM catalog WHERE id=1").get().total, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM ideas").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM tags").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM facets").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM daily_totals").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM daily_tags").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM favorites").get().n, 0);
  assert.equal((await (await request("/ideas?q=飞船&fresh=1")).json()).ideas.length, 0);
});

test("analytics checks the current admin before serving even a warm report", async (t) => {
  const path = "/api/admin/analytics?report=quota";
  let queries = 0;
  const { request, loginAs, db } = setupFull(t, {
    AUTH_ORIGIN: "https://www.gameidea.net",
    GOOGLE_CLIENT_ID: "131644205769-test.apps.googleusercontent.com",
    ANALYTICS_SQL: {
      async query({ query }) {
        queries++;
        return { data: [query.includes("workersInvocations")
          ? { requests: 12, site: 3 } : { samples: 1, reads: 42, writes: 0 }] };
      },
    },
  });
  const previous = globalThis.caches;
  const entries = new Map();
  let lookups = 0;
  globalThis.caches = { open: async () => ({
    match(key) { lookups++; return entries.get(key.url)?.clone(); },
    put(key, res) { entries.set(key.url, res); },
  }) };
  t.after(() => { globalThis.caches = previous; });

  const member = await loginAs("member", "member@example.org");
  const admin = await loginAs("admin", "boss@example.org");
  const changes = () => db.prepare("SELECT total_changes() AS n").get().n;
  const before = changes();
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, member.cookie)).status, 403);
  assert.equal(lookups, 0);
  const response = await request(path, admin.cookie);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal((await response.json()).workers.used, 12);
  assert.equal((await request(path, admin.cookie)).status, 200);
  assert.equal(queries, 2);
  assert.equal(entries.size, 1);
  const [[key, cached]] = entries;
  assert.ok(!key.includes(admin.user.id) && !key.includes("/api/admin/analytics"));
  assert.match(cached.headers.get("cache-control"), /max-age=30\b/);
  assert.doesNotMatch(await cached.text(), /example.org|session|cookie/i);
  const warmLookups = lookups;
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, member.cookie)).status, 403);
  const headers = { Origin: "https://www.gameidea.net", "X-Expected-User-Id": admin.user.id };
  assert.equal((await request(path, admin.cookie, "GET", { "X-Expected-User-Id": member.user.id })).status, 409);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal((await request(path, admin.cookie, method, headers)).status, 405);
  }
  for (const query of ["", "report=other", "report=quota&range=today", "report=quota&report=quota",
    "report=traffic&range=90d", "report=traffic&range=7d&range=30d", "report=traffic&range=",
    "report=quota&sql=SELECT", "report=traffic&account=1", "report=traffic&host=x", "report=quota&fresh=1"]) {
    assert.equal((await request("/api/admin/analytics?" + query, admin.cookie)).status, 400, query);
  }
  assert.equal(lookups, warmLookups);
  assert.equal(queries, 2);
  assert.equal(changes(), before);
});

test("admin import history is private, newest first, and paginated with totals", async t => {
  const { db, request, loginAs } = setupFull(t);
  const path = "/api/admin/imports";
  assert.equal((await request(path)).status, 401);
  const player = await loginAs("sub-player", "player@example.org");
  assert.equal((await request(path, player.cookie)).status, 403);
  const admin = await loginAs("sub-boss", "boss@example.org");
  assert.equal((await request(path, admin.cookie, "GET", { "X-Expected-User-Id": "other" })).status, 409);
  assert.equal((await request(path + "?limit=999", admin.cookie)).status, 400);
  db.exec(readFileSync("migrations/0010_import_batches.sql", "utf8"));
  assert.deepEqual((await (await request(path, admin.cookie)).json()).batches, []);
  db.exec(`INSERT INTO import_batches(timestamp,received,added,updated,skipped,details) VALUES
    ('2027-01-01T00:00:00Z',1,1,0,0,'{}'),
    ('2027-01-01T02:00:00Z',4,2,1,1,'{"updated_postids":["1"],"updated_fields":[["prompt"]],"skipped_postids":["2"]}')`);
  const response = await request(path + "?limit=1", admin.cookie);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const page = await response.json();
  assert.deepEqual(page.summary, { batches: 2, received: 5, added: 3, updated: 1, skipped: 1 });
  assert.equal(page.batches.length, 1);
  assert.equal(page.batches[0].added, 2);
  assert.deepEqual(page.batches[0].details.updated_postids, ["1"]);
  const next = await (await request(path + "?limit=1&offset=1", admin.cookie)).json();
  assert.equal(next.batches[0].added, 1);
});
