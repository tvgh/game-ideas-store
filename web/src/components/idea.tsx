import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type KeyboardEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { ArrowRight, ArrowUpRight, Check, ChevronDown, CodeXml, Copy, Film, Gamepad2, ImageOff, Link2, Play, X } from "lucide-react";
import { fetchIdea, fetchRelatedIdeas, gameLink } from "../lib/game-link";
import { shareUrl } from "../platform/catalog";
import {
  canonModel,
  EVIDENCE_LABEL,
  gameType,
  hasOnlyPlayLink,
  isVideoUrl,
  LANG_LABEL,
  named,
  PLATFORM_LABEL,
  type Idea,
} from "../lib/ideas";
import { mediaLinks } from "../lib/media";
import { FavoriteButton, type Favorites } from "../auth/favorites";

function when(iso: string | null | undefined, dateOnly = false): string {
  if (!iso) return "";
  try {
    return format(parseISO(iso), dateOnly ? "yyyy年M月d日" : "M月d日 HH:mm");
  } catch {
    return iso;
  }
}

function PlayLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="key key-dark min-h-11 grow text-base shadow-key"
    >
      <Gamepad2 size={20} /> 立即试玩
    </a>
  );
}

export function IdeaCard({ idea, onOpen, fresh, favorites }: {
  idea: Idea; onOpen: () => void; fresh: boolean; favorites: Favorites;
}) {
  const type = gameType(idea);
  const models = [...new Set(idea.models.map(canonModel))];
  const [inspectVideo, setInspectVideo] = useState(false);
  const detailLink = {
    href: gameLink(idea.postid),
    "aria-haspopup": "dialog" as const,
    onClick(event: MouseEvent<HTMLAnchorElement>) {
      if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      onOpen();
    },
    onKeyDown(event: KeyboardEvent<HTMLAnchorElement>) {
      if (event.key !== " ") return;
      event.preventDefault();
      if (!event.repeat) onOpen();
    },
  };
  return (
    <article className="game-card relative gap-4">
      {fresh && (
        <span className="absolute -top-4 left-1/2 -translate-x-1/2 -rotate-3 border-2 bg-accent px-4 py-1 text-xs font-black shadow-key">
          新收录
        </span>
      )}
      <div className="flex items-center justify-between gap-2 border-b-2 border-gray-200 pb-2 text-sm font-bold">
        <span className="truncate" title={idea.who}>
          作者<span className="ml-2">{idea.who || "未注明"}</span>
        </span>
        <time dateTime={idea.posted_at} className="shrink-0 text-[13px] text-muted">
          {when(idea.posted_at, true)}
        </time>
      </div>
      <a
        {...detailLink}
        onMouseEnter={() => setInspectVideo(true)}
        onFocus={() => setInspectVideo(true)}
        className="group flex w-full flex-1 flex-col gap-4 text-left"
        aria-label={"查看游戏详情 " + idea.title}
      >
        {hasOnlyPlayLink(idea) ? (
          <span
            aria-hidden="true"
            className="relative flex aspect-video w-full items-center justify-center overflow-hidden border-2 bg-inset shadow-key"
            style={{ backgroundImage: "radial-gradient(#0002 1px, transparent 1px)", backgroundSize: "12px 12px" }}
          >
            <Gamepad2 className="size-20 -rotate-12 fill-accent" strokeWidth={1.6} />
            <span className="absolute bottom-2 left-2 border-2 bg-white px-2 py-1 text-xs font-bold">可试玩</span>
          </span>
        ) : (
          <Media key={idea.media_url} url={idea.media_url} title={idea.title} inspectVideo={inspectVideo} />
        )}
        <span className="flex w-full flex-1 flex-col border-2 bg-inset group-hover:bg-[#fffceb]">
          <span className="flex items-center gap-1 bg-black px-2 py-1 text-[11px] font-bold text-white">
            查看游戏详情 <ArrowRight size={13} className="shrink-0" />
            {type && <span className="ml-auto max-w-1/2 truncate text-xs text-accent" title={type}>{type}</span>}
          </span>
          <span className="flex min-h-36 grow flex-col gap-1.5 p-3.5">
            <span className="line-clamp-2 text-base leading-snug font-extrabold wrap-anywhere">
              {idea.title}
            </span>
            <span className="line-clamp-2 text-sm leading-relaxed wrap-anywhere">{idea.highlight}</span>
            <span className="mt-auto truncate text-xs font-bold text-muted">
              {[...models, named(PLATFORM_LABEL, idea.platform)].join(" · ")}
            </span>
          </span>
        </span>
      </a>
      <div className="flex gap-2">
        {idea.play_url ? (
          <PlayLink href={idea.play_url} />
        ) : (
          <a className="key key-dark min-h-11 grow text-base shadow-key" {...detailLink}>
            查看详情 <ArrowRight size={18} />
          </a>
        )}
        {favorites.login ? <FavoriteButton favorites={favorites} id={idea.postid} /> : idea.post_url && (
          <a
            className="key key-square shadow-key"
            href={idea.post_url}
            target="_blank"
            rel="noreferrer"
            aria-label={"打开原帖 " + idea.title}
            title="打开原帖"
          >
            <ArrowUpRight size={20} />
          </a>
        )}
      </div>
    </article>
  );
}

