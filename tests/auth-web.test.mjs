import assert from "node:assert/strict";
import test from "node:test";
import { authOrigin, getSession, loginLink, logout, readAuthResult } from "../web/src/auth/api.ts";
import { parseSearch, stringifySearch, validateSearch } from "../web/src/lib/catalog-search.ts";

const site = "https://www.gameidea.net";
const local = "http://localhost:8788";

test("only supported web origins can log in, mirrors return to the main catalog", () => {
  for (const origin of [site, local]) {
    assert.equal(authOrigin(false, origin), origin);
    assert.equal(authOrigin(true, origin), null);
  }
  for (const origin of ["https://ke-wan-ji.yiche.workers.dev", "https://ke-wan-ji.onrender.com"]) {
    const target = authOrigin(false, origin);
    assert.equal(target, site);
    const search = { game: "123456789012345678901234567890", view: "trends", days: 90,
      model: ["a", "b"], sort: "oldest", q: "中文 & a+b" };
    const url = new URL(loginLink(target, stringifySearch(search) + "&ignored=1"));
    assert.equal(url.origin, site);
    assert.equal(url.pathname, "/api/auth/google/start");
    assert.deepEqual([...url.searchParams.keys()], ["return_to"]);
    const back = url.searchParams.get("return_to");
    assert.ok(back.startsWith("/?"));
    assert.equal(new URL(back, site).searchParams.has("ignored"), false);
    assert.deepEqual(validateSearch(parseSearch(back.slice(1))), search);
  }
  for (const origin of ["http://127.0.0.1:8788", "https://localhost", "capacitor://localhost", site + ".example.org"]) {
    assert.equal(authOrigin(false, origin), null);
  }
});

test("auth result consumes only the three exact fragments and preserves router state", () => {
  for (const hash of ["#auth=ok", "#auth=failed", "#auth=cancelled", "#auth=ok&x", "#auth=reauth-ok", "#games", ""]) {
    const changes = [];
    const history = { state: { fromGallery: true }, replaceState: (...args) => changes.push(args) };
    const url = new URL("/?game=123" + hash, site);
    const result = readAuthResult(url, history);
    if (["#auth=ok", "#auth=failed", "#auth=cancelled"].includes(hash)) {
      assert.equal(result, hash);
      assert.deepEqual(changes, [[history.state, "", "/?game=123"]]);
    } else {
      assert.equal(result, null);
      assert.deepEqual(changes, []);
    }
  }
});

test("session requests use only same-origin cookies, distinguish outages and support cancellation", async (t) => {
  const calls = [];
  const anonymous = { user: null, expires_at: null };
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push([path, init]);
    if (calls.length === 3) return new Response(null, { status: 503 });
    return init.method === "POST" ? new Response(null, { status: 204 }) : Response.json(anonymous);
  });
  const controller = new AbortController();
  assert.deepEqual(await getSession(controller.signal), anonymous);
  controller.abort();
  assert.ok(calls[0][1].signal.aborted);
  await logout();
  await assert.rejects(() => getSession(new AbortController().signal));
  assert.deepEqual(calls.map(([path, init]) => [path, init.method]), [
    ["/api/auth/me", "GET"], ["/api/auth/logout", "POST"], ["/api/auth/me", "GET"],
  ]);
  for (const [, init] of calls) {
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
  }
});

test("my page, console page and their details survive refresh without trend-only options", () => {
  assert.deepEqual(validateSearch(parseSearch("?view=me&game=123&days=30")), { view:"me", game:"123" });
  assert.deepEqual(validateSearch(parseSearch("?view=console&game=123&days=30")), { view:"console", game:"123" });
});
