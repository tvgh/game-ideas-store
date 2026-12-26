import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { format, parseISO } from "date-fns";
import { ArrowRight, ArrowUpRight, CodeXml, Film, Gamepad2, ImageOff, X } from "lucide-react";
import {
  canonModel,
  EVIDENCE_LABEL,
  isVideoUrl,
  LANG_LABEL,
  named,
  PLATFORM_LABEL,
  type Idea,
} from "../lib/ideas";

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

export function IdeaCard({ idea, onOpen, fresh }: { idea: Idea; onOpen: () => void; fresh: boolean }) {
  const models = [...new Set(idea.models.map(canonModel))];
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
      <button
        className="group flex w-full flex-1 flex-col gap-4 text-left"
        aria-label={"查看游戏详情 " + idea.title}
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        <Media url={idea.media_url} title={idea.title} />
        <span className="flex w-full flex-1 flex-col border-2 bg-inset group-hover:bg-[#fffceb]">
          <span className="flex items-center gap-1 bg-black px-2 py-1 text-[11px] font-bold text-white">
            查看游戏详情 <ArrowRight size={13} />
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
      </button>
      <div className="flex gap-2">
        {idea.play_url ? (
          <PlayLink href={idea.play_url} />
        ) : (
          <button className="key key-dark min-h-11 grow text-base shadow-key" onClick={onOpen}>
            查看详情 <ArrowRight size={18} />
          </button>
        )}
        {idea.post_url && (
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

export function IdeaDetail({ idea }: { idea: Idea }) {
  const info = [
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
              named(LANG_LABEL, idea.source_lang),
              named(EVIDENCE_LABEL, idea.evidence),
            ].join(" · ")}
          </Dialog.Description>
        </div>
        <Dialog.Close className="key key-square" aria-label="关闭">
          <X size={20} />
        </Dialog.Close>
      </div>
      <div className="space-y-4 p-4 sm:p-6">
        <Media url={idea.media_url} title={idea.title} controls />
        <div className="flex flex-wrap gap-2.5">
          {idea.play_url && <PlayLink href={idea.play_url} />}
          {idea.post_url && (
            <a className="key" href={idea.post_url} target="_blank" rel="noreferrer">
              <ArrowUpRight size={17} /> 原帖
            </a>
          )}
          {idea.repo_url && (
            <a className="key" href={idea.repo_url} target="_blank" rel="noreferrer">
              <CodeXml size={17} /> 源码
            </a>
          )}
          {idea.media_url && (
            <a className="key" href={idea.media_url} target="_blank" rel="noreferrer">
              <Film size={17} /> 打开媒体
            </a>
          )}
        </div>
        {idea.highlight && <p className="leading-relaxed">{idea.highlight}</p>}
        {idea.llm && <p className="text-sm text-muted">{idea.llm}</p>}
        {idea.hype_note && <p className="border-2 bg-accent p-3 text-sm">夸大说明　{idea.hype_note}</p>}
        <dl className="grid gap-px border-2 bg-black text-sm sm:grid-cols-2">
          {info.map(([label, value]) => (
            <div key={label} className="bg-inset p-3">
              <dt className="text-xs font-bold text-muted">{label}</dt>
              <dd className="mt-1">{value || "未注明"}</dd>
            </div>
          ))}
        </dl>
      </div>
    </>
  );
}

function Media({ url, title, controls = false }: { url: string | null; title: string; controls?: boolean }) {
  const frameRef = useRef<HTMLSpanElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [inView, setInView] = useState(controls);
  const [failed, setFailed] = useState(false);
  const video = url && isVideoUrl(url);

  useEffect(() => {
    const node = frameRef.current;
    if (!node || controls || !video) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting));
    observer.observe(node);
    return () => observer.disconnect();
  }, [controls, video]);

  useEffect(() => {
    const player = videoRef.current;
    if (!player || controls) return;
    if (inView && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      void player.play().catch(() => undefined);
    } else {
      player.pause();
    }
  }, [inView, controls]);

  return (
    <span
      ref={frameRef}
      className="relative block aspect-video w-full overflow-hidden border-2 bg-paper shadow-key"
    >
      {!url || failed ? (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-3 text-center text-sm font-medium text-muted">
          <ImageOff size={24} />
          {!url ? "暂无演示" : controls ? "预览加载失败，可打开原始媒体" : "演示暂时无法预览"}
        </span>
      ) : video ? (
        <video
          ref={videoRef}
          src={url}
          muted
          loop
          playsInline
          controls={controls}
          preload={inView ? "metadata" : "none"}
          className={controls ? "size-full bg-black object-contain" : "size-full object-cover"}
          onError={() => setFailed(true)}
        />
      ) : (
        <img
          referrerPolicy="no-referrer"
          loading={controls ? "eager" : "lazy"}
          src={url}
          alt={title}
          className={controls ? "size-full bg-black object-contain" : "size-full object-cover"}
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}