type ExtraAction = {
  href: string;
  label: string;
  Icon: typeof ArrowUpRight;
};

function useCopyText(text: string) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  useEffect(() => {
    if (status !== "copied") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }

  return { copy, status };
}

function CopyLink({ postid, extras }: { postid: string; extras: ExtraAction[] }) {
  const menuId = "idea-actions-" + postid;
  const url = shareUrl(gameLink(postid));
  const { copy, status } = useCopyText(url);
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      const menu = document.getElementById(menuId);
      if (!menu?.matches(":popover-open")) return;
      event.preventDefault();
      event.stopPropagation();
      menu.hidePopover();
    }
    function onPointer(event: PointerEvent) {
      const menu = document.getElementById(menuId);
      if (!menu?.matches(":popover-open")) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menu.contains(target) || (target instanceof Element && target.closest(".key-more"))) return;
      menu.hidePopover();
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, [menuId]);

  function closeMenu() {
    document.getElementById(menuId)?.hidePopover();
  }

  return (
    <>
      <div className="split-key key">
        <button type="button" className="key-main" onClick={copy} aria-live="polite">
          {status === "copied" ? <><Check size={17} /> 已复制</> : <><Link2 size={17} /> 分享</>}
        </button>
        {extras.length > 0 && (
          <>
            <button
              type="button"
              className="key-more"
              popoverTarget={menuId}
              aria-label="更多操作"
              aria-haspopup="menu"
            >
              <ChevronDown size={17} aria-hidden="true" />
            </button>
            <div id={menuId} popover="auto" role="menu" aria-label="更多操作" className="action-menu">
              {extras.map(({ href, label, Icon }) => (
                <a
                  key={label}
                  role="menuitem"
                  className="action-menu-item"
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={closeMenu}
                >
                  <Icon size={17} /> {label}
                </a>
              ))}
            </div>
          </>
        )}
      </div>
      {status === "manual" && (
        <label className="w-full text-sm font-bold">
          请手动复制游戏链接
          <input className="mt-1 w-full border-2 p-2" readOnly value={url} onFocus={(e) => e.target.select()} />
        </label>
      )}
    </>
  );
}

