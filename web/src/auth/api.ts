import { parseSearch, stringifySearch, validateSearch } from "../lib/catalog-search.ts";
import type { Idea } from "../lib/ideas";

const primary = "https://www.gameidea.net";

export function authOrigin(native: boolean, origin: string) {
  if (native) return null;
  switch (origin) {
    case primary:
    case "http://localhost:8788":
      return origin;
    case "https://ke-wan-ji.yiche.workers.dev":
    case "https://ke-wan-ji.onrender.com":
      return primary;
    default:
      return null;
  }
}

export function loginLink(origin: string, search: string) {
  const url = new URL("/api/auth/google/start", origin);
  url.searchParams.set("return_to", "/" + stringifySearch(validateSearch(parseSearch(search))));
  return url.href;
}

export function readAuthResult(location: Location, history: History) {
  const { hash, pathname, search } = location;
  if (hash !== "#auth=ok" && hash !== "#auth=failed" && hash !== "#auth=cancelled") return null;
  history.replaceState(history.state, "", pathname + search);
  return hash;
}

export type UserRole = "free_user" | "paid_user" | "admin";

export const ROLE_LABEL: Record<UserRole, string> = {
  free_user: "free user",
  paid_user: "paid user",
  admin: "admin",
};

export type Session = {
  user: { id: string; email: string | null; role: UserRole; name?: string; avatar_url?: string };
  expires_at: number;
} | { user: null; expires_at: null };

export async function apiRequest(
  path: string, method: string, signal?: AbortSignal, user?: string, body?: string,
  extraHeaders?: Record<string, string>,
) {
  const timeout = AbortSignal.timeout(10_000);
  const res = await fetch("/api/" + path, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: user ? { ...extraHeaders, "X-Expected-User-Id": user, ...(body ? { "Content-Type": "application/json" } : {}) } : {},
    body,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (res.status === 401 || res.status === 409 ||
      (res.status === 403 && method === "GET" && path.startsWith("admin/"))) {
    throw new AccountChanged("登录状态已变化，请重试");
  }
  if (!res.ok) {
    let detail = "";
    if (res.headers.get("content-type")?.includes("application/json")) {
      const payload = await res.json().catch(() => null);
      if (typeof payload?.detail === "string") detail = payload.detail;
    }
    throw new Error(detail || "请求失败，请重试");
  }
  return res;
}

export async function getSession(signal: AbortSignal): Promise<Session> {
  const response = await apiRequest("auth/me", "GET", signal);
  return response.json();
}

export async function logout() {
  await apiRequest("auth/logout", "POST");
}

export class AccountChanged extends Error {}

export async function favoriteIds(user: string, signal: AbortSignal): Promise<string[]> {
  const res = await apiRequest("me/favorites", "GET", signal, user);
  return (await res.json()).ids;
}

export async function favoriteGames(user: string, offset: number, signal: AbortSignal): Promise<Idea[]> {
  const res = await apiRequest("me/favorites?offset=" + offset, "GET", signal, user);
  return (await res.json()).ideas;
}

export async function setFavorite(user: string, id: string, save: boolean) {
  await apiRequest("me/favorites/" + id, save ? "PUT" : "DELETE", undefined, user);
}

export async function saveName(user: string, name: string) {
  await apiRequest("me/name", "PUT", undefined, user, JSON.stringify({ name }));
}
