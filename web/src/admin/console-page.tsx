import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { format, parseISO } from "date-fns";
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Blocks,
  ChartLine,
  ChevronLeft,
  ChevronRight,
  CodeXml,
  CreditCard,
  Database,
  Eye,
  FileCheck2,
  Gamepad2,
  HardDrive,
  Lock,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SquareTerminal,
  Star,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { ImportsModule } from "./imports";
import { AnalyticsModule } from "./analytics";
import { Account, ConsoleButton, RoleBadge, type Auth } from "../auth/account";
import { AccountChanged, ROLE_LABEL, type UserRole } from "../auth/api";
import { canonModel, gameType, named, PLATFORM_LABEL, type Idea } from "../lib/ideas";
import {
  changeAdminUserRole,
  createAdminGame,
  deleteAdminGame,
  deleteAdminUser,
  fetchAdminGames,
  fetchAdminStats,
  fetchAdminUsers,
  revokeAdminUserSessions,
  updateAdminGame,
  type AdminGameInput,
  type AdminGameItem,
} from "./api";

type ConsoleTab = "users" | "games" | "imports" | "stats" | "analytics" | "more";

const CONSOLE_TABS: { id: ConsoleTab; label: string; badge?: string; Icon: typeof Users }[] = [
  { id: "users", label: "注册用户管理", Icon: Users },
  { id: "games", label: "游戏管理", Icon: Gamepad2 },
  { id: "imports", label: "游戏入库统计", Icon: Database },
  { id: "stats", label: "网站动态统计", Icon: BarChart3 },
  { id: "analytics", label: "访问分析", Icon: ChartLine },
  { id: "more", label: "更多模块", badge: "添加中", Icon: Blocks },
];

const ALL_ROLES: UserRole[] = ["free_user", "paid_user", "admin"];

function formatEpoch(ms: number | null | undefined): string {
  if (!ms) return "—";
  try {
    return format(new Date(ms), "yyyy-MM-dd HH:mm");
  } catch {
    return "—";
  }
}

function formatIso(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return format(parseISO(iso), "yyyy-MM-dd HH:mm");
  } catch {
    return iso;
  }
}

