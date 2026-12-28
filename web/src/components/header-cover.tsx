import { useEffect, useRef, useState } from "react";
import {
  coverOrder,
  latestCovers,
  rememberRecent,
  sampleCovers,
  type HeaderCover as Cover,
} from "../lib/header-cover";

const STORAGE_KEY = "header-cover";
const MAX_ATTEMPTS = 4;

function recentCovers(): string[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];
    if (!stored.startsWith("[")) return [stored];
    const list: unknown = JSON.parse(stored);
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function saveRecent(recent: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(recent));
  } catch {
    // Storage may be blocked; the in-memory history still rotates on reload.
  }
}

function preload(src: string, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const image = new Image();
    const done = (ok: boolean) => {
      clearTimeout(timer);
      image.onload = image.onerror = null;
      signal.removeEventListener("abort", abort);
      resolve(ok);
    };
    const abort = () => {
      done(false);
      image.removeAttribute("src");
    };
    const timer = setTimeout(abort, 8000);
    signal.addEventListener("abort", abort, { once: true });
    image.referrerPolicy = "no-referrer";
    image.onload = () => done(image.naturalWidth > 0);
    image.onerror = () => done(false);
    image.src = src;
  });
}

async function firstLoaded(order: Cover[], signal: AbortSignal) {
  for (const cover of order.slice(0, MAX_ATTEMPTS)) {
    for (const src of cover.sources) {
      if (signal.aborted) return null;
      if (await preload(src, signal)) return { id: cover.id, src };
    }
  }
  return null;
}

export function HeaderCover({ generation, blur }: { generation: number; blur: number }) {
  const [src, setSrc] = useState<string | null>(null);
  const recent = useRef<string[] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const history = (recent.current ??= recentCovers());
      const sampled = await sampleCovers(signal).catch(() => []);
      if (signal.aborted) return;
      let cover = await firstLoaded(coverOrder(sampled, history), signal);
      if (!cover && !signal.aborted) {
        const latest = await latestCovers(signal).catch(() => []);
        cover = await firstLoaded(coverOrder(latest, history), signal);
      }
      if (!cover || signal.aborted) return;
      recent.current = rememberRecent(history, cover.id);
      saveRecent(recent.current);
      setSrc(cover.src);
    })();
    return () => controller.abort();
  }, [generation]);

  if (!src) return null;
  // Overscan keeps the soft edges of the blur outside the header.
  const edge = blur * 3;
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      <img
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        className="absolute max-w-none object-cover object-center"
        style={{
          inset: -edge,
          width: `calc(100% + ${edge * 2}px)`,
          height: `calc(100% + ${edge * 2}px)`,
          filter: blur ? `blur(${blur}px)` : undefined,
        }}
      />
    </div>
  );
}
