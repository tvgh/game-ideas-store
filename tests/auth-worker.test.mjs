import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Miniflare } from "miniflare";
import { build } from "vite";

// Exercise workerd's own fetch and crypto implementations. Only Google is simulated.
test("workerd exchanges the code, fetches JWKS and persists a D1 session without following redirects", async (t) => {
  const { output } = await build({
    configFile: false, envFile: false, publicDir: false, logLevel: "error",
    ssr: { noExternal: true }, build: { ssr: "worker/index.ts", write: false },
  });
  const origin = "http://localhost:8788";
  const client = "958225302161-test.apps.googleusercontent.com";
  const keys = await generateKeyPair("RS256");
  const tokenUrl = "https://oauth2.googleapis.com/token";
  const jwksUrl = "https://www.googleapis.com/oauth2/v3/certs";
  const picture = "https://lh3.googleusercontent.com/a/example=s96-c";
  const calls = [];
  let nonce;
  let redirect;
  async function google(request) {
    calls.push(request.url);
    if (request.url === redirect) return Response.redirect("https://invalid.example/", 307);
    if (request.url === jwksUrl) {
      return Response.json({ keys: [{ ...await exportJWK(keys.publicKey), kid: "test" }] });
    }
    if (request.url !== tokenUrl) return new Response(null, { status: 404 });
    const id_token = await new SignJWT({ sub: "test", nonce, aud: client, iss: "https://accounts.google.com", picture })
      .setProtectedHeader({ alg: "RS256", kid: "test" }).setExpirationTime("5m").sign(keys.privateKey);
    return Response.json({ id_token });
  }
  const runtime = new Miniflare({
    logRequests: false, cf: {},
    workers: [{
      config: {
        name: "auth-test", compatibilityDate: "2026-12-01",
        manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: output[0].code } } },
        env: {
          AUTH_ORIGIN: { type: "text", value: origin },
          GOOGLE_CLIENT_ID: { type: "text", value: client },
          GOOGLE_CLIENT_SECRET: { type: "text", value: "fixture" },
          DB: { type: "d1", id: "auth-test" },
          AUTH_PUBLIC_LIMITER: { type: "rate-limit", namespace: "1", simple: { limit: 30, period: 60 } },
          AUTH_CALLBACK_LIMITER: { type: "rate-limit", namespace: "2", simple: { limit: 60, period: 60 } },
        },
      },
      dev: { outboundService: { type: "fetcher", handler: google } },
    }],
  });
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database("DB");
  const schema = ["0004_auth", "0005_favorites", "0006_session_avatar", "0007_user_roles"]
    .map(name => readFileSync(`migrations/${name}.sql`, "utf8")).join("\n");
  await db.exec(schema.replace(/--.*/g, "").replace(/\s+/g, " ").replaceAll(";", ";\n").trim());
  async function login() {
    const start = await runtime.dispatchFetch(origin + "/api/auth/google/start", { redirect: "manual" });
    assert.equal(start.status, 302);
    const params = new URL(start.headers.get("location")).searchParams;
    nonce = params.get("nonce");
    const cookie = start.headers.get("set-cookie").split(";")[0];
    return runtime.dispatchFetch(params.get("redirect_uri") + "?code=fixture&state=" + params.get("state"),
      { redirect: "manual", headers: { cookie } });
  }
  const result = await login();
  assert.deepEqual(calls, [tokenUrl, jwksUrl]);
  assert.equal(result.headers.get("location"), "/#auth=ok");
  const cookie = result.headers.getSetCookie().find(s => s.startsWith("__Host-kwj_session=")).split(";")[0];
  const me = await runtime.dispatchFetch(origin + "/api/auth/me", { headers: { cookie } });
  const { user } = await me.json();
  assert.ok(user.id);
  assert.equal(user.role, "free_user");
  assert.equal(user.avatar_url, picture);
  for (redirect of [tokenUrl, jwksUrl]) {
    calls.length = 0;
    assert.equal((await login()).headers.get("location"), "/#auth=failed");
    assert.deepEqual(calls, redirect === tokenUrl ? [tokenUrl] : [tokenUrl, jwksUrl]);
  }
});
