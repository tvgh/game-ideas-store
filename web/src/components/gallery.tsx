import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  Check,
  Dices,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  TrendingUp,
  X,
} from "lucide-react";
import { fetchPage, fetchTotal, refreshNotice, type Filters } from "../lib/filters";
import { adjustBlur, DEFAULT_BLUR } from "../lib/header-cover";
import type { Idea } from "../lib/ideas";
import { fetchTrends, type TrendDays, type TrendKind } from "../lib/trends";
import { recordSearchClick } from "../lib/game-link";
import { FilterBar, hasFilters, SelectedFilters } from "./filters";
import { AppDownload } from "./app-download";
import { HeaderCover } from "./header-cover";
import { IdeaCard, IdeaDetail } from "./idea";
import { MobileUpdate } from "./mobile-update";
import { SubmitIdeaDialog } from "./submit-idea";
import { TrendsView } from "./trends";
import { Account, ConsoleButton } from "../auth/account";
import { sameOrigin, useAuth } from "../auth/useAuth";
import { useFavorites } from "../auth/favorites";
import { MyPage } from "../auth/my-page";
import type { readAuthResult } from "../auth/api";

const SORT_OPTIONS = [
  { value: undefined, label: "最新在前", Icon: ArrowDownWideNarrow },
  { value: "searches", label: "搜索最多", Icon: Search },
  { value: "favorites_7d", label: "7 天收藏最多", Icon: Star },
  { value: "favorites_30d", label: "1 个月收藏最多", Icon: Star },
  { value: "favorites", label: "全部收藏最多", Icon: Star },
] as const;

const ConsolePage = lazy(() =>
  import("../admin/console-page").then((mod) => ({ default: mod.ConsolePage })),
);

