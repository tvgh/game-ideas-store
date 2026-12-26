import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { format, parseISO } from "date-fns";
import { zhCN } from "date-fns/locale";
import { ExternalLink, Film, Play, RefreshCw, Search, X } from "lucide-react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import {
  canonModel,
  EVIDENCE_LABEL,
  isVideoUrl,
  LANG_LABEL,
  named,
  PLATFORM_LABEL,
  type Idea,
} from "../lib/ideas";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { fetchPage, type Filters, type Group } from "../lib/filters";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

function when(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return format(parseISO(iso), "M月d日 HH:mm", { locale: zhCN });
  } catch {
    return iso;
  }
}

type Facet = { key: string; label: string; count: number };

function toggle(set: Set<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function Gallery() {
  const filters = useSearch({ from: "__root__" });
  const navigate = useNavigate();
  const set = (next: Filters, replace = false) => {
    void navigate({ to: "/", search: next, replace, resetScroll: false });
  };
  const [query, setQuery] = useState(filters.q ?? "");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [openIdea, setOpenIdea] = useState<Idea | null>(null);
  const fresh = useRef(false);
  const [notice, setNotice] = useState("");
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    setQuery(filters.q ?? "");
  }, [filters.q]);
  useEffect(() => {
    if (query.trim() === (filters.q ?? "")) return;
    const timer = setTimeout(() => {
      void navigate({
        to: "/",
        search: (old) => ({ ...old, q: query.trim() || undefined }),
        replace: true,
        resetScroll: false,
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [query, filters.q, navigate]);

  const catalog = useInfiniteQuery({
    queryKey: ["ideas", filters],
    placeholderData: keepPreviousData,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => fetchPage(filters, pageParam, fresh.current, signal),
    getNextPageParam: (page) => page.next_cursor,
  });
  const first = catalog.data?.pages[0];
  const filtered = catalog.data?.pages.flatMap((page) => page.ideas) ?? [];
  const status = catalog.data ? "ready" : catalog.isPending ? "loading" : "error";
  const refreshing = catalog.isFetching;
  const error = catalog.error?.message;
  const total = first?.total ?? 0;
  const newestFirst = !filters.sort;
  const playableOnly = !!filters.playable;
  const repoOnly = !!filters.repo;
  const groups = ["model", "tool", "platform", "lang"] as const;
  const activeCount =
    groups.reduce((n, key) => n + (filters[key]?.length ?? 0), 0) +
    Number(playableOnly) +
    Number(repoOnly) +
    Number(!!query);
  const row = (name: Group) => {
    const selected = new Set(filters[name]);
    return {
      selected,
      items: first?.facets?.filter((item) => item.kind === name) ?? [],
      onToggle: (key: string) => {
        const next = [...toggle(selected, key)];
        set({ ...filters, [name]: next.length ? next : undefined });
      },
    };
  };

  async function load() {
    fresh.current = true;
    try {
      const result = await catalog.refetch();
      if (result.error) return;
      const known = new Set(filtered.map((idea) => idea.postid));
      const added = result.data?.pages.flatMap((p) => p.ideas).filter((i) => !known.has(i.postid)) ?? [];
      setNewIds(new Set(added.map((i) => i.postid)));
      setNotice(added.length ? "新增 " + added.length + " 条" : "已是最新");
    } finally {
      fresh.current = false;
    }
  }
  function clearFilters() {
    setQuery("");
    set({ sort: filters.sort });
  }

  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 pb-16 pt-6 sm:px-6">
      <header className="flex flex-col gap-5 border-b border-border pb-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-medium tracking-wide text-primary">AI 做成的可玩游戏</p>
            <h1 className="mt-1 font-display text-4xl font-semibold tracking-tight text-fg sm:text-5xl">
              可玩集
            </h1>
            <p className="mt-2 max-w-xl text-sm text-muted">
              {status === "ready"
                ? `收录 ${total} 条，当前显示 ${filtered.length} 条。${notice ? notice + "。" : ""}`
                : status === "loading"
                  ? "正在读取游戏目录…"
                  : "目录暂时无法加载"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={refreshing}
            className="inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-border bg-surface px-4 text-sm text-fg"
            aria-label="重新加载"
          >
            <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
            刷新
          </button>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row">
          <label className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={80}
              placeholder="搜标题、作者、玩法"
              className="h-11 w-full rounded-full border border-border bg-surface pr-4 pl-10 text-sm text-fg outline-none placeholder:text-muted focus:border-primary"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => set({ ...filters, sort: newestFirst ? "oldest" : undefined })}
              className="h-11 rounded-full border border-border bg-surface px-4 text-sm text-fg"
            >
              {newestFirst ? "最新在前" : "最早在前"}
            </button>
            <button
              type="button"
              onClick={() => setFiltersOpen((value) => !value)}
              className="h-11 rounded-full border border-border bg-surface px-4 text-sm text-fg sm:hidden"
            >
              筛选{activeCount ? ` ${activeCount}` : ""}
            </button>
          </div>
        </div>
      </header>

      <section className={cn("mt-5 flex flex-col gap-4", !filtersOpen && "max-sm:hidden")}>
        <FacetRow label="模型" {...row("model")} />
        <FacetRow label="工具" {...row("tool")} />
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-xs tracking-wide text-muted">范围</span>
          {(["platform", "lang"] as const).map((name) => {
            const { items, selected, onToggle } = row(name);
            return items.map((item) => (
              <Chip key={name + item.key} active={selected.has(item.key)} onClick={() => onToggle(item.key)}>
                {named(name === "lang" ? LANG_LABEL : PLATFORM_LABEL, item.label)}
              </Chip>
            ));
          })}
          <Chip
            active={playableOnly}
            onClick={() => set({ ...filters, playable: playableOnly ? undefined : 1 })}
          >
            有试玩地址
          </Chip>
          <Chip active={repoOnly} onClick={() => set({ ...filters, repo: repoOnly ? undefined : 1 })}>
            有源码
          </Chip>
          {activeCount > 0 || query ? (
            <button type="button" onClick={clearFilters} className="h-11 px-3 text-sm text-muted">
              清除
            </button>
          ) : null}
        </div>
      </section>

      {status === "error" ? (
        <div className="mt-10 rounded-xl border border-border bg-surface p-6">
          <p className="font-display text-2xl text-fg">目录暂时读不到</p>
          <p className="mt-2 text-sm text-muted">{error}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-4 h-11 rounded-full bg-primary px-5 text-sm font-medium text-primary-fg"
          >
            再试一次
          </button>
        </div>
      ) : null}

      {status === "loading" ? (
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="overflow-hidden rounded-xl border border-border bg-surface">
              <div className="aspect-video bg-surface-2" />
              <div className="space-y-3 p-4">
                <div className="h-4 w-2/3 rounded-full bg-surface-2" />
                <div className="h-3 w-1/3 rounded-full bg-surface-2" />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {status === "ready" && filtered.length === 0 ? (
        <div className="mt-10 rounded-xl border border-border bg-surface p-6">
          <p className="font-display text-2xl text-fg">没有符合的条目</p>
          <button
            type="button"
            onClick={clearFilters}
            className="mt-4 h-11 rounded-full bg-primary px-5 text-sm font-medium text-primary-fg"
          >
            清除筛选
          </button>
        </div>
      ) : null}

      {status === "ready" && filtered.length > 0 ? (
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          {filtered.map((idea) => (
            <IdeaCard
              key={idea.postid}
              idea={idea}
              fresh={newIds.has(idea.postid)}
              onOpen={() => setOpenIdea(idea)}
            />
          ))}
        </div>
      ) : null}

      {catalog.hasNextPage && (
        <div className="mt-6 text-center">
          <button
            className="h-11 rounded-full border border-primary px-8 text-primary"
            disabled={refreshing}
            onClick={() => void catalog.fetchNextPage()}
          >
            {catalog.isFetchingNextPage ? "加载中…" : "加载更多"}
          </button>
        </div>
      )}
      {error && first && (
        <p role="alert" className="mt-4 text-center text-muted">
          {error}
        </p>
      )}

      <Dialog.Root open={openIdea !== null} onOpenChange={(open) => !open && setOpenIdea(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-bg/80" />
          <Dialog.Content className="fixed inset-x-3 top-3 z-50 max-h-[calc(100vh-1.5rem)] overflow-y-auto rounded-xl border border-border bg-surface p-4 shadow-none sm:inset-x-auto sm:top-8 sm:left-1/2 sm:w-full sm:max-w-3xl sm:-translate-x-1/2 sm:p-6">
            {openIdea ? <IdeaDetail idea={openIdea} /> : null}
            <Dialog.Close className="absolute top-3 right-3 inline-flex size-11 items-center justify-center rounded-full border border-border bg-bg text-fg">
              <X className="size-4" />
              <span className="sr-only">关闭</span>
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}

function FacetRow({
  label,
  items,
  selected,
  onToggle,
}: {
  label: string;
  items: Facet[];
  selected: Set<string>;
  onToggle: (key: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="flex items-start gap-3">
      <span className="mt-3 w-10 shrink-0 text-xs tracking-wide text-muted">{label}</span>
      <div className="flex min-w-0 flex-wrap gap-2 pb-1">
        {items.map((item) => (
          <Chip key={item.key} active={selected.has(item.key)} onClick={() => onToggle(item.key)}>
            {item.label}
            <span className="ml-2 text-xs opacity-75 tabular-nums">{item.count}</span>
          </Chip>
        ))}
      </div>
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "h-11 shrink-0 rounded-full border px-3 text-sm",
        active ? "border-primary bg-primary text-primary-fg" : "border-border bg-chip text-fg",
      )}
    >
      {children}
    </button>
  );
}

function IdeaCard({ idea, onOpen, fresh }: { idea: Idea; onOpen: () => void; fresh?: boolean }) {
  return (
    <article className="overflow-hidden rounded-xl border border-border bg-surface">
      <button type="button" onClick={onOpen} className="block w-full text-left">
        <Media url={idea.media_url} title={idea.title} />
        <div className="space-y-3 p-4">
          <h2 className="font-display text-xl leading-snug text-fg">
            {fresh ? (
              <span className="mr-2 rounded-full bg-primary px-2 py-1 text-xs font-sans text-primary-fg">
                新
              </span>
            ) : null}
            {idea.title}
          </h2>
          <p className="text-sm text-muted">
            {idea.who} · {when(idea.posted_at)}
          </p>
          <p className="line-clamp-3 text-sm text-fg">{idea.highlight}</p>
          <div className="flex flex-wrap gap-2">
            {idea.models.map((model) => (
              <span key={model} className="rounded-full bg-chip px-2 py-1 text-xs text-muted">
                {canonModel(model)}
              </span>
            ))}
            <span className="rounded-full bg-chip px-2 py-1 text-xs text-muted">
              {named(PLATFORM_LABEL, idea.platform)}
            </span>
          </div>
        </div>
      </button>
    </article>
  );
}

function IdeaDetail({ idea }: { idea: Idea }) {
  return (
    <div className="space-y-4 pr-12">
      <Dialog.Title className="font-display text-3xl leading-tight text-fg">{idea.title}</Dialog.Title>
      <Dialog.Description className="text-sm text-muted">
        {idea.who} · {when(idea.posted_at)} · {named(LANG_LABEL, idea.source_lang)} ·{" "}
        {named(EVIDENCE_LABEL, idea.evidence)}
      </Dialog.Description>
      <Media url={idea.media_url} title={idea.title} priority controls />
      <p className="text-sm text-fg">{idea.highlight}</p>
      <p className="text-sm text-muted">{idea.llm}</p>
      {idea.hype_note ? (
        <p className="rounded-lg border border-border bg-bg p-3 text-sm text-muted">
          夸大说明：{idea.hype_note}
        </p>
      ) : null}
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <Meta label="模型" value={idea.models.map(canonModel).join("、") || "未注明"} />
        <Meta label="工具" value={idea.tools.join("、") || "未注明"} />
        <Meta label="平台" value={named(PLATFORM_LABEL, idea.platform)} />
        <Meta label="收录窗口" value={idea._window || "未注明"} />
        <Meta label="生成时间" value={when(idea._generated_at) || "未注明"} />
        <Meta label="帖子编号" value={idea.postid} />
      </dl>
      <div className="flex flex-wrap gap-2">
        {idea.play_url ? <LinkButton href={idea.play_url} icon="play" label="去试玩" /> : null}
        {idea.post_url ? <LinkButton href={idea.post_url} icon="out" label="原帖" /> : null}
        {idea.repo_url ? <LinkButton href={idea.repo_url} icon="out" label="源码" /> : null}
        {idea.media_url ? <LinkButton href={idea.media_url} icon="film" label="打开媒体" /> : null}
      </div>
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-bg p-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 break-all text-fg">{value}</dd>
    </div>
  );
}

function LinkButton({ href, label, icon }: { href: string; label: string; icon: "play" | "out" | "film" }) {
  const Icon = icon === "play" ? Play : icon === "film" ? Film : ExternalLink;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-4 text-sm font-medium text-primary-fg"
    >
      <Icon className="size-4" />
      {label}
    </a>
  );
}

function Media({
  url,
  title,
  controls = false,
  priority = false,
}: {
  url: string | null;
  title: string;
  controls?: boolean;
  priority?: boolean;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [inView, setInView] = useState(priority);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (priority) return;
    const node = frameRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), {
      threshold: 0.6,
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [priority]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || controls) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (inView && !reduce) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [inView, controls]);

  if (!url || failed) {
    return (
      <div
        ref={frameRef}
        className="flex aspect-video items-center justify-center bg-surface-2 text-sm text-muted"
      >
        {url ? "媒体无法嵌入，详情里可以打开原地址" : "这条没有媒体"}
      </div>
    );
  }

  if (isVideoUrl(url)) {
    return (
      <div ref={frameRef} className="aspect-video bg-surface-2">
        <video
          ref={videoRef}
          src={url}
          muted
          loop
          playsInline
          controls={controls}
          preload={inView ? "metadata" : "none"}
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      </div>
    );
  }

  return (
    <div ref={frameRef} className="aspect-video bg-surface-2">
      <img
        referrerPolicy="no-referrer"
        loading="lazy"
        src={url}
        alt={title}
        className="h-full w-full object-cover"
        onError={() => setFailed(true)}
      />
    </div>
  );
}