function DailyBarChart({
  title,
  subtitle,
  series,
  accentClass,
}: {
  title: string;
  subtitle: string;
  series: { date: string; count: number }[];
  accentClass: string;
}) {
  const max = Math.max(...series.map((item) => item.count), 1);
  const sum = series.reduce((acc, item) => acc + item.count, 0);
  return (
    <section className="border-4 border-black bg-white p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b-2 border-black pb-2.5">
        <div>
          <h3 className="text-lg font-black">{title}</h3>
          <p className="text-xs font-semibold text-muted">{subtitle}</p>
        </div>
        <span className="border-2 border-black bg-inset px-2 py-0.5 text-xs font-black tabular-nums">
          近 14 天合计 {sum.toLocaleString("zh-CN")}
        </span>
      </div>
      <div className="mt-4 grid grid-cols-14 items-end gap-1.5 pt-2" role="list" aria-label={title}>
        {series.map((point) => {
          const heightPct = point.count > 0 ? Math.max(10, Math.round((point.count / max) * 100)) : 3;
          const shortDate = point.date.slice(5);
          return (
            <div
              key={point.date}
              role="listitem"
              title={`${point.date}: ${point.count}`}
              className="flex flex-col items-center gap-1"
            >
              <span className="text-[10px] font-black tabular-nums text-muted">
                {point.count > 0 ? point.count : ""}
              </span>
              <div className="flex h-28 w-full items-end border border-black/25 bg-inset p-0.5">
                <div
                  className={"w-full transition-all " + (point.count > 0 ? accentClass : "bg-black/15")}
                  style={{ height: `${heightPct}%` }}
                />
              </div>
              <span className="text-[10px] font-bold tabular-nums text-muted max-sm:rotate-[-35deg]">
                {shortDate}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function UsersModule({ auth }: { auth: Auth }) {
  const adminId = auth.user!.id;
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [roleFilter, setRoleFilter] = useState<UserRole | "">("");
  const [page, setPage] = useState(0);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const pageSize = 20;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPage(0);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const usersQuery = useQuery({
    queryKey: ["admin", "users", adminId, debouncedQ, roleFilter, page],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      fetchAdminUsers(adminId, { q: debouncedQ, role: roleFilter, offset: page * pageSize, limit: pageSize }, signal),
  });

  useEffect(() => {
    if (usersQuery.error instanceof AccountChanged) void auth.retry();
  }, [usersQuery.error, auth]);

  const invalidateUsersAndStats = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
      queryClient.invalidateQueries({ queryKey: ["admin", "stats"] }),
    ]);
  };

  const roleMutation = useMutation({
    mutationFn: ({ targetId, role }: { targetId: string; role: UserRole }) =>
      changeAdminUserRole(adminId, targetId, role),
    onSuccess: async (res) => {
      setBanner({ tone: "ok", text: `已将用户角色更新为 ${ROLE_LABEL[res.role]}` });
      await invalidateUsersAndStats();
    },
    onError: (err) => {
      if (err instanceof AccountChanged) void auth.retry();
      setBanner({ tone: "err", text: err instanceof Error ? err.message : "角色修改失败" });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (targetId: string) => revokeAdminUserSessions(adminId, targetId),
    onSuccess: async (res) => {
      setBanner({ tone: "ok", text: `已下线该用户的 ${res.revoked} 个登录会话` });
      await invalidateUsersAndStats();
    },
    onError: (err) => {
      if (err instanceof AccountChanged) void auth.retry();
      setBanner({ tone: "err", text: err instanceof Error ? err.message : "下线会话失败" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (targetId: string) => deleteAdminUser(adminId, targetId),
    onSuccess: async () => {
      setConfirmDeleteId(null);
      setBanner({ tone: "ok", text: "已删除该用户及其关联会话与收藏记录" });
      await invalidateUsersAndStats();
    },
    onError: (err) => {
      if (err instanceof AccountChanged) void auth.retry();
      setBanner({ tone: "err", text: err instanceof Error ? err.message : "删除用户失败" });
    },
  });

  const summary = usersQuery.data?.summary;
  const totalPages = Math.max(1, Math.ceil((usersQuery.data?.total ?? 0) / pageSize));

  return (
    <div className="space-y-5">
      <div className="border-4 border-black bg-white p-4 shadow-card sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-black pb-3.5">
          <div>
            <h2 className="text-xl font-black sm:text-2xl">注册用户管理</h2>
            <p className="mt-1 text-xs font-semibold text-muted">
              默认注册角色：<strong lang="en">{ROLE_LABEL[summary?.default_role ?? "free_user"]}</strong> ·
              付费升级角色：<strong lang="en">paid user</strong> ·
              配置文件（<code className="bg-inset px-1">roles.json</code>）预设管理员：
              <strong className="ml-0.5 tabular-nums">{summary?.configured_admins ?? 0}</strong> 项
            </p>
          </div>
          <button
            type="button"
            className="key key-small"
            disabled={usersQuery.isFetching}
            onClick={() => void usersQuery.refetch()}
          >
            <RefreshCw size={15} className={usersQuery.isFetching ? "animate-spin" : ""} />
            刷新列表
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="按角色筛选用户" className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="key key-small text-xs"
              aria-pressed={roleFilter === ""}
              onClick={() => {
                setRoleFilter("");
                setPage(0);
              }}
            >
              全部用户
              {summary && <span className="tabular-nums">({summary.total})</span>}
            </button>
            {ALL_ROLES.map((r) => (
              <button
                key={r}
                type="button"
                className="key key-small text-xs"
                aria-pressed={roleFilter === r}
                onClick={() => {
                  setRoleFilter(r);
                  setPage(0);
                }}
              >
                <span lang="en">{ROLE_LABEL[r]}</span>
                {summary && <span className="tabular-nums">({summary.by_role[r]})</span>}
              </button>
            ))}
          </div>

          <div className="flex min-w-[15rem] flex-1 items-center border-2 border-black bg-inset px-3 sm:max-w-xs">
            <Search size={16} className="shrink-0 text-muted" aria-hidden="true" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="搜索用户邮箱、昵称或ID"
              placeholder="搜索邮箱 / 昵称 / 用户 ID"
              maxLength={80}
              className="h-9 min-w-0 flex-1 px-2 text-sm font-semibold outline-none"
            />
            {searchInput && (
              <button type="button" aria-label="清空用户搜索" onClick={() => setSearchInput("")} className="p-1">
                <X size={15} />
              </button>
            )}
          </div>
        </div>

        {banner && (
          <div
            role="status"
            className={
              "mt-4 flex items-center justify-between gap-2 border-2 border-black px-3 py-2 text-xs font-bold " +
              (banner.tone === "ok" ? "bg-accent" : "bg-coral text-white")
            }
          >
            <span>{banner.text}</span>
            <button type="button" aria-label="关闭通知" onClick={() => setBanner(null)}>
              <X size={15} />
            </button>
          </div>
        )}
      </div>

      {usersQuery.isPending ? (
        <div className="border-4 border-black bg-white p-10 text-center font-bold shadow-card" role="status">
          正在加载注册用户数据…
        </div>
      ) : usersQuery.isError ? (
        <div className="border-4 border-black bg-white p-8 text-center shadow-card" role="alert">
          <p className="mb-3 font-bold">{usersQuery.error.message}</p>
          <button type="button" className="key key-dark" onClick={() => void usersQuery.refetch()}>
            重试
          </button>
        </div>
      ) : !usersQuery.data.users.length ? (
        <div className="border-4 border-black bg-white p-10 text-center font-bold text-muted shadow-card">
          暂无符合筛选条件的注册用户
        </div>
      ) : (
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="admin-users-caption"
          className="console-table-wrap border-4 border-black bg-white shadow-card"
        >
          <table className="console-table w-full text-left text-sm">
            <caption id="admin-users-caption" className="sr-only">
              注册用户列表与角色权限管理
            </caption>
            <thead>
              <tr className="border-b-2 border-black bg-inset text-xs font-black">
                <th scope="col" className="p-3">用户账号</th>
                <th scope="col" className="p-3">当前角色 / 变更</th>
                <th scope="col" className="p-3">收藏 / 会话</th>
                <th scope="col" className="p-3">注册与最近登录</th>
                <th scope="col" className="p-3 text-right">管理操作</th>
              </tr>
            </thead>
            <tbody className="divide-y-2 divide-gray-200">
              {usersQuery.data.users.map((u) => {
                const isSelf = u.id === adminId;
                const locked = u.configured_admin || isSelf;
                const confirming = confirmDeleteId === u.id;
                return (
                  <tr key={u.id} className="hover:bg-[#fffceb]/70">
                    <th scope="row" className="p-3 font-normal">
                      <div className="flex items-start gap-2.5">
                        {u.avatar_url ? (
                          <img
                            src={u.avatar_url}
                            alt=""
                            referrerPolicy="no-referrer"
                            width="34"
                            height="34"
                            className="size-8.5 shrink-0 rounded-full border border-black object-cover"
                          />
                        ) : (
                          <span className="inline-flex size-8.5 shrink-0 items-center justify-center rounded-full border border-black bg-inset text-xs font-black">
                            {(u.name || u.email || "?").slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-extrabold">{u.name || u.email || "未验证邮箱用户"}</span>
                            {isSelf && (
                              <span className="border border-black bg-accent px-1.5 py-0.2 text-[11px] font-black">
                                当前登录
                              </span>
                            )}
                            {u.configured_admin && (
                              <span
                                className="inline-flex items-center gap-0.5 border border-black bg-inset px-1.5 py-0.2 text-[11px] font-bold"
                                title="该账号在 roles.json 配置文件中指定为 admin"
                              >
                                <Lock size={11} aria-hidden="true" /> 配置文件
                              </span>
                            )}
                          </div>
                          {u.name && u.email && <p className="text-xs font-semibold text-muted">{u.email}</p>}
                          <p className="mt-0.5 font-mono text-[11px] text-muted select-all">{u.id}</p>
                        </div>
                      </div>
                    </th>
                    <td data-label="角色类型" className="p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <RoleBadge role={u.role} />
                        <select
                          aria-label={`修改 ${u.email || u.id} 的角色`}
                          value={u.role}
                          disabled={locked || roleMutation.isPending}
                          title={
                            u.configured_admin
                              ? "由 roles.json 锁定为 admin"
                              : isSelf
                                ? "不可降级当前登录账号"
                                : "切换用户角色"
                          }
                          onChange={(e) =>
                            roleMutation.mutate({ targetId: u.id, role: e.target.value as UserRole })
                          }
                          className="border-2 border-black bg-white px-2 py-1 text-xs font-bold disabled:opacity-50"
                        >
                          {ALL_ROLES.map((opt) => (
                            <option key={opt} value={opt}>
                              {ROLE_LABEL[opt]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </td>
                    <td data-label="收藏与会话" className="p-3 tabular-nums">
                      <div className="text-xs font-bold">
                        收藏 <span className="font-black">{u.favorites_count}</span> 款
                      </div>
                      <div className="mt-0.5 text-xs text-muted">
                        在线会话 <span className="font-bold text-black">{u.active_sessions}</span> 个
                      </div>
                    </td>
                    <td data-label="时间记录" className="p-3 text-xs tabular-nums">
                      <div className="font-semibold">注册：{formatEpoch(u.created_at)}</div>
                      <div className="mt-0.5 text-muted">最近登录：{formatEpoch(u.last_login_at)}</div>
                    </td>
                    <td data-label="管理操作" className="p-3 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {!isSelf && u.active_sessions > 0 && (
                          <button
                            type="button"
                            className="key key-small px-2.5 py-1 text-xs"
                            disabled={revokeMutation.isPending}
                            onClick={() => revokeMutation.mutate(u.id)}
                            title="强制下线该账号所有活跃会话"
                          >
                            <LogOut size={13} /> 下线
                          </button>
                        )}
                        {!locked && (
                          confirming ? (
                            <>
                              <button
                                type="button"
                                className="key key-small bg-coral px-2.5 py-1 text-xs text-white"
                                disabled={deleteMutation.isPending}
                                onClick={() => deleteMutation.mutate(u.id)}
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                className="key key-small px-2 py-1 text-xs"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="key key-small px-2.5 py-1 text-xs"
                              onClick={() => setConfirmDeleteId(u.id)}
                            >
                              <Trash2 size={13} /> 删除
                            </button>
                          )
                        )}
                        {locked && <span className="text-xs font-semibold text-muted">受保护</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <nav className="flex items-center justify-center gap-4 font-bold" aria-label="用户列表分页">
          <button
            type="button"
            className="key key-square"
            aria-label="上一页"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            <ChevronLeft size={18} />
          </button>
          <span className="text-sm tabular-nums">
            {page + 1} / {totalPages}
          </span>
          <button
            type="button"
            className="key key-square"
            aria-label="下一页"
            disabled={page + 1 >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            <ChevronRight size={18} />
          </button>
        </nav>
      )}
    </div>
  );
}

type GameEditorState =
  | { mode: "closed" }
  | { mode: "create" }
  | { mode: "edit"; game: AdminGameItem };

function splitCsv(raw: string): string[] {
  return raw
    .split(/[,，\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function GameEditorDialog({
  editor,
  onClose,
  onSubmit,
  isPending,
  errorText,
}: {
  editor: GameEditorState;
  onClose: () => void;
  onSubmit: (mode: "create" | "edit", data: AdminGameInput) => void;
  isPending: boolean;
  errorText: string;
}) {
  const open = editor.mode !== "closed";
  const initial = editor.mode === "edit" ? editor.game : null;

  const [postid, setPostid] = useState("");
  const [title, setTitle] = useState("");
  const [who, setWho] = useState("");
  const [typeVal, setTypeVal] = useState("");
  const [platform, setPlatform] = useState("browser");
  const [modelsText, setModelsText] = useState("");
  const [toolsText, setToolsText] = useState("");
  const [playUrl, setPlayUrl] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [postUrl, setPostUrl] = useState("");
  const [mediaUrl, setMediaUrl] = useState("");
  const [highlight, setHighlight] = useState("");
  const [llm, setLlm] = useState("");
  const [hypeNote, setHypeNote] = useState("");

  useEffect(() => {
    if (editor.mode === "edit") {
      const g = editor.game;
      setPostid(g.postid);
      setTitle(g.title ?? "");
      setWho(g.who ?? "");
      setTypeVal(gameType(g));
      setPlatform(g.platform || "browser");
      setModelsText((g.models ?? []).join(", "));
      setToolsText((g.tools ?? []).join(", "));
      setPlayUrl(g.play_url ?? "");
      setRepoUrl(g.repo_url ?? "");
      setPostUrl(g.post_url ?? "");
      setMediaUrl(g.media_url ?? "");
      setHighlight(g.highlight ?? "");
      setLlm(g.llm ?? "");
      setHypeNote(g.hype_note ?? "");
    } else if (editor.mode === "create") {
      setPostid("");
      setTitle("");
      setWho("");
      setTypeVal("");
      setPlatform("browser");
      setModelsText("");
      setToolsText("");
      setPlayUrl("");
      setRepoUrl("");
      setPostUrl("");
      setMediaUrl("");
      setHighlight("");
      setLlm("");
      setHypeNote("");
    }
  }, [editor]);

  function handlePostUrlChange(nextUrl: string) {
    setPostUrl(nextUrl);
    if (editor.mode === "create" && !postid.trim()) {
      const match = /\/status\/(\d{6,30})/.exec(nextUrl);
      if (match) setPostid(match[1]);
    }
  }

  function generatePostId() {
    const suffix = String(Math.floor(100000 + Math.random() * 900000));
    setPostid(String(Date.now()) + suffix);
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content className="modal">
          <div className="flex items-center justify-between border-b-4 bg-coral p-4 sm:px-6">
            <div>
              <Dialog.Title className="text-xl font-black">
                {editor.mode === "edit" ? "编辑游戏信息" : "新增收录游戏"}
              </Dialog.Title>
              <Dialog.Description className="text-xs font-bold">
                保存后将同步更新全文检索、分类计数与每日趋势索引
              </Dialog.Description>
            </div>
            <Dialog.Close className="key key-square" aria-label="关闭窗口">
              <X size={19} />
            </Dialog.Close>
          </div>

          <form
            className="space-y-4 p-4 text-sm sm:p-6"
            onSubmit={(e) => {
              e.preventDefault();
              if (editor.mode === "closed" || isPending) return;
              onSubmit(editor.mode, {
                postid: postid.trim(),
                title: title.trim(),
                who: who.trim(),
                game_type: typeVal.trim(),
                platform: platform.trim() || "unspecified",
                source_lang: initial ? initial.source_lang : "zh",
                evidence: playUrl.trim() && (!initial || initial.evidence !== undefined)
                  ? "playable"
                  : initial?.evidence,
                models: splitCsv(modelsText),
                tools: splitCsv(toolsText),
                play_url: playUrl.trim() || null,
                repo_url: repoUrl.trim() || null,
                post_url: postUrl.trim() || null,
                media_url: mediaUrl.trim() || null,
                highlight: highlight.trim(),
                llm: llm.trim(),
                hype_note: hypeNote.trim() || (initial?.hype_note === undefined ? undefined : null),
              });
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="admin-game-postid" className="font-extrabold">
                  帖子编号（十进制数字）*
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    id="admin-game-postid"
                    required
                    pattern="\d{1,30}"
                    readOnly={editor.mode === "edit"}
                    value={postid}
                    onChange={(e) => setPostid(e.target.value)}
                    placeholder="如 2136465732909281480"
                    className="min-w-0 flex-1 border-2 border-black bg-inset px-3 py-1.5 font-mono text-xs read-only:opacity-70"
                  />
                  {editor.mode === "create" && (
                    <button type="button" className="key key-small text-xs" onClick={generatePostId}>
                      生成编号
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="admin-game-who" className="font-extrabold">
                  作者 / 来源账号
                </label>
                <input
                  id="admin-game-who"
                  value={who}
                  maxLength={200}
                  onChange={(e) => setWho(e.target.value)}
                  placeholder="如 @creator"
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
            </div>

            <div>
              <label htmlFor="admin-game-title" className="font-extrabold">
                游戏标题 *
              </label>
              <input
                id="admin-game-title"
                required
                maxLength={512}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="输入游戏名称或一句话标题"
                className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5 font-bold"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="admin-game-type" className="font-extrabold">
                  游戏类型
                </label>
                <input
                  id="admin-game-type"
                  maxLength={80}
                  value={typeVal}
                  onChange={(e) => setTypeVal(e.target.value)}
                  placeholder="如 动作 / 模拟 / RPG / 解谜"
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
              <div>
                <label htmlFor="admin-game-platform" className="font-extrabold">
                  运行平台
                </label>
                <input
                  id="admin-game-platform"
                  maxLength={80}
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value)}
                  placeholder="browser / mobile / desktop / unspecified"
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="admin-game-models" className="font-extrabold">
                  使用模型（逗号分隔）
                </label>
                <input
                  id="admin-game-models"
                  value={modelsText}
                  onChange={(e) => setModelsText(e.target.value)}
                  placeholder="如 Gemini, Claude Opus 5.6"
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
              <div>
                <label htmlFor="admin-game-tools" className="font-extrabold">
                  制作工具（逗号分隔）
                </label>
                <input
                  id="admin-game-tools"
                  value={toolsText}
                  onChange={(e) => setToolsText(e.target.value)}
                  placeholder="如 Three.js, Godot, Cursor"
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="admin-game-play" className="font-extrabold">
                  试玩链接（play_url）
                </label>
                <input
                  id="admin-game-play"
                  type="url"
                  value={playUrl}
                  onChange={(e) => setPlayUrl(e.target.value)}
                  placeholder="https://..."
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
              <div>
                <label htmlFor="admin-game-post" className="font-extrabold">
                  原帖链接（post_url）
                </label>
                <input
                  id="admin-game-post"
                  type="url"
                  value={postUrl}
                  onChange={(e) => handlePostUrlChange(e.target.value)}
                  placeholder="https://x.com/.../status/..."
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
              <div>
                <label htmlFor="admin-game-repo" className="font-extrabold">
                  源码仓库（repo_url）
                </label>
                <input
                  id="admin-game-repo"
                  type="url"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://github.com/..."
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
              <div>
                <label htmlFor="admin-game-media" className="font-extrabold">
                  演示媒体（media_url）
                </label>
                <input
                  id="admin-game-media"
                  type="url"
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  placeholder="https://..."
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
            </div>

            <div>
              <label htmlFor="admin-game-highlight" className="font-extrabold">
                玩法亮点介绍
              </label>
              <textarea
                id="admin-game-highlight"
                rows={2}
                value={highlight}
                onChange={(e) => setHighlight(e.target.value)}
                placeholder="核心玩法与亮点概述"
                className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="admin-game-llm" className="font-extrabold">
                  AI 制作说明（llm）
                </label>
                <textarea
                  id="admin-game-llm"
                  rows={2}
                  value={llm}
                  onChange={(e) => setLlm(e.target.value)}
                  placeholder="模型协作方式或提示词说明"
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
              <div>
                <label htmlFor="admin-game-hype" className="font-extrabold">
                  夸大提示（hype_note，可选）
                </label>
                <textarea
                  id="admin-game-hype"
                  rows={2}
                  value={hypeNote}
                  onChange={(e) => setHypeNote(e.target.value)}
                  placeholder="无则留空"
                  className="mt-1 block w-full border-2 border-black bg-inset px-3 py-1.5"
                />
              </div>
            </div>

            {errorText && (
              <p role="alert" className="border-2 border-black bg-coral px-3 py-2 text-xs font-bold text-white">
                {errorText}
              </p>
            )}

            <div className="flex items-center justify-end gap-3 border-t-2 border-gray-200 pt-4">
              <button type="button" className="key" onClick={onClose} disabled={isPending}>
                取消
              </button>
              <button type="submit" className="key key-dark" disabled={isPending}>
                {isPending ? "保存中…" : editor.mode === "edit" ? "保存修改" : "确认入库"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function GamesModule({ auth, onOpen }: { auth: Auth; onOpen: (idea: Idea) => void }) {
  const adminId = auth.user!.id;
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [gameTypeFilter, setGameTypeFilter] = useState("");
  const [platformFilter, setPlatformFilter] = useState("");
  const [sort, setSort] = useState<"" | "oldest">("");
  const [page, setPage] = useState(0);
  const [editor, setEditor] = useState<GameEditorState>({ mode: "closed" });
  const [editorError, setEditorError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const pageSize = 20;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPage(0);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const gamesQuery = useQuery({
    queryKey: ["admin", "games", adminId, debouncedQ, gameTypeFilter, platformFilter, sort, page],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      fetchAdminGames(
        adminId,
        {
          q: debouncedQ,
          game_type: gameTypeFilter,
          platform: platformFilter,
          sort,
          offset: page * pageSize,
          limit: pageSize,
        },
        signal,
      ),
  });

  useEffect(() => {
    if (gamesQuery.error instanceof AccountChanged) void auth.retry();
  }, [gamesQuery.error, auth]);

  const invalidateCatalogCaches = async (postid?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin", "games"] }),
      queryClient.invalidateQueries({ queryKey: ["admin", "stats"] }),
      queryClient.invalidateQueries({ queryKey: ["ideas"] }),
      queryClient.invalidateQueries({ queryKey: ["catalog-total"] }),
      queryClient.invalidateQueries({ queryKey: ["trends"] }),
      postid ? queryClient.invalidateQueries({ queryKey: ["idea", postid] }) : Promise.resolve(),
    ]);
  };

  const saveMutation = useMutation({
    mutationFn: ({ mode, data }: { mode: "create" | "edit"; data: AdminGameInput }) =>
      mode === "create"
        ? createAdminGame(adminId, data)
        : updateAdminGame(adminId, data.postid, data),
    onSuccess: async (res, vars) => {
      setEditor({ mode: "closed" });
      setEditorError("");
      setBanner({
        tone: "ok",
        text: vars.mode === "create" ? `已新增收录《${res.game.title}》` : `已保存《${res.game.title}》的修改`,
      });
      await invalidateCatalogCaches(res.game.postid);
    },
    onError: (err) => {
      if (err instanceof AccountChanged) void auth.retry();
      setEditorError(err instanceof Error ? err.message : "保存失败，请检查输入格式");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (postid: string) => deleteAdminGame(adminId, postid),
    onSuccess: async (_, postid) => {
      setConfirmDeleteId(null);
      setBanner({ tone: "ok", text: `已删除游戏 #${postid} 并同步清理索引` });
      await invalidateCatalogCaches(postid);
    },
    onError: (err) => {
      if (err instanceof AccountChanged) void auth.retry();
      setBanner({ tone: "err", text: err instanceof Error ? err.message : "删除失败" });
    },
  });

  const typeFacets = gamesQuery.data?.facets.filter((f) => f.kind === "game_type") ?? [];
  const platformFacets = gamesQuery.data?.facets.filter((f) => f.kind === "platform") ?? [];

  return (
    <div className="space-y-5">
      <div className="border-4 border-black bg-white p-4 shadow-card sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-black pb-3.5">
          <div>
            <h2 className="text-xl font-black sm:text-2xl">游戏目录管理</h2>
            <p className="mt-1 text-xs font-semibold text-muted">
              当前全库共 <strong className="tabular-nums">{(gamesQuery.data?.total ?? 0).toLocaleString("zh-CN")}</strong> 款游戏
              {gamesQuery.data?.last_updated && ` · 最近更新 ${formatIso(gamesQuery.data.last_updated)}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="key key-small"
              disabled={gamesQuery.isFetching}
              onClick={() => void gamesQuery.refetch()}
            >
              <RefreshCw size={15} className={gamesQuery.isFetching ? "animate-spin" : ""} />
              刷新
            </button>
            <button
              type="button"
              className="key key-small key-dark"
              onClick={() => {
                setEditorError("");
                setEditor({ mode: "create" });
              }}
            >
              <Plus size={16} /> 新增游戏
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <div className="flex min-w-[14rem] flex-1 items-center border-2 border-black bg-inset px-3">
            <Search size={16} className="shrink-0 text-muted" aria-hidden="true" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="搜索游戏标题、作者或帖子编号"
              placeholder="搜索标题 / 作者 / 精确帖子编号"
              maxLength={80}
              className="h-9 min-w-0 flex-1 px-2 text-sm font-semibold outline-none"
            />
            {searchInput && (
              <button type="button" aria-label="清空游戏搜索" onClick={() => setSearchInput("")} className="p-1">
                <X size={15} />
              </button>
            )}
          </div>

          <select
            aria-label="按游戏类型筛选"
            value={gameTypeFilter}
            onChange={(e) => {
              setGameTypeFilter(e.target.value);
              setPage(0);
            }}
            className="h-9 border-2 border-black bg-white px-2.5 text-xs font-bold"
          >
            <option value="">全部类型</option>
            {typeFacets.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label} ({f.count})
              </option>
            ))}
          </select>

          <select
            aria-label="按平台筛选"
            value={platformFilter}
            onChange={(e) => {
              setPlatformFilter(e.target.value);
              setPage(0);
            }}
            className="h-9 border-2 border-black bg-white px-2.5 text-xs font-bold"
          >
            <option value="">全部平台</option>
            {platformFacets.map((f) => (
              <option key={f.key} value={f.key}>
                {named(PLATFORM_LABEL, f.label)} ({f.count})
              </option>
            ))}
          </select>

          <select
            aria-label="排序方式"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as "" | "oldest");
              setPage(0);
            }}
            className="h-9 border-2 border-black bg-white px-2.5 text-xs font-bold"
          >
            <option value="">最新收录在前</option>
            <option value="oldest">最早收录在前</option>
          </select>
        </div>

        {banner && (
          <div
            role="status"
            className={
              "mt-4 flex items-center justify-between gap-2 border-2 border-black px-3 py-2 text-xs font-bold " +
              (banner.tone === "ok" ? "bg-accent" : "bg-coral text-white")
            }
          >
            <span>{banner.text}</span>
            <button type="button" aria-label="关闭提示" onClick={() => setBanner(null)}>
              <X size={15} />
            </button>
          </div>
        )}
      </div>

      {gamesQuery.isPending ? (
        <div className="border-4 border-black bg-white p-10 text-center font-bold shadow-card" role="status">
          正在读取游戏目录…
        </div>
      ) : gamesQuery.isError ? (
        <div className="border-4 border-black bg-white p-8 text-center shadow-card" role="alert">
          <p className="mb-3 font-bold">{gamesQuery.error.message}</p>
          <button type="button" className="key key-dark" onClick={() => void gamesQuery.refetch()}>
            重试
          </button>
        </div>
      ) : !gamesQuery.data.games.length ? (
        <div className="border-4 border-black bg-white p-10 text-center font-bold text-muted shadow-card">
          没有匹配的游戏条目
        </div>
      ) : (
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="admin-games-caption"
          className="console-table-wrap border-4 border-black bg-white shadow-card"
        >
          <table className="console-table w-full text-left text-sm">
            <caption id="admin-games-caption" className="sr-only">
              收录游戏管理列表
            </caption>
            <thead>
              <tr className="border-b-2 border-black bg-inset text-xs font-black">
                <th scope="col" className="p-3">游戏名称与编号</th>
                <th scope="col" className="p-3">分类与技术栈</th>
                <th scope="col" className="p-3">资源与收藏</th>
                <th scope="col" className="p-3">发布时间</th>
                <th scope="col" className="p-3 text-right">管理操作</th>
              </tr>
            </thead>
            <tbody className="divide-y-2 divide-gray-200">
              {gamesQuery.data.games.map((g) => {
                const typeLabel = gameType(g);
                const models = [...new Set((g.models ?? []).map(canonModel))];
                const confirming = confirmDeleteId === g.postid;
                return (
                  <tr key={g.postid} className="hover:bg-[#fffceb]/70">
                    <th scope="row" className="max-w-sm p-3 font-normal">
                      <button
                        type="button"
                        onClick={() => onOpen(g)}
                        className="line-clamp-2 text-left font-extrabold hover:underline"
                      >
                        {g.title}
                      </button>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                        <span className="font-semibold">{g.who || "未注明作者"}</span>
                        <span>·</span>
                        <span className="font-mono text-[11px] select-all">#{g.postid}</span>
                      </div>
                    </th>
                    <td data-label="分类与技术栈" className="p-3">
                      <div className="flex flex-wrap gap-1">
                        {typeLabel && (
                          <span className="border border-black bg-accent px-1.5 py-0.5 text-[11px] font-black">
                            {typeLabel}
                          </span>
                        )}
                        <span className="border border-black bg-inset px-1.5 py-0.5 text-[11px] font-bold">
                          {named(PLATFORM_LABEL, g.platform)}
                        </span>
                      </div>
                      {(models.length > 0 || (g.tools?.length ?? 0) > 0) && (
                        <p className="mt-1 line-clamp-1 max-w-xs text-xs text-muted">
                          {[...models, ...(g.tools ?? [])].join(" · ")}
                        </p>
                      )}
                    </td>
                    <td data-label="资源与收藏" className="p-3">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        {g.play_url && (
                          <a
                            href={g.play_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 border border-black bg-[#b8f3c8] px-1.5 py-0.5 font-bold hover:underline"
                          >
                            试玩 <ArrowUpRight size={11} />
                          </a>
                        )}
                        {g.repo_url && (
                          <a
                            href={g.repo_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 border border-black bg-inset px-1.5 py-0.5 font-bold hover:underline"
                          >
                            <CodeXml size={11} /> 源码
                          </a>
                        )}
                        {g.post_url && (
                          <a
                            href={g.post_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 border border-black bg-white px-1.5 py-0.5 font-bold hover:underline"
                          >
                            原帖
                          </a>
                        )}
                        <span className="inline-flex items-center gap-0.5 font-bold tabular-nums text-muted">
                          <Star size={12} className="fill-accent text-black" /> {g.favorites_count}
                        </span>
                      </div>
                    </td>
                    <td data-label="发布时间" className="p-3 text-xs font-semibold tabular-nums text-muted">
                      {formatIso(g.posted_at)}
                    </td>
                    <td data-label="管理操作" className="p-3 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          className="key key-small px-2.5 py-1 text-xs"
                          onClick={() => onOpen(g)}
                        >
                          <Eye size={13} /> 预览
                        </button>
                        <button
                          type="button"
                          className="key key-small px-2.5 py-1 text-xs"
                          onClick={() => {
                            setEditorError("");
                            setEditor({ mode: "edit", game: g });
                          }}
                        >
                          <Pencil size={13} /> 编辑
                        </button>
                        {confirming ? (
                          <>
                            <button
                              type="button"
                              className="key key-small bg-coral px-2.5 py-1 text-xs text-white"
                              disabled={deleteMutation.isPending}
                              onClick={() => deleteMutation.mutate(g.postid)}
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              className="key key-small px-2 py-1 text-xs"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="key key-small px-2.5 py-1 text-xs"
                            onClick={() => setConfirmDeleteId(g.postid)}
                          >
                            <Trash2 size={13} /> 删除
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {(page > 0 || gamesQuery.data?.has_more) && (
        <nav className="flex items-center justify-center gap-4 font-bold" aria-label="游戏管理分页">
          <button
            type="button"
            className="key key-square"
            aria-label="上一页"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            <ChevronLeft size={18} />
          </button>
          <span className="text-sm tabular-nums">第 {page + 1} 页</span>
          <button
            type="button"
            className="key key-square"
            aria-label="下一页"
            disabled={!gamesQuery.data?.has_more}
            onClick={() => setPage((p) => p + 1)}
          >
            <ChevronRight size={18} />
          </button>
        </nav>
      )}

      <GameEditorDialog
        editor={editor}
        onClose={() => setEditor({ mode: "closed" })}
        isPending={saveMutation.isPending}
        errorText={editorError}
        onSubmit={(mode, data) => saveMutation.mutate({ mode, data })}
      />
    </div>
  );
}

function StatsModule({ auth, onOpenPostId }: { auth: Auth; onOpenPostId: (postid: string) => void }) {
  const adminId = auth.user!.id;
  const statsQuery = useQuery({
    queryKey: ["admin", "stats", adminId],
    queryFn: ({ signal }) => fetchAdminStats(adminId, signal),
    staleTime: 30_000,
  });

  useEffect(() => {
    if (statsQuery.error instanceof AccountChanged) void auth.retry();
  }, [statsQuery.error, auth]);

  if (statsQuery.isPending) {
    return (
      <div className="border-4 border-black bg-white p-10 text-center font-bold shadow-card" role="status">
        正在汇总全站动态统计信息…
      </div>
    );
  }
  if (statsQuery.isError) {
    return (
      <div className="border-4 border-black bg-white p-8 text-center shadow-card" role="alert">
        <p className="mb-3 font-bold">{statsQuery.error.message}</p>
        <button type="button" className="key key-dark" onClick={() => void statsQuery.refetch()}>
          重试
        </button>
      </div>
    );
  }

  const s = statsQuery.data;
  const playablePct = s.catalog.total ? ((s.catalog.playable_count / s.catalog.total) * 100).toFixed(1) : "0.0";
  const repoPct = s.catalog.total ? ((s.catalog.repo_count / s.catalog.total) * 100).toFixed(1) : "0.0";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-4 border-black bg-white p-4 shadow-card">
        <div className="flex items-center gap-2.5">
          <Activity size={20} className="shrink-0" />
          <div>
            <h2 className="text-lg font-black sm:text-xl">网站动态统计信息</h2>
            <p className="text-xs font-semibold text-muted">
              统计时间：{formatIso(s.generated_at)} · 目录最后入库：{formatIso(s.catalog.last_updated)}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="key key-small"
          disabled={statsQuery.isFetching}
          onClick={() => void statsQuery.refetch()}
        >
          <RefreshCw size={15} className={statsQuery.isFetching ? "animate-spin" : ""} />
          刷新实时数据
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <article className="border-4 border-black bg-white p-4 shadow-card">
          <p className="text-xs font-extrabold text-muted">收录游戏总量</p>
          <p className="mt-2 text-3xl font-black tabular-nums">{s.catalog.total.toLocaleString("zh-CN")}</p>
          <p className="mt-2 text-xs font-bold">
            近 7 天 <span className="border border-black bg-accent px-1 tabular-nums">+{s.catalog.added_7d}</span> ·
            近 30 天 <span className="tabular-nums">+{s.catalog.added_30d}</span>
          </p>
        </article>

        <article className="border-4 border-black bg-white p-4 shadow-card">
          <p className="text-xs font-extrabold text-muted">注册用户总数</p>
          <p className="mt-2 text-3xl font-black tabular-nums">{s.users.total.toLocaleString("zh-CN")}</p>
          <p className="mt-2 text-xs font-bold" lang="en">
            free {s.users.by_role.free_user} · paid {s.users.by_role.paid_user} · admin {s.users.by_role.admin}
          </p>
        </article>

        <article className="border-4 border-black bg-white p-4 shadow-card">
          <p className="text-xs font-extrabold text-muted">有效会话 / 活跃用户</p>
          <p className="mt-2 text-3xl font-black tabular-nums">
            {s.users.active_sessions}
            <span className="ml-1.5 text-base font-bold text-muted">/ {s.users.active_users} 人</span>
          </p>
          <p className="mt-2 text-xs font-bold">
            近 7 天新注册 <span className="border border-black bg-[#b8f3c8] px-1 tabular-nums">+{s.users.new_7d}</span> ·
            30 天 <span className="tabular-nums">+{s.users.new_30d}</span>
          </p>
        </article>

        <article className="border-4 border-black bg-white p-4 shadow-card">
          <p className="text-xs font-extrabold text-muted">全站收藏互动</p>
          <p className="mt-2 text-3xl font-black tabular-nums">{s.engagement.total_favorites.toLocaleString("zh-CN")}</p>
          <p className="mt-2 text-xs font-bold">
            {s.engagement.users_with_favorites} 位用户收藏 · 近 7 天 <span className="tabular-nums">+{s.engagement.favorites_7d}</span>
          </p>
        </article>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <DailyBarChart
          title="每日新收录游戏动态"
          subtitle="按北京时间（UTC+8）统计最近 14 天入库量"
          series={s.daily_games}
          accentClass="bg-coral"
        />
        <DailyBarChart
          title="每日新注册用户动态"
          subtitle="按北京时间（UTC+8）统计最近 14 天新增账号"
          series={s.daily_users}
          accentClass="bg-black"
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="border-4 border-black bg-white p-4 shadow-card sm:p-5">
          <h3 className="border-b-2 border-black pb-2.5 text-lg font-black">目录内容构成</h3>
          <div className="mt-4 space-y-3">
            <div>
              <div className="flex justify-between text-xs font-extrabold">
                <span>支持在线试玩（play_url）</span>
                <span className="tabular-nums">
                  {s.catalog.playable_count.toLocaleString("zh-CN")} 款 ({playablePct}%)
                </span>
              </div>
              <div className="mt-1 h-2.5 border border-black bg-inset">
                <div
                  className="trend-bar-fill h-full bg-[#b8f3c8]"
                  style={{ "--bar-width": `${playablePct}%` } as CSSProperties}
                />
              </div>
            </div>
            <div>
              <div className="flex justify-between text-xs font-extrabold">
                <span>附带开源仓库（repo_url）</span>
                <span className="tabular-nums">
                  {s.catalog.repo_count.toLocaleString("zh-CN")} 款 ({repoPct}%)
                </span>
              </div>
              <div className="mt-1 h-2.5 border border-black bg-inset">
                <div
                  className="trend-bar-fill h-full bg-accent"
                  style={{ "--bar-width": `${repoPct}%` } as CSSProperties}
                />
              </div>
            </div>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {(
              [
                ["game_type", "热门游戏类型"],
                ["model", "热门 AI 模型"],
                ["tool", "热门制作工具"],
                ["platform", "主要运行平台"],
              ] as const
            ).map(([kind, heading]) => (
              <div key={kind} className="border-2 border-black bg-inset p-3">
                <h4 className="text-xs font-black">{heading}</h4>
                <ul className="mt-2 space-y-1 text-xs">
                  {s.facets_top[kind]?.length ? (
                    s.facets_top[kind].map((item) => (
                      <li key={item.key} className="flex items-center justify-between gap-2">
                        <span className="truncate font-bold">
                          {kind === "platform" ? named(PLATFORM_LABEL, item.label) : item.label}
                        </span>
                        <span className="font-black tabular-nums">{item.count.toLocaleString("zh-CN")}</span>
                      </li>
                    ))
                  ) : (
                    <li className="text-muted">暂无数据</li>
                  )}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section className="border-4 border-black bg-white p-4 shadow-card sm:p-5">
          <h3 className="border-b-2 border-black pb-2.5 text-lg font-black">最受收藏游戏 Top 8</h3>
          {s.top_favorited_games.length ? (
            <ol className="mt-3 divide-y-2 divide-gray-200 text-sm">
              {s.top_favorited_games.map((g, idx) => (
                <li key={g.postid} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={
                        "inline-flex size-6 shrink-0 items-center justify-center text-xs font-black tabular-nums " +
                        (idx < 3 ? "border-2 border-black bg-accent" : "border border-black bg-inset")
                      }
                    >
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpenPostId(g.postid)}
                        className="block truncate text-left font-extrabold hover:underline"
                      >
                        {g.title}
                      </button>
                      <p className="truncate text-xs text-muted">
                        {[g.who || "未注明", g.game_type, named(PLATFORM_LABEL, g.platform)]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 border-2 border-black bg-inset px-2 py-0.5 text-xs font-black tabular-nums">
                    <Star size={12} className="fill-accent" /> {g.favorites_count}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-6 border-2 border-black bg-inset p-6 text-center text-xs font-bold text-muted">
              暂未产生用户收藏记录
            </p>
          )}
        </section>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <section className="border-4 border-black bg-white p-4 shadow-card">
          <h3 className="border-b-2 border-black pb-2 text-base font-black">最新注册用户</h3>
          <ul className="mt-3 divide-y divide-gray-200 text-xs">
            {s.recent_activity.recent_users.length ? (
              s.recent_activity.recent_users.map((u) => (
                <li key={u.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-extrabold">{u.name || u.email || u.id.slice(0, 8)}</p>
                    <p className="tabular-nums text-muted">{formatEpoch(u.created_at)}</p>
                  </div>
                  <RoleBadge role={u.role} />
                </li>
              ))
            ) : (
              <li className="py-4 text-center text-muted">暂无注册记录</li>
            )}
          </ul>
        </section>

        <section className="border-4 border-black bg-white p-4 shadow-card">
          <h3 className="border-b-2 border-black pb-2 text-base font-black">最新收藏动态</h3>
          <ul className="mt-3 divide-y divide-gray-200 text-xs">
            {s.recent_activity.recent_favorites.length ? (
              s.recent_activity.recent_favorites.map((f, i) => (
                <li key={`${f.postid}-${f.created_at}-${i}`} className="py-2">
                  <button
                    type="button"
                    onClick={() => onOpenPostId(f.postid)}
                    className="block max-w-full truncate text-left font-extrabold hover:underline"
                  >
                    {f.game_title}
                  </button>
                  <p className="mt-0.5 truncate text-muted">
                    {f.user_label} · <span className="tabular-nums">{formatEpoch(f.created_at)}</span>
                  </p>
                </li>
              ))
            ) : (
              <li className="py-4 text-center text-muted">暂无收藏动态</li>
            )}
          </ul>
        </section>

        <section className="border-4 border-black bg-white p-4 shadow-card">
          <h3 className="border-b-2 border-black pb-2 text-base font-black">最新入库游戏</h3>
          <ul className="mt-3 divide-y divide-gray-200 text-xs">
            {s.recent_activity.recent_games.length ? (
              s.recent_activity.recent_games.map((g) => (
                <li key={g.postid} className="py-2">
                  <button
                    type="button"
                    onClick={() => onOpenPostId(g.postid)}
                    className="block max-w-full truncate text-left font-extrabold hover:underline"
                  >
                    {g.title}
                  </button>
                  <p className="mt-0.5 truncate text-muted">
                    {g.who || "未注明"} · <span className="tabular-nums">{formatIso(g.posted_at)}</span>
                  </p>
                </li>
              ))
            ) : (
              <li className="py-4 text-center text-muted">暂无游戏记录</li>
            )}
          </ul>
        </section>
      </div>
    </div>
  );
}

function MoreModulesPanel() {
  const upcoming = [
    {
      title: "付费订阅与权益管理",
      desc: "接入支付回调与订单账单，自动将完成付费的 free user 升级为 paid user，并管理会员专属能力与有效期。",
      Icon: CreditCard,
    },
    {
      title: "玩家投稿审核中心",
      desc: "在线汇总和审核“我要上墙”提交的作品信息、试玩地址与演示素材，支持一键通过并自动入库。",
      Icon: FileCheck2,
    },
    {
      title: "媒体镜像与预算巡检",
      desc: "可视化查看 R2 存储用量、每日 A/B 类请求余量、视频转码队列与封面降级状态。",
      Icon: HardDrive,
    },
    {
      title: "系统审计日志",
      desc: "查看管理员的角色变更和游戏目录增删记录。",
      Icon: Database,
    },
  ];

  return (
    <div className="space-y-5">
      <div className="border-4 border-black bg-white p-5 shadow-card sm:p-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-xl font-black sm:text-2xl">更多模块添加中</h2>
          <span className="border-2 border-black bg-accent px-2 py-0.5 text-xs font-black">ROADMAP</span>
        </div>
        <p className="mt-2 text-sm font-semibold text-muted">
          后台管理系统采用模块化扩展架构，更多运营、商业化与运维模块正在持续迭代接入中。
        </p>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {upcoming.map(({ title, desc, Icon }) => (
            <article key={title} className="flex flex-col gap-2 border-2 border-black bg-inset p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-black">
                  <Icon size={18} aria-hidden="true" />
                  <h3>{title}</h3>
                </div>
                <span className="border border-black bg-white px-2 py-0.5 text-[11px] font-extrabold text-muted">
                  添加中…
                </span>
              </div>
              <p className="text-xs leading-relaxed font-semibold text-muted">{desc}</p>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ConsolePage({
  auth,
  onOpen,
  onOpenPostId,
}: {
  auth: Auth;
  onOpen: (idea: Idea) => void;
  onOpenPostId: (postid: string) => void;
}) {
  const [tab, setTab] = useState<ConsoleTab>("users");
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const idx = CONSOLE_TABS.findIndex((item) => item.id === tab);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % CONSOLE_TABS.length;
    else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + CONSOLE_TABS.length) % CONSOLE_TABS.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = CONSOLE_TABS.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const next = CONSOLE_TABS[nextIdx];
      setTab(next.id);
      const btn = tabRefs.current[nextIdx];
      btn?.focus();
      btn?.scrollIntoView({ block: "nearest", inline: "start" });
    }
  }

  const isAdmin = auth.user?.role === "admin";

  return (
    <>
      <header className="border-b-4 bg-coral">
        <div className="mx-auto max-w-[1248px] px-4 py-4 md:px-6">
          <nav className="flex items-center justify-between gap-2" aria-label="后台导航">
            <Link to="/" search={({ view, game, days, ...filters }) => filters} className="key">
              <ArrowLeft size={18} />
              返回游戏目录
            </Link>
            <div className="flex items-center gap-2">
              <ConsoleButton auth={auth} active />
              <Account auth={auth} />
            </div>
          </nav>

          <div className="flex flex-wrap items-end justify-between gap-4 pt-6 pb-2 md:pt-8 md:pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="flex items-center gap-2.5 text-3xl font-black md:text-4xl">
                  <SquareTerminal size={34} strokeWidth={2.4} aria-hidden="true" />
                  <span>后台控制台</span>
                </h1>
                {isAdmin && <RoleBadge role="admin" />}
              </div>
              <p className="mt-1.5 hidden text-xs font-extrabold sm:block sm:text-sm">
                注册用户管理 · 游戏管理 · 游戏入库统计 · 网站动态统计 · 访问分析
              </p>
            </div>
          </div>

          {isAdmin && (
            <div
              role="tablist"
              aria-label="后台管理功能模块"
              onKeyDown={onTabKeyDown}
              className="console-tabs -mb-4 mt-3 flex gap-2 overflow-x-auto pb-4"
            >
              {CONSOLE_TABS.map((item, index) => {
                const selected = tab === item.id;
                const Icon = item.Icon;
                return (
                  <button
                    key={item.id}
                    ref={(el) => {
                      tabRefs.current[index] = el;
                    }}
                    id={`console-tab-${item.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={(event) => {
                      setTab(item.id);
                      event.currentTarget.scrollIntoView({ block: "nearest", inline: "start" });
                    }}
                    className="console-tab key text-xs sm:text-sm"
                  >
                    <Icon size={16} aria-hidden="true" />
                    <span>{item.label}</span>
                    {item.badge && (
                      <span className="border border-current px-1 py-0.2 text-[10px] font-extrabold">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </header>

      <div className="mx-auto max-w-[1248px] px-4 pt-7 md:px-6 md:pt-9">
        {auth.loading ? (
          <div className="border-4 border-black bg-white p-12 text-center font-bold shadow-card" role="status">
            正在核验管理员身份…
          </div>
        ) : !auth.user ? (
          <div className="mx-auto max-w-lg border-4 border-black bg-white p-8 text-center shadow-card" role="status">
            <ShieldAlert size={44} className="mx-auto" />
            <h2 className="mt-4 text-2xl font-black">请先使用管理员账号登录</h2>
            <p className="mt-2 text-sm font-semibold text-muted">
              后台控制台仅对 <span lang="en">admin</span> 角色开放。
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              {auth.login && (
                <a href={auth.login} className="key key-dark">
                  Google 登录
                </a>
              )}
              <Link to="/" className="key">
                返回游戏目录
              </Link>
            </div>
          </div>
        ) : !isAdmin ? (
          <div className="mx-auto max-w-lg border-4 border-black bg-white p-8 text-center shadow-card" role="alert">
            <ShieldAlert size={44} className="mx-auto" />
            <h2 className="mt-4 text-2xl font-black">无后台访问权限</h2>
            <p className="mt-2 text-sm font-semibold text-muted">
              当前登录账号角色为 <strong lang="en">{ROLE_LABEL[auth.user.role]}</strong>，仅{" "}
              <strong lang="en">admin</strong> 角色可访问控制台。可在{" "}
              <code className="bg-inset px-1">roles.json</code> 中配置管理员邮箱或用户 ID。
            </p>
            <Link to="/" className="key key-dark mt-6">
              返回游戏目录
            </Link>
          </div>
        ) : (
          <>
            {tab === "users" && (
              <section role="tabpanel" aria-labelledby="console-tab-users">
                <UsersModule auth={auth} />
              </section>
            )}
            {tab === "games" && (
              <section role="tabpanel" aria-labelledby="console-tab-games">
                <GamesModule auth={auth} onOpen={onOpen} />
              </section>
            )}
            {tab === "imports" && (
              <section role="tabpanel" aria-labelledby="console-tab-imports">
                <ImportsModule key={auth.user.id} auth={auth} onOpen={onOpenPostId} />
              </section>
            )}
            {tab === "stats" && (
              <section role="tabpanel" aria-labelledby="console-tab-stats">
                <StatsModule auth={auth} onOpenPostId={onOpenPostId} />
              </section>
            )}
            {tab === "analytics" && (
              <section role="tabpanel" aria-labelledby="console-tab-analytics">
                <AnalyticsModule key={auth.user.id} auth={auth} />
              </section>
            )}
            {tab === "more" && (
              <section role="tabpanel" aria-labelledby="console-tab-more">
                <MoreModulesPanel />
              </section>
            )}
          </>
        )}
      </div>
    </>
  );
}
