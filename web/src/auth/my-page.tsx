import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ChevronLeft, ChevronRight, LogOut, Settings, Star } from "lucide-react";
import { IdeaCard } from "../components/idea";
import type { Idea } from "../lib/ideas";
import { Account, ConsoleButton, RoleBadge, type Auth } from "./account";
import { AccountChanged, favoriteGames, saveName } from "./api";
import type { Favorites } from "./favorites";

function SettingsPanel({ auth }: { auth: Auth }) {
  const user = auth.user!;
  const [name, setName] = useState(user.name ?? "");
  const save = useMutation({
    mutationFn: () => saveName(user.id, name.trim()),
    onSuccess: async () => {
      setName(name.trim());
      await auth.retry();
    },
    onError: error => { if (error instanceof AccountChanged) void auth.retry(); },
  });
  return (
    <section className="game-card mx-auto max-w-xl gap-6" aria-label="用户设置">
      <div>
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-xl font-black">Google 账号</h2>
          <RoleBadge role={user.role} />
        </div>
        <p className="mt-2 wrap-anywhere text-muted">{user.email || "已登录"}</p>
      </div>
      <form className="space-y-3 border-y-2 py-6" onSubmit={event => {
        event.preventDefault();
        if (!save.isPending) save.mutate();
      }}>
        <label htmlFor="nickname" className="font-bold">昵称</label>
        <input id="nickname" className="mt-2 block w-full border-2 bg-inset px-3 py-2" value={name}
          disabled={save.isPending} maxLength={30} placeholder="输入昵称"
          onChange={event => { setName(event.target.value); save.reset(); }} />
        <p className="text-sm text-muted">悬停在头像上时显示。留空则显示登录邮箱。</p>
        <div className="flex items-center gap-4">
          <button className="key key-dark" disabled={save.isPending || name.trim() === (user.name ?? "")}>
            {save.isPending ? "保存中…" : "保存昵称"}
          </button>
          <span role="status" className="text-sm font-semibold">
            {save.isSuccess ? "已保存" : save.isError ? "昵称保存失败，请重试" : ""}
          </span>
        </div>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button className="key" disabled={auth.signOut.isPending}
          onClick={() => auth.signOut.mutate(undefined, { onSuccess: () => location.replace("/") })}>
          <LogOut size={17} />{auth.signOut.isPending ? "正在退出…" : "退出登录"}
        </button>
        <div className="flex gap-3 text-sm text-muted underline">
          <a href="/privacy">隐私政策</a><a href="/terms">服务条款</a>
        </div>
      </div>
      {auth.signOut.isError && <p role="alert">退出失败，请重试</p>}
    </section>
  );
}

type Props = { auth: Auth; favorites: Favorites; onOpen: (idea: Idea) => void };

function Collection({ auth, favorites, onOpen }: Props) {
  const user = auth.user!.id;
  const [page, setPage] = useState(0);
  const pages = Math.ceil(favorites.ids.size / 12);
  const current = Math.max(0, Math.min(page, pages - 1));
  const games = useQuery({
    queryKey: ["favorites", user, "games", current],
    queryFn: ({ signal }) => favoriteGames(user, current * 12, signal),
    enabled: pages > 0, gcTime: 0, retry: false,
  });
  const retry = auth.retry;
  useEffect(() => {
    if (games.error instanceof AccountChanged) void retry();
  }, [games.error, retry]);
  if (favorites.list.isError || games.isError) {
    return (
      <div role="alert" className="py-12 text-center font-semibold">
        暂时无法读取收藏
        <button className="key ml-4" onClick={() => {
          void favorites.list.refetch();
          if (pages) void games.refetch();
        }}>重试</button>
      </div>
    );
  }
  if (favorites.list.isPending || (pages > 0 && games.isPending)) {
    return <p role="status" className="py-12 text-center">正在读取收藏…</p>;
  }
  if (!pages) {
    return (
      <div className="py-14 text-center">
        <Star size={56} className="mx-auto -rotate-12 fill-accent" strokeWidth={1.8} />
        <h2 className="mt-5 text-2xl font-black">还没有收藏的游戏</h2>
        <p className="mt-2 text-muted">点击游戏卡片上的星标，就可以在这里找到它。</p>
        <Link to="/" className="key key-dark mt-6">去逛游戏目录</Link>
      </div>
    );
  }
  function turn(next: number) {
    setPage(next);
    window.scrollTo({ top: 0 });
  }
  return (
    <>
      <div className="grid gap-7 sm:grid-cols-2 lg:grid-cols-3 lg:gap-8" aria-busy={games.isFetching}>
        {games.data?.filter(idea => favorites.ids.has(idea.postid)).map(idea => (
          <IdeaCard key={idea.postid} idea={idea} onOpen={() => onOpen(idea)} fresh={false} favorites={favorites} />
        ))}
      </div>
      {pages > 1 && (
        <nav className="mt-10 flex items-center justify-center gap-5 font-bold" aria-label="收藏分页">
          <button className="key key-square" aria-label="上一页" disabled={!current} onClick={() => turn(current - 1)}>
            <ChevronLeft />
          </button>
          {current + 1} / {pages}
          <button className="key key-square" aria-label="下一页" disabled={current + 1 >= pages} onClick={() => turn(current + 1)}>
            <ChevronRight />
          </button>
        </nav>
      )}
    </>
  );
}

export function MyPage(props: Props) {
  const { auth, favorites } = props;
  const [settings, setSettings] = useState(false);
  return (
    <>
      <header className="border-b-4 bg-coral">
        <div className="mx-auto max-w-[1248px] px-4 py-4 md:px-6">
          <nav className="flex items-center justify-between gap-2" aria-label="个人导航">
            <Link to="/" search={({ view, game, days, ...filters }) => filters} className="key">
              <ArrowLeft size={18} />返回游戏目录
            </Link>
            <div className="flex items-center gap-2">
              <ConsoleButton auth={auth} />
              <Account auth={auth} />
            </div>
          </nav>
          <div className="flex flex-wrap items-end justify-between gap-5 pt-6 pb-3 md:pt-10 md:pb-5">
            <h1 className="flex items-center gap-3 text-4xl font-black md:text-5xl">
              <img src="/favicon.svg" width="48" height="38" alt="" />我的
            </h1>
            {auth.user && (
              <div className="flex gap-3">
                <button className="key" aria-pressed={!settings} onClick={() => setSettings(false)}>
                  <Star size={18} className={!settings ? "fill-accent text-accent" : ""} />
                  我的收藏{favorites.list.data && <span>{favorites.ids.size}</span>}
                </button>
                <button className="key" aria-pressed={settings} onClick={() => setSettings(true)}>
                  <Settings size={18} />用户设置
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-[1248px] px-4 pt-7 md:px-6 md:pt-10">
        {!auth.user ? (
          <p className="py-12 text-center font-semibold" role="status">
            {auth.loading ? "正在查询账号…" : auth.failed ? "账号暂时不可用，请重试" : "请使用右上角的 Google 按钮登录后查看收藏"}
          </p>
        ) : settings ? <SettingsPanel key={auth.user.id} auth={auth} /> : <Collection key={auth.user.id} {...props} />}
      </div>
    </>
  );
}
