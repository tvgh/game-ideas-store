import { createLocalJWKSet, errors, jwtVerify, type JSONWebKeySet } from "jose";

export type GoogleConfig = {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
};
export type GoogleFlow = {
  return_to: string;
  redirect_uri: string;
  code_verifier: string;
  nonce: string;
};

export function authorizationUrl(clientId: string, redirect: string, state: string, nonce: string, challenge: string) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId, redirect_uri: redirect, response_type: "code", scope: "openid email profile",
    state, nonce, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account",
  }).toString();
  return url.href;
}

// Cache only parsed public keys across requests. Workers cannot share in-flight fetches.
let keys: ReturnType<typeof createLocalJWKSet> | undefined;
let expiresAt = 0;
let refreshAfter = 0;

async function loadKeys() {
  refreshAfter = Date.now() + 30_000;
  const res = await fetch("https://www.googleapis.com/oauth2/v3/certs", {
    redirect: "manual", signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error("JWKS unavailable");
  const policy = res.headers.get("cache-control") ?? "";
  const maxAge = Number(policy.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1] ?? 0);
  const ttl = /no-store|no-cache/i.test(policy) ? 0 : Math.max(0, maxAge - Number(res.headers.get("age")));
  keys = createLocalJWKSet(await res.json<JSONWebKeySet>());
  expiresAt = Date.now() + ttl * 1000;
  return keys;
}

function googleAvatar(picture: unknown) {
  if (typeof picture !== "string" || picture.length > 2048) return null;
  try {
    const url = new URL(picture);
    if (url.protocol !== "https:" || url.username || url.password || !/^lh\d+\.googleusercontent\.com$/.test(url.host)) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

export async function exchangeCode(config: GoogleConfig, flow: GoogleFlow, code: string) {
  // workerd supports manual here. Reject 3xx via res.ok without forwarding the secret.
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code, client_id: config.GOOGLE_CLIENT_ID, client_secret: config.GOOGLE_CLIENT_SECRET,
      grant_type: "authorization_code", redirect_uri: flow.redirect_uri, code_verifier: flow.code_verifier,
    }),
  });
  if (!res.ok) throw new Error("Exchange failed");
  const { id_token, error } = await res.json<{ id_token?: unknown; error?: unknown }>();
  if (typeof id_token !== "string" || error !== undefined) throw new Error("Invalid token response");

  const { payload } = await jwtVerify(id_token, async (header, token) => {
    if (!header.kid) throw new Error("Missing key id");
    const resolve = keys && Date.now() < expiresAt ? keys : await loadKeys();
    try {
      return await resolve(header, token);
    } catch (err) {
      if (!(err instanceof errors.JWKSNoMatchingKey) || Date.now() < refreshAfter) throw err;
      return (await loadKeys())(header, token);
    }
  }, {
    algorithms: ["RS256"],
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience: config.GOOGLE_CLIENT_ID,
    requiredClaims: ["exp", "nonce", "sub"],
  });
  if ((payload.azp !== undefined && payload.azp !== config.GOOGLE_CLIENT_ID) ||
      payload.nonce !== flow.nonce || typeof payload.sub !== "string" || !payload.sub.trim()) {
    throw new Error("Invalid identity");
  }
  const email = payload.email_verified === true && typeof payload.email === "string" && payload.email.trim()
    ? payload.email : null;
  return { sub: payload.sub, email, avatar: googleAvatar(payload.picture) };
}
