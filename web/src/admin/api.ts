import type { QuotaReport, TrafficRange, TrafficReport } from "./analytics-types";
import { apiRequest, type UserRole } from "../auth/api";
import type { Idea } from "../lib/ideas";

export type AdminUserItem = {
  id: string;
  email: string | null;
  name?: string;
  role: UserRole;
  configured_admin: boolean;
  created_at: number;
  updated_at: number;
  favorites_count: number;
  active_sessions: number;
  last_login_at: number | null;
  avatar_url?: string;
};

export type AdminUsersResponse = {
  total: number;
  offset: number;
  limit: number;
  summary: {
    total: number;
    by_role: Record<UserRole, number>;
    default_role: UserRole;
    configured_admins: number;
  };
  users: AdminUserItem[];
};

export type AdminGameItem = Idea & {
  favorites_count: number;
};

export type AdminGamesResponse = {
  total: number;
  last_updated: string | null;
  offset: number;
  limit: number;
  has_more: boolean;
  facets: { kind: string; key: string; label: string; count: number }[];
  games: AdminGameItem[];
};

export type AdminStatsResponse = {
  generated_at: string;
  catalog: {
    total: number;
    last_updated: string | null;
    last_generated_at: string | null;
    playable_count: number;
    repo_count: number;
    added_7d: number;
    added_30d: number;
  };
  users: {
    total: number;
    by_role: Record<UserRole, number>;
    new_7d: number;
    new_30d: number;
    active_sessions: number;
    active_users: number;
  };
  engagement: {
    total_favorites: number;
    users_with_favorites: number;
    favorites_7d: number;
  };
  daily_games: { date: string; count: number }[];
  daily_users: { date: string; count: number }[];
  top_favorited_games: {
    postid: string;
    title: string;
    who: string;
    game_type: string;
    platform: string;
    favorites_count: number;
  }[];
  facets_top: Record<"game_type" | "platform" | "model" | "tool", { key: string; label: string; count: number }[]>;
  recent_activity: {
    recent_users: { id: string; email: string | null; name?: string; role: UserRole; created_at: number }[];
    recent_favorites: { postid: string; game_title: string; user_label: string; created_at: number }[];
    recent_games: {
      postid: string;
      title: string;
      who: string;
      game_type: string;
      platform: string;
      posted_at: string;
    }[];
  };
};

export async function fetchAdminStats(user: string, signal: AbortSignal): Promise<AdminStatsResponse> {
  const res = await apiRequest("admin/stats", "GET", signal, user);
  return res.json();
}

export async function fetchAdminUsers(
  user: string,
  params: { q?: string; role?: UserRole | ""; offset: number; limit?: number },
  signal: AbortSignal,
): Promise<AdminUsersResponse> {
  const query = new URLSearchParams();
  query.set("offset", String(params.offset));
  query.set("limit", String(params.limit ?? 20));
  if (params.q?.trim()) query.set("q", params.q.trim());
  if (params.role) query.set("role", params.role);
  const res = await apiRequest("admin/users?" + query.toString(), "GET", signal, user);
  return res.json();
}

export async function changeAdminUserRole(
  user: string,
  targetId: string,
  role: UserRole,
): Promise<{ id: string; role: UserRole }> {
  const res = await apiRequest(
    `admin/users/${encodeURIComponent(targetId)}/role`,
    "PATCH",
    undefined,
    user,
    JSON.stringify({ role }),
  );
  return res.json();
}

export async function revokeAdminUserSessions(
  user: string,
  targetId: string,
): Promise<{ id: string; revoked: number }> {
  const res = await apiRequest(
    `admin/users/${encodeURIComponent(targetId)}/sessions`,
    "DELETE",
    undefined,
    user,
  );
  return res.json();
}

export async function deleteAdminUser(user: string, targetId: string): Promise<void> {
  await apiRequest(`admin/users/${encodeURIComponent(targetId)}`, "DELETE", undefined, user);
}

export async function fetchAdminGames(
  user: string,
  params: { q?: string; game_type?: string; platform?: string; sort?: "oldest" | ""; offset: number; limit?: number },
  signal: AbortSignal,
): Promise<AdminGamesResponse> {
  const query = new URLSearchParams();
  query.set("offset", String(params.offset));
  query.set("limit", String(params.limit ?? 20));
  if (params.q?.trim()) query.set("q", params.q.trim());
  if (params.game_type) query.set("game_type", params.game_type);
  if (params.platform) query.set("platform", params.platform);
  if (params.sort === "oldest") query.set("sort", "oldest");
  const res = await apiRequest("admin/games?" + query.toString(), "GET", signal, user);
  return res.json();
}

export type AdminGameInput = {
  postid: string;
  title: string;
  game_type?: string;
  who?: string;
  platform?: string;
  source_lang?: string;
  evidence?: string;
  posted_at?: string;
  models?: string[];
  tools?: string[];
  play_url?: string | null;
  repo_url?: string | null;
  post_url?: string | null;
  media_url?: string | null;
  highlight?: string;
  llm?: string;
  hype_note?: string | null;
};

export async function createAdminGame(
  user: string,
  input: AdminGameInput,
): Promise<{ game: AdminGameItem }> {
  const res = await apiRequest("admin/games", "POST", undefined, user, JSON.stringify({ idea: input }));
  return res.json();
}

export async function updateAdminGame(
  user: string,
  postid: string,
  input: Omit<AdminGameInput, "postid">,
): Promise<{ game: AdminGameItem }> {
  const res = await apiRequest(
    `admin/games/${encodeURIComponent(postid)}`,
    "PUT",
    undefined,
    user,
    JSON.stringify(input),
  );
  return res.json();
}

export async function deleteAdminGame(user: string, postid: string): Promise<void> {
  await apiRequest(`admin/games/${encodeURIComponent(postid)}`, "DELETE", undefined, user);
}

export async function fetchAnalytics(
  user: string, range: TrafficRange | "quota", signal: AbortSignal, manual: boolean,
): Promise<TrafficReport | QuotaReport> {
  const query = range === "quota" ? "report=quota" : "report=traffic&range=" + range;
  const res = await apiRequest("admin/analytics?" + query, "GET", signal, user, undefined,
    manual ? { "X-Analytics-Refresh": "1" } : undefined);
  return res.json();
}

type ImportCounts = { received: number; added: number; skipped: number; updated: number };
export type ImportBatch = ImportCounts & {
  id: number;
  timestamp: string;
  details: {
    added_postids: string[];
    updated_postids: string[];
    skipped_postids: string[];
    updated_fields: string[][];
  };
};

export async function fetchAdminImports(user: string, offset: number, limit: number, signal: AbortSignal): Promise<{
  summary: ImportCounts & { batches: number };
  batches: ImportBatch[];
}> {
  const res = await apiRequest(`admin/imports?offset=${offset}&limit=${limit}`, "GET", signal, user);
  return res.json();
}
