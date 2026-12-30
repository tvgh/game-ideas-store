import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  ArrowUpNarrowWide,
  Dices,
  RefreshCw,
  Search,
  Sparkles,
  TrendingUp,
  X,
} from "lucide-react";
import { fetchPage, fetchTotal, refreshNotice, type Filters } from "../lib/filters";
import { adjustBlur, DEFAULT_BLUR } from "../lib/header-cover";
import type { Idea } from "../lib/ideas";
import { fetchTrends, type TrendDays, type TrendKind } from "../lib/trends";
import { FilterBar, hasFilters, SelectedFilters } from "./filters";
import { HeaderCover } from "./header-cover";
import { IdeaCard, IdeaDetail } from "./idea";
import { SubmitIdeaDialog } from "./submit-idea";
import { TrendsView } from "./trends";

export function Gallery() {
  useEffect(() => {
    if (import.meta.env.MODE === "mobile") {
      void import("../platform/mobile").then(({ startMobile }) => startMobile());
    }
  }, []);
  const { game, view, days, ...filters } = useSearch({ from: "__root__" });
  const isTrends = view === "trends";
  const trendDays: TrendDays = days ?? 7;
  const router = useRouter();
  const navigate = useNavigate();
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
  const [notice, setNotice] = useState("");
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [submitOpen, setSubmitOpen] = useState(false);
  const [coverGeneration, setCoverGeneration] = useState(0);
  const [blur, setBlur] = useState(DEFAULT_BLUR);
  const stepBlur = (direction: -1 | 1) => setBlur((value) => adjustBlur(value, direction));
  const loadMore = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    setQuery(filters.q ?? "");
  }, [filters.q]);
  useEffect(() => {
    if (game || isTrends || query.trim() === (filters.q ?? "")) return;
    const timer = setTimeout(() => {
      void navigate({
        to: "/",
        search: (old) => ({ ...old, q: query.trim() || undefined }),
        replace: true,
        resetScroll: false,
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [game, isTrends, query, filters.q, navigate]);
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
    enabled: !isTrends || Boolean(game),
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
  // Only a newer check can invalidate the list. Keep its pages and facets in sync.
  const { refetch, dataUpdatedAt } = catalog;
  useEffect(() => {
    if (checkedAt > dataUpdatedAt && first && total !== undefined && total !== first.total) {
      void refetch({ cancelRefetch: false });
    }
  }, [checkedAt, dataUpdatedAt, first, total, refetch]);

  const filtered = catalog.data?.pages.flatMap((page) => page.ideas) ?? [];
  const autoPaged = !isTrends && (catalog.data?.pages.length ?? 0) > 1 && !catalog.isPlaceholderData;
  const refreshing = isTrends ? trends.isFetching : catalog.isFetching;
  const error = catalog.error?.message;
  const { hasNextPage, isFetching, isFetchingNextPage, isPlaceholderData, fetchNextPage } = catalog;
  // Keep the sentinel in view after each page so short screens continue loading.
  useEffect(() => {
    const node = loadMore.current;
    if (isTrends || !node || !hasNextPage || isFetching || isPlaceholderData || error) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
      },
      { rootMargin: "480px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isTrends, hasNextPage, isFetching, isPlaceholderData, error, fetchNextPage, filtered.length]);
  const filterProps = { filters, facets: first?.facets, update };
  const SortIcon = filters.sort ? ArrowUpNarrowWide : ArrowDownWideNarrow;
  const showAll = !filters.q && !hasFilters(filters);
  const heading = showAll ? "全部游戏" : filters.q ? "搜索结果" : "筛选结果";
  const resultCount = catalog.isPlaceholderData
    ? "更新中…"
    : showAll
      ? (first?.total ?? 0).toLocaleString("zh-CN") + " 款"
      : "已显示 " + filtered.length + " 款";

  function showIdea(idea: Idea) {
    const trigger = document.activeElement;
    ideaTrigger.current = trigger instanceof HTMLElement ? trigger : null;
    void navigate({
      to: "/",
      search: { ...filters, game: idea.postid },
      state: { fromGallery: true },
      resetScroll: false,
    });
  }

  function closeIdea() {
    // Only pop a history entry that we pushed ourselves. Shared links may be the first visit.
    if (router.state.location.state.fromGallery) router.history.back();
    else void navigate({ to: "/", search: { ...filters, ...(isTrends ? { view: "trends" as const, days: trendDays } : {}) }, replace: true, resetScroll: false });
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

  return (
    <main className="min-h-screen pb-16">
      <header className="relative isolate border-b-4 bg-coral pb-6 md:pb-7">
        <HeaderCover generation={coverGeneration} blur={blur} />
        <nav className="flex items-center justify-between gap-2 px-4 py-3 md:px-6" aria-label="游戏导航">
          <a href="/" className="key gap-2 px-2 text-xl font-black max-[22.5rem]:text-sm sm:px-3">
            <img src="/favicon.svg" width="32" height="25" alt="" />
            <span lang="en">gameidea.net</span>
          </a>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => (isTrends ? update(filters) : openTrends())}
              aria-pressed={isTrends}
              className="key max-sm:px-2.5 max-sm:text-xs"
            >
              <TrendingUp size={18} aria-hidden="true" />
              趋势
            </button>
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
          <div className="h-6" aria-hidden="true" />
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
            <div className="catalog-toolbar max-md:sticky max-md:top-0 max-md:z-10 max-md:-mx-4 max-md:bg-paper/95 max-md:px-4 max-md:pt-3 max-md:backdrop-blur-sm">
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
                    className="key max-sm:px-2 max-sm:text-xs"
                  >
                    <TrendingUp size={16} aria-hidden="true" />
                    趋势分析
                  </button>
                  <button
                    type="button"
                    onClick={() => update({ ...filters, sort: filters.sort ? undefined : "oldest" })}
                    className="key max-sm:px-2 max-sm:text-xs"
                  >
                    <SortIcon size={16} />
                    {filters.sort ? "最早在前" : "最新在前"}
                  </button>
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

      <Dialog.Root open={!!game} onOpenChange={(open) => !open && closeIdea()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
          <Dialog.Content
            className="modal"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              ideaTrigger.current?.focus({ preventScroll: true });
            }}
          >
            {game && <IdeaDetail key={game} postid={game} initialIdea={filtered.find((i) => i.postid === game)} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