function IdeaPrompt({ prompt }: { prompt: string }) {
  const textId = useId();
  const textRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const { copy, status } = useCopyText(prompt);

  useLayoutEffect(() => {
    const text = textRef.current;
    if (!text || expanded) return;
    const measure = () => setTruncated(text.scrollHeight > text.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [expanded, prompt]);

  return (
    <section className="border-2 bg-inset p-3 text-sm">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-black tracking-wide">提示词</h3>
        {truncated && (
          <button
            type="button"
            className="inline-flex min-h-9 items-center gap-1 text-xs font-bold hover:underline"
            aria-controls={textId}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "收起" : "展开全部"}
            <ChevronDown size={15} className={expanded ? "rotate-180" : ""} aria-hidden="true" />
          </button>
        )}
        <button type="button" className="key key-small w-22 gap-1 px-1.5 text-xs" onClick={copy} aria-live="polite">
          {status === "copied" ? <><Check size={15} /> 已复制</> : <><Copy size={15} /> 复制全文</>}
        </button>
      </div>
      {status === "manual" && (
        <p role="status" className="mb-2 text-xs font-bold text-muted">自动复制失败，请选中提示词手动复制</p>
      )}
      <p
        id={textId}
        ref={textRef}
        className={`leading-relaxed whitespace-pre-wrap wrap-anywhere ${expanded ? "" : "line-clamp-3"}`}
      >
        {prompt}
      </p>
    </section>
  );
}

export function IdeaDetail({
  postid,
  initialIdea,
  onSelectIdea,
}: {
  postid: string;
  initialIdea?: Idea;
  onSelectIdea?: (idea: Idea) => void;
}) {
  const { data: idea, isPending, isError, refetch } = useQuery({
    queryKey: ["idea", postid],
    queryFn: ({ signal }) => fetchIdea(postid, signal),
    initialData: initialIdea,
    staleTime: 5 * 60_000,
  });
  if (!idea) {
    return (
      <div className="space-y-4 p-6">
        <div className="flex items-center justify-between">
          <Dialog.Title className="text-xl font-black">游戏详情</Dialog.Title>
          <Dialog.Close className="key key-square" aria-label="关闭"><X size={20} /></Dialog.Close>
        </div>
        <Dialog.Description role="status">
          {isPending ? "正在加载游戏详情…" : isError ? "游戏详情暂时无法加载" : "未找到这款游戏，请检查分享链接。"}
        </Dialog.Description>
        {isError && <button className="key" onClick={() => void refetch()}>再试一次</button>}
      </div>
    );
  }
  const playOnly = hasOnlyPlayLink(idea);
  const mirror = mediaLinks(idea.media_url);
  const extras: ExtraAction[] = [
    idea.post_url ? { href: idea.post_url, label: "原帖", Icon: ArrowUpRight } : null,
    idea.repo_url ? { href: idea.repo_url, label: "源码", Icon: CodeXml } : null,
    idea.media_url && !playOnly
      ? { href: idea.media_url, label: mirror ? "原始媒体" : "打开媒体", Icon: Film }
      : null,
  ].filter((item): item is ExtraAction => item !== null);
  const info = [
    ["游戏类型", gameType(idea)],
    ["模型", idea.models.map(canonModel).join("、")],
    ["工具", idea.tools.join("、")],
    ["平台", named(PLATFORM_LABEL, idea.platform)],
    ["收录窗口", idea._window],
    ["生成时间", when(idea._generated_at)],
    ["帖子编号", idea.postid],
  ];
  return (
    <>
      <div className="flex items-start justify-between gap-4 border-b-4 bg-coral p-4 sm:p-6">
        <div className="space-y-2">
          <Dialog.Title className="text-xl leading-snug font-black sm:text-2xl">{idea.title}</Dialog.Title>
          <Dialog.Description className="text-sm font-semibold">
            {[
              idea.who,
              when(idea.posted_at),
              idea.source_lang && named(LANG_LABEL, idea.source_lang),
              idea.evidence && named(EVIDENCE_LABEL, idea.evidence),
            ].filter(Boolean).join(" · ")}
          </Dialog.Description>
        </div>
        <Dialog.Close className="key key-square" aria-label="关闭">
          <X size={20} />
        </Dialog.Close>
      </div>
      <div className="space-y-4 p-4 sm:p-6">
        {!playOnly && <Media key={idea.media_url} url={idea.media_url} title={idea.title} controls />}
        <div className="flex flex-wrap gap-2.5">
          {idea.play_url && <PlayLink href={idea.play_url} />}
          <CopyLink postid={idea.postid} extras={extras} />
        </div>
        {idea.highlight && <p className="leading-relaxed">{idea.highlight}</p>}
        {idea.llm && <p className="text-sm text-muted">{idea.llm}</p>}
        {idea.hype_note && <p className="border-2 bg-accent p-3 text-sm">夸大说明　{idea.hype_note}</p>}
        {idea.prompt?.trim() && <IdeaPrompt prompt={idea.prompt} />}
        <dl className="grid gap-px border-2 bg-black text-sm sm:grid-cols-2">
          {info.map(([label, value]) => (
            <div key={label} className="bg-inset p-3 sm:last:col-span-2">
              <dt className="text-xs font-bold text-muted">{label}</dt>
              <dd className="mt-1">{value || "未注明"}</dd>
            </div>
          ))}
        </dl>
        <RelatedIdeas postid={idea.postid} onSelect={onSelectIdea} />
      </div>
    </>
  );
}

function RelatedThumbnail({ idea }: { idea: Idea }) {
  const [mirrorFailed, setMirrorFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  if (hasOnlyPlayLink(idea)) {
    return (
      <div
        aria-hidden="true"
        className="flex aspect-video w-full items-center justify-center border-b-2 bg-paper"
        style={{ backgroundImage: "radial-gradient(#0002 1px, transparent 1px)", backgroundSize: "10px 10px" }}
      >
        <Gamepad2 className="size-10 -rotate-12 fill-accent" strokeWidth={1.7} />
      </div>
    );
  }
  const url = idea.media_url;
  const mirror = mediaLinks(url);
  const video = Boolean(url && isVideoUrl(url));
  const src = video ? mirror?.preview : mirrorFailed ? url : (mirror?.preview ?? url);
  if (!src || failed) {
    return (
      <div aria-hidden="true" className="flex aspect-video w-full items-center justify-center border-b-2 bg-paper text-muted">
        <ImageOff size={18} />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      className="aspect-video w-full border-b-2 bg-paper object-cover"
      onError={() => {
        if (!video && mirror && !mirrorFailed) setMirrorFailed(true);
        else setFailed(true);
      }}
    />
  );
}

function RelatedIdeas({ postid, onSelect }: { postid: string; onSelect?: (idea: Idea) => void }) {
  const queryClient = useQueryClient();
  const { data: related, isPending } = useQuery({
    queryKey: ["idea-related", postid],
    queryFn: async ({ signal }) => {
      const items = await fetchRelatedIdeas(postid, signal);
      for (const item of items) {
        queryClient.setQueryData(["idea", item.postid], item);
      }
      return items;
    },
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

  if (!isPending && (!related || related.length === 0)) return null;
  const headingId = "related-games-" + postid;

  return (
    <section className="border-t-2 pt-4" aria-labelledby={headingId}>
      <h3 id={headingId} className="mb-3 text-sm font-black tracking-wide">
        相关游戏
      </h3>
      {isPending ? (
        <div className="related-track" aria-hidden="true">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="related-card">
              <div className="aspect-video w-full border-b-2 bg-paper" />
              <div className="space-y-2 p-2.5">
                <div className="h-4 w-4/5 bg-paper" />
                <div className="h-3 w-1/2 bg-paper" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="related-track">
          {related?.slice(0, 3).map((item) => {
            const type = gameType(item);
            const tag = item.tools[0] ?? (item.models[0] ? canonModel(item.models[0]) : "");
            const meta = [type, tag, named(PLATFORM_LABEL, item.platform)].filter(Boolean).join(" · ");
            return (
              <article key={item.postid} className="related-card">
                <RelatedThumbnail key={item.media_url} idea={item} />
                <h4 className="px-2.5 pt-2.5 text-sm leading-snug font-extrabold">
                  <a
                    href={gameLink(item.postid)}
                    className="related-card-link"
                    onClick={(event) => {
                      if (!onSelect || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
                        return;
                      }
                      event.preventDefault();
                      onSelect(item);
                    }}
                  >
                    {item.title}
                  </a>
                </h4>
                <p className="mt-auto truncate px-2.5 pt-1.5 pb-2.5 text-xs font-bold text-muted">{meta}</p>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

// Browsers ignore referrerPolicy on <video>, and both X and the media host reject requests that
// carry a referrer they do not allow. The document sends none while the player is mounted.
function Player({ src, poster, title, className, onError }: { src: string; poster?: string; title: string; className: string; onError: () => void }) {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    // Chrome keeps the last policy after a meta is removed, so rewrite the page's own and restore it.
    const declared = document.querySelector<HTMLMetaElement>('meta[name="referrer"]');
    const meta = declared ?? document.createElement("meta");
    const previous = declared?.content || "strict-origin-when-cross-origin";
    meta.name = "referrer";
    meta.content = "no-referrer";
    if (!declared) document.head.appendChild(meta);
    setReady(true);
    return () => {
      meta.content = previous;
    };
  }, []);
  // Create the element only once the policy applies, so its source and poster are fetched under it.
  return ready ? (
    <video src={src} poster={poster} aria-label={title} controls autoPlay playsInline className={className} onError={onError} />
  ) : null;
}

function Media({ url, title, controls = false, inspectVideo = false }: { url: string | null; title: string; controls?: boolean; inspectVideo?: boolean }) {
  const [playing, setPlaying] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const mirror = mediaLinks(url);
  const video = url && isVideoUrl(url);
  const image = controls ? mirror?.file : mirror?.preview;
  const preview = video ? mirror?.preview : imageFailed ? url : image ?? url;
  const frame = "relative block aspect-video w-full overflow-hidden border-2 shadow-key";
  // Cards only need the source when their play label becomes visible.
  const inspect = video ? mirror?.preview : undefined;
  const [availability, setAvailability] = useState<"checking" | "cover" | "play" | "original">(
    inspect ? "checking" : "play",
  );
  useEffect(() => {
    if (!inspect || !(controls || inspectVideo)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3000);
    let active = true;
    fetch(inspect, { method: "HEAD", signal: controller.signal, referrerPolicy: "no-referrer" })
      .then(res => {
        if (!active) return;
        if (res.status === 404) setAvailability("original");
        else setAvailability(res.headers.get("X-Preview-Only") === "1" ? "cover" : "play");
      })
      .catch(() => {
        // Older cached posters might have no CORS headers. Keep their videos accessible.
        if (active) setAvailability("play");
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [inspect, controls, inspectVideo]);

  if (!url || failed) {
    return (
      <span className={frame + " bg-paper"}>
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-3 text-center text-sm font-medium text-muted">
          <ImageOff size={24} />
          {!url ? "暂无演示" : controls ? "预览加载失败，可打开原始媒体" : "演示暂时无法预览"}
        </span>
      </span>
    );
  }

  // Don't attach an MP4 source until the visitor explicitly presses play.
  if (playing) {
    return (
      <Player
        src={playing}
        poster={imageFailed || playing === url ? undefined : mirror?.preview}
        title={title}
        className={frame + " bg-black object-contain"}
        onError={() => setFailed(true)}
      />
    );
  }

  // Over-large videos have no mirrored MP4, so the dialog streams the original URL directly.
  const fromOriginal = availability === "original" || (availability === "play" && imageFailed && !!mirror && !!video);
  const directX = video && !mirror && /^https:\/\/(?:video\.twimg\.com|(?:www\.)?x\.com)\//i.test(url);
  const original = fromOriginal || availability === "cover" || directX;
  const canPlay = video && (availability === "play" || original);
  const label = original ? "播放视频(x.com)" : "播放演示";
  const cover = (
    <>
      {preview && !fromOriginal && !(video && imageFailed) && (
        <img
          referrerPolicy="no-referrer"
          loading={controls ? "eager" : "lazy"}
          src={preview}
          alt={title}
          className={controls ? "size-full bg-black object-contain" : "size-full object-cover"}
          onError={() => {
            if (video || (mirror && !imageFailed)) setImageFailed(true);
            else setFailed(true);
          }}
        />
      )}
      {canPlay && (
        <span
          className={
            controls
              ? "absolute inset-0 flex flex-col items-center justify-center gap-2"
              : "absolute inset-0 flex flex-col items-center justify-center gap-2 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
          }
          aria-hidden="true"
        >
          <span className="key bg-accent group-hover:bg-white">
            <Play size={18} fill="currentColor" /> {controls ? label : original ? "原视频演示" : "视频演示"}
          </span>
        </span>
      )}
    </>
  );
  return controls && canPlay ? (
    <button type="button" className={"group bg-paper " + frame} aria-label={label}
      onClick={() => setPlaying(original ? url : mirror?.file ?? url)}>
      {cover}
    </button>
  ) : (
    <span className={frame + " bg-paper"}>{cover}</span>
  );
}
