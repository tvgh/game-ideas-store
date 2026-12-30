import rolesConfig from "../roles.json" with { type: "json" };

export const USER_ROLES = ["free_user", "paid_user", "admin"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export type RoleConfigFile = {
  default_role?: string;
  admins?: {
    emails?: string[];
    user_ids?: string[];
  };
};

export type RoleEnv = {
  ADMIN_EMAILS?: string;
  ADMIN_USER_IDS?: string;
};

export function normalizeRole(value: unknown): UserRole | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (cleaned === "free_user" || cleaned === "free") return "free_user";
  if (cleaned === "paid_user" || cleaned === "paid" || cleaned === "paid_puser") return "paid_user";
  if (cleaned === "admin") return "admin";
  return null;
}

function splitConfigList(raw: string | undefined): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  return raw
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function configuredAdminList(env?: RoleEnv, config: RoleConfigFile = rolesConfig): {
  emails: string[];
  userIds: string[];
} {
  const fileEmails = Array.isArray(config.admins?.emails) ? config.admins.emails : [];
  const fileIds = Array.isArray(config.admins?.user_ids) ? config.admins.user_ids : [];
  const emails = [
    ...new Set(
      [...fileEmails, ...splitConfigList(env?.ADMIN_EMAILS)]
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const userIds = [
    ...new Set(
      [...fileIds, ...splitConfigList(env?.ADMIN_USER_IDS)]
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
  return { emails, userIds };
}

export function defaultRegisterRole(config: RoleConfigFile = rolesConfig): UserRole {
  const parsed = normalizeRole(config.default_role);
  // Newly registered users default to free_user (never implicitly admin via default_role).
  return parsed === "paid_user" ? "paid_user" : "free_user";
}

export function isConfiguredAdmin(
  userId: string | null | undefined,
  email: string | null | undefined,
  env?: RoleEnv,
  config: RoleConfigFile = rolesConfig,
): boolean {
  const { emails, userIds } = configuredAdminList(env, config);
  if (userId && userIds.includes(userId.trim())) return true;
  if (email && emails.includes(email.trim().toLowerCase())) return true;
  return false;
}

export function resolveUserRole(
  dbRole: unknown,
  userId: string,
  email: string | null,
  env?: RoleEnv,
  config: RoleConfigFile = rolesConfig,
): UserRole {
  if (isConfiguredAdmin(userId, email, env, config)) return "admin";
  return normalizeRole(dbRole) ?? "free_user";
}