export function Gallery({ authResult }: { authResult: ReturnType<typeof readAuthResult> }) {
  useEffect(() => {
    if (import.meta.env.MODE === "mobile") {
      void import("../platform/mobile").then(({ startMobile }) => startMobile());
    }
  }, []);
  const { game, view, days, ...filters } = useSearch({ from: "__root__" });
  const isTrends = view === "trends";
  const isMe = sameOrigin && view === "me";
  const isConsole = sameOrigin && view === "console";
  const isSubpage = isMe || isConsole;
  const trendDays: TrendDays = days ?? 7;
  const router = useRouter();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const update = (next: Filters, replace = false) => {
    void navigate({ to: "/", search: next, replace, resetScroll: false });
  };
  const openTrends = (nextDays: TrendDays = trendDays) => {
    void navigate({
      to: "/",
      search: { ...filters, view: "trends", days: nextDays },
      resetScroll: false,
    });
  };
  const [query, setQuery] = useState(filters.q ?? "");
  const ideaTrigger = useRef<HTMLElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (game) modalRef.current?.scrollTo({ top: 0, behavior: "instant" });
  }, [game]);
  const [notice, setNotice] = useState("");
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [submitOpen, setSubmitOpen] = useState(false);
  const [coverGeneration, setCoverGeneration] = useState(0);
  const [blur, setBlur] = useState(DEFAULT_BLUR);
  const stepBlur = (direction: -1 | 1) => setBlur((value) => adjustBlur(value, direction));
  const loadMore = useRef<HTMLDivElement>(null);
  const recordedSearchClicks = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    setQuery(filters.q ?? "");
  }, [filters.q]);
  useEffect(() => {
    if (game || isTrends || isSubpage || query.trim() === (filters.q ?? "")) return;
    const timer = setTimeout(() => {
      void navigate({
        to: "/",
        search: (old) => ({ ...old, q: query.trim() || undefined }),
        replace: true,
        resetScroll: false,
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [game, isTrends, isSubpage, query, filters.q, navigate]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  const catalog = useInfiniteQuery({
    queryKey: ["ideas", filters],
    placeholderData: keepPreviousData,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => fetchPage(filters, pageParam, signal),
    getNextPageParam: (page) => page.next_cursor,
    refetchOnWindowFocus: false,
    enabled: !isSubpage && (!isTrends || Boolean(game)),
  });
  const freshTrends = useRef(false);
  const trends = useQuery({
    queryKey: ["trends", trendDays],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => fetchTrends(trendDays, freshTrends.current, signal),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    enabled: isTrends,
  });
  const first = catalog.data?.pages[0];
  const { data: total, dataUpdatedAt: checkedAt } = useQuery({
    queryKey: ["catalog-total"],
    queryFn: ({ signal }) => fetchTotal(signal),
    staleTime: 2 * 60 * 60 * 1000,
    refetchOnWindowFocus: true,
  });
  const auth = useAuth(authResult);
  const favorites = useFavorites(auth);
  const favoriteError = favorites.change.isError && favorites.change.variables.owner === auth.user?.id;
  const feedback = (auth.notice || favoriteError) && (
    <div role="status" className="mx-auto flex w-fit items-center gap-3 border-2 bg-accent px-3 py-2 text-sm font-bold shadow-key">
      {favoriteError ? "收藏更新失败，请重试" : auth.notice}
      <button aria-label="关闭提示" onClick={() => { auth.dismiss(); favorites.change.reset(); }}><X size={16} /></button>
    </div>
  );
  // Only a newer check can invalidate the list. Keep its pages and facets in sync.
  const { refetch, dataUpdatedAt } = catalog;
  useEffect(() => {
    if (!isSubpage && checkedAt > dataUpdatedAt && first && total !== undefined && total !== first.total) {
      void refetch({ cancelRefetch: false });
    }
  }, [checkedAt, dataUpdatedAt, first, total, refetch, isSubpage]);

  const filtered = catalog.data?.pages.flatMap((page) => page.ideas) ?? [];
  const autoPaged = !isTrends && (catalog.data?.pages.length ?? 0) > 1 && !catalog.isPlaceholderData;
  const refreshing = isTrends ? trends.isFetching : catalog.isFetching;
  const error = catalog.error?.message;
  const { hasNextPage, isFetching, isFetchingNextPage, isPlaceholderData, fetchNextPage } = catalog;
  // Keep the sentinel in view after each page so short screens continue loading.
  useEffect(() => {
    const node = loadMore.current;
    if (isTrends || isSubpage || !node || !hasNextPage || isFetching || isPlaceholderData || error) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
      },
      { rootMargin: "480px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isTrends, isSubpage, hasNextPage, isFetching, isPlaceholderData, error, fetchNextPage, filtered.length]);
  const filterProps = { filters, facets: first?.facets, update };
  const sortMenuId = useId() + "sort";
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const currentSort = SORT_OPTIONS.find((opt) => opt.value === filters.sort) ?? SORT_OPTIONS[0];
  const SortIcon = currentSort.Icon;
  const showAll = !filters.q && !hasFilters(filters);
  const heading = showAll ? "全部游戏" : filters.q ? "搜索结果" : "筛选结果";
  const matched = showAll ? first?.total : first?.filtered_total;
  const resultCount = catalog.isPlaceholderData
    ? "更新中…"
    : matched === undefined ? "" : matched.toLocaleString("zh-CN") + " 款";

  function showIdeaById(postid: string) {
    const trigger = document.activeElement;
    ideaTrigger.current = trigger instanceof HTMLElement ? trigger : null;
    void navigate({
      to: "/",
      search: { ...filters, view, days, game: postid },
      state: { fromGallery: true, gameDepth: 1 },
      resetScroll: false,
    });
  }

  function showIdea(idea: Idea) {
    if (filters.q && !isTrends && !isSubpage) {
      const key = `${filters.q}:${idea.postid}`;
      if (!recordedSearchClicks.current.has(key)) {
        recordedSearchClicks.current.add(key);
        recordSearchClick(idea.postid);
      }
    }
    queryClient.setQueryData(["idea", idea.postid], idea);
    showIdeaById(idea.postid);
  }

  function selectRelatedIdea(idea: Idea) {
    if (idea.postid === game) return;
    queryClient.setQueryData(["idea", idea.postid], idea);
    const currentState = router.state.location.state;
    const prevDepth = currentState.gameDepth ?? (currentState.fromGallery ? 1 : 0);
    void navigate({
      to: "/",
      search: { ...filters, view, days, game: idea.postid },
      state: {
        fromGallery: Boolean(currentState.fromGallery),
        gameDepth: prevDepth + 1,
      },
      resetScroll: false,
    });
  }

  function closeIdea() {
    // Pop all pushed game entries at once when closing via X/Esc/backdrop, while browser Back steps one game at a time.
    const currentState = router.state.location.state;
    if (currentState.fromGallery) {
      router.history.go(-(currentState.gameDepth ?? 1));
    } else {
      void navigate({ to: "/", search: { ...filters, view, days }, replace: true, resetScroll: false });
    }
  }

  function selectTrendTag(kind: TrendKind, key: string) {
    void navigate({
      to: "/",
      search: { sort: filters.sort, [kind]: [key] },
      resetScroll: false,
    });
    const results = document.getElementById("games");
    results?.scrollIntoView();
  }

  async function load() {
    setNotice("");
    if (isTrends) {
      freshTrends.current = true;
      try {
        const result = await trends.refetch();
        if (result.isSuccess) {
          setCoverGeneration((n) => n + 1);
          setNotice("趋势数据已更新");
        }
      } finally {
        freshTrends.current = false;
      }
      return;
    }
    const result = await refetch();
    if (!result.isSuccess) return;
    setCoverGeneration((n) => n + 1);
    const known = new Set(filtered.map((idea) => idea.postid));
    const added = result.data.pages.flatMap((p) => p.ideas).filter((i) => !known.has(i.postid));
    setNewIds(new Set(added.map((i) => i.postid)));
    setNotice(refreshNotice(first?.total, result.data.pages[0].total));
  }

  const logoClass = "key gap-2 px-2 text-xl font-black max-[22.5rem]:text-sm sm:px-3";
  const logo = (
    <>
      <img src="/favicon.svg" width="32" height="25" alt="" />
      <span lang="en" className={auth.login ? "max-[29rem]:sr-only" : undefined}>gameidea.net</span>
    </>
  );
  const content = isConsole ? (
    <Suspense
      fallback={
        <p role="status" className="py-16 text-center font-bold">
          正在加载后台控制台…
        </p>
      }
    >
      <ConsolePage auth={auth} onOpen={showIdea} onOpenPostId={showIdeaById} />
    </Suspense>
  ) : isMe ? (
    <MyPage auth={auth} favorites={favorites} onOpen={showIdea} />
  ) : (
    <>
      <header className="relative isolate border-b-4 bg-coral pb-6 md:pb-7">
        <HeaderCover generation={coverGeneration} blur={blur} />
        <nav className="flex items-center justify-between gap-2 px-4 py-3 md:px-6" aria-label="游戏导航">
          {import.meta.env.MODE === "mobile" ? (
            <MobileUpdate>
              <button type="button" className={logoClass} aria-label="gameidea.net 检查应用更新">
                {logo}
              </button>
            </MobileUpdate>
          ) : (
            <a href="/" className={logoClass}>{logo}</a>
          )}
          <div className="relative flex items-center gap-2">
            {import.meta.env.MODE !== "mobile" && !isTrends && !game && <AppDownload />}
            <button
              type="button"
              onClick={load}
              disabled={refreshing}
              className="key key-square"
              aria-label="重新加载"
              title={isTrends ? "刷新趋势数据" : "刷新游戏目录"}
            >
              <RefreshCw size={18} className={refreshing ? "animate-spin" : ""} />
            </button>
            {!isTrends && (
              <button
                type="button"
                className="key key-square"
                title="从当前列表中随机看一款"
                aria-label="随机看一款游戏"
                disabled={!filtered.length || catalog.isPlaceholderData}
                onClick={() => showIdea(filtered[Math.floor(Math.random() * filtered.length)])}
              >
                <Dices size={21} />
              </button>
            )}
            {!game && (
              <>
                <ConsoleButton auth={auth} />
                <Account auth={auth} />
              </>
            )}
          </div>
        </nav>

        <div className="px-4 pt-6 text-center md:pt-8">
          <h1>
            <span className="masthead block" lang="en">
              AI Game Idea
            </span>
            <span className="title-stamp group select-none">
              游戏点子
              <button
                type="button"
                className="absolute inset-y-0 left-0 z-10 w-1/2"
                aria-label="降低背景模糊"
                aria-describedby="blur-level"
                onClick={() => stepBlur(-1)}
              />
              <button
                type="button"
                className="absolute inset-y-0 right-0 z-10 w-1/2"
                aria-label="增加背景模糊"
                aria-describedby="blur-level"
                onClick={() => stepBlur(1)}
              />
              <span
                id="blur-level"
                role="tooltip"
                aria-hidden="true"
                className="pointer-events-none absolute top-full left-1/2 z-20 hidden mt-1 -translate-x-1/2 border-2 bg-black px-2 py-0.5 text-xs leading-tight font-bold tracking-normal whitespace-nowrap text-white group-hover:block group-has-focus-visible:block [-webkit-text-stroke:0]"
              >
                {blur}
              </span>
              <svg
                aria-hidden="true"
                viewBox="0 0 48 48"
                className="absolute -top-5 -right-6 size-8 md:-top-7 md:-right-9 md:size-12"
              >
                <path
                  d="M20 2h8v10h4v4h4v4h10v8H36v4h-4v4h-4v10h-8V36h-4v-4h-4v-4H2v-8h10v-4h4v-4h4z"
                  fill="#ffe66d"
                  stroke="black"
                  strokeWidth="4"
                />
                <path d="M20 18h4v4h-4v4h-4v-4h4z" fill="white" />
              </svg>
            </span>
          </h1>
          <form
            role="search"
            className="search-box mt-7 text-left md:mt-9"
            onSubmit={(event) => {
              event.preventDefault();
              update({ ...filters, q: query.trim() || undefined }, true);
              const results = document.getElementById("games");
              results?.focus({ preventScroll: true });
              results?.scrollIntoView();
            }}
          >
            <div className="flex min-w-0 items-center border bg-inset px-3 focus-within:shadow-[0_2px_0_#000]">
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="搜索游戏"
                maxLength={80}
                placeholder="看看大家在用AI做什么游戏"
                className="h-9 min-w-0 flex-1 font-semibold outline-none placeholder:font-medium placeholder:text-muted md:text-lg"
              />
              {query && (
                <button type="button" aria-label="清空搜索" onClick={() => setQuery("")} className="p-2">
                  <X size={18} />
                </button>
              )}
            </div>
            <button className="key key-dark min-h-12 shadow-key max-sm:px-2 md:min-h-14 md:text-lg" type="submit">
              <Search size={21} strokeWidth={2.5} />
              搜索
            </button>
          </form>
          {import.meta.env.MODE !== "mobile" && !auth.loading && !auth.user && (
            <div className="mx-auto mt-5 flex w-fit flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-white/95 px-3 py-1.5 text-xs font-semibold">
              <span>发现、筛选和试玩用 AI 制作的游戏，无需登录。</span>
              <a className="underline underline-offset-2" href="/privacy">隐私政策</a>
              <a className="underline underline-offset-2" href="/terms">服务条款</a>
            </div>
          )}
          {(notice || (!isTrends && !first)) && (
            <div role="status" className="mt-6">
              <a
                href="#games"
                className="inline-flex min-h-8 items-center gap-1.5 rounded-full border bg-white/90 px-3 text-xs font-extrabold shadow-key hover:bg-accent"
              >
                <Sparkles size={14} />
                {notice ? notice : catalog.isPending ? "正在读取游戏目录…" : "目录暂时无法加载"}
              </a>
            </div>
          )}
        </div>
      </header>

      <section
        id="games"
        tabIndex={-1}
        className="mx-auto max-w-[1248px] px-4 pt-5 outline-none md:px-6 md:pt-8"
        aria-labelledby="games-title"
      >
        {isTrends ? (
          <TrendsView
            days={trendDays}
            data={trends.data}
            isPending={trends.isPending}
            isRefreshing={trends.isFetching}
            error={trends.error?.message}
            onChangeDays={openTrends}
            onBack={() => update(filters)}
            onRetry={() => void load()}
            onSelectTag={selectTrendTag}
          />
        ) : (
          <>
            <div className="max-md:pt-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b-4 pb-3">
                <div className="flex flex-wrap items-baseline gap-3">
                  <h2 id="games-title" className="text-[22px] leading-tight font-black tracking-tight md:text-4xl">
                    {heading}
                  </h2>
                  <span className="text-sm font-semibold text-muted" role="status">
                    {first && resultCount}
                  </span>
                  <button
                    type="button"
                    className="text-sm font-semibold text-muted underline"
                    title="提交作品"
                    onClick={() => setSubmitOpen(true)}
                  >
                    我要上墙
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openTrends()}
                    className="key key-square"
                    aria-label="趋势分析"
                    title="趋势分析"
                  >
                    <TrendingUp size={16} aria-hidden="true" />
                  </button>
                  <div className="sort-group">
                    <button
                      type="button"
                      popoverTarget={sortMenuId}
                      className="key key-square"
                      data-active={Boolean(filters.sort)}
                      aria-label={`排序：${currentSort.label}`}
                      title={`排序：${currentSort.label}`}
                    >
                      <SortIcon size={16} aria-hidden="true" />
                    </button>
                    <div
                      ref={sortMenuRef}
                      id={sortMenuId}
                      popover="auto"
                      role="group"
                      aria-label="排序方式"
                      className="action-menu"
                    >
                      {SORT_OPTIONS.map(({ value, label, Icon }) => {
                        const active = filters.sort === value;
                        return (
                          <button
                            key={label}
                            type="button"
                            className="action-menu-item w-full text-left whitespace-nowrap"
                            aria-pressed={active}
                            onClick={() => {
                              sortMenuRef.current?.hidePopover();
                              if (!active) update({ ...filters, sort: value });
                            }}
                          >
                            <Icon size={16} aria-hidden="true" />
                            <span>{label}</span>
                            {active && <Check size={15} className="ml-auto shrink-0" aria-hidden="true" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
              <FilterBar {...filterProps} />
            </div>
            <SelectedFilters {...filterProps} />

            {catalog.isPending || filtered.length ? (
              <div
                className="mt-7 grid gap-7 sm:grid-cols-2 lg:grid-cols-3 lg:gap-8 md:mt-10"
                aria-busy={refreshing}
              >
                {catalog.isPending
                  ? Array.from({ length: 3 }, (_, i) => (
                      <div key={i} className="game-card gap-4" aria-hidden="true">
                        <div className="h-5 bg-paper" />
                        <div className="aspect-video bg-paper" />
                        <div className="h-36 bg-inset" />
                      </div>
                    ))
                  : filtered.map((idea) => (
                      <IdeaCard
                        key={idea.postid}
                        idea={idea}
                        fresh={newIds.has(idea.postid)}
                        favorites={favorites}
                        onOpen={() => showIdea(idea)}
                      />
                    ))}
              </div>
            ) : (
              <div className="mt-8 border-4 bg-white p-8 text-center shadow-card">
                <p className="mb-4 text-lg font-bold" role="status">
                  {error || "没有符合条件的游戏"}
                </p>
                {error ? (
                  <button className="key key-dark" onClick={load}>
                    再试一次
                  </button>
                ) : null}
                {(hasFilters(filters) || filters.q) && (
                  <button className="key mx-2" onClick={() => update({ sort: filters.sort })}>
                    清除筛选
                  </button>
                )}
              </div>
            )}

            {hasNextPage && (
              <div ref={loadMore} className="mt-10 min-h-12 text-center" role="status">
                {isFetchingNextPage ? (
                  <p className="text-sm font-semibold text-muted">正在加载更多游戏…</p>
                ) : error ? (
                  <button className="key min-h-12 px-8 text-base" onClick={() => void fetchNextPage()}>
                    再试一次
                    <ArrowDown size={18} />
                  </button>
                ) : null}
              </div>
            )}
            {error && filtered.length > 0 && (
              <p role="alert" className="mt-4 text-center text-muted">
                {error}
              </p>
            )}
          </>
        )}
      </section>

      {autoPaged && (
        <button
          type="button"
          className="key key-square back-to-top fixed right-4 bottom-4 z-30 shadow-key"
          aria-label="回到顶部"
          title="回到顶部"
          onClick={() => window.scrollTo({ top: 0 })}
        >
          <ArrowUp size={20} strokeWidth={2.5} />
        </button>
      )}

      <SubmitIdeaDialog open={submitOpen} onOpenChange={setSubmitOpen} />
    </>
  );

  return (
    <main className="min-h-screen pb-16">
      {content}
      {!game && feedback && <div className="fixed inset-x-0 bottom-6 z-40 mx-auto w-fit">{feedback}</div>}

      <Dialog.Root open={!!game} onOpenChange={(open) => !open && closeIdea()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
          <Dialog.Content
            ref={modalRef}
            className="modal"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              ideaTrigger.current?.focus({ preventScroll: true });
            }}
          >
            {feedback && <div className="border-b-2 bg-white p-3">{feedback}</div>}
            {game && (
              <IdeaDetail
                key={game}
                postid={game}
                initialIdea={isConsole ? undefined : filtered.find((i) => i.postid === game)}
                onSelectIdea={selectRelatedIdea}
              />
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
