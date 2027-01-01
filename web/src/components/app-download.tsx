import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Download, Smartphone } from "lucide-react";
import qr from "./android-download.svg";

const origin = "https://download.gameidea.net";
type Installer = { version: string; size: number };
type Manifest = { android?: Installer; ios?: Installer };

async function loadManifest(signal: AbortSignal): Promise<Manifest> {
  const response = await fetch(origin + "/latest.json", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    credentials: "omit",
  });
  if (!response.ok) throw new Error("无法读取下载版本");
  return response.json();
}

function DownloadPanel({ id }: { id: string }) {
  const { data, isPending } = useQuery({
    queryKey: ["app-downloads"],
    queryFn: ({ signal }) => loadManifest(signal),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  function info(item?: Installer) {
    if (isPending) return "正在读取版本…";
    if (typeof item?.version !== "string" || !Number.isSafeInteger(item.size) || item.size <= 0) {
      return "版本信息暂不可用";
    }
    return `${item.version} · ${(item.size / 1024 ** 2).toFixed(1)} MB`;
  }

  // Keep the direct links usable even when the metadata request times out.
  return (
    <div className="absolute top-full right-0 z-50 w-[19.5rem] pt-2.5" id={id} role="region" aria-label="下载游戏点子">
      <div className="max-h-[calc(100dvh-5rem)] overflow-y-auto border-[3px] bg-white text-left text-sm font-bold shadow-block">
        <div className="flex items-center gap-3 p-3.5">
          <div className="text-center text-xs font-extrabold">
            <img src={qr} alt="安卓版 APK 下载二维码" width="123" height="123" className="outline-2" />
            <p className="mt-2">安卓手机扫码下载</p>
          </div>
          <div className="flex-1">
            <h3 className="text-xl font-black">Android</h3>
            <p className="mt-0.5 text-muted">{info(data?.android)}</p>
            <a className="key mt-3 w-full bg-accent" href={origin + "/android/latest.apk"}>
              <Download size={17} aria-hidden="true" />下载 APK
            </a>
            <p className="mt-3 text-xs text-muted">Android 8.0+ · 调试签名</p>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 border-t-2 bg-inset px-3.5 py-3">
          <div>
            <h3 className="text-xl font-black">iOS <span className="text-sm">17+</span></h3>
            <p className="mt-0.5 text-muted">{info(data?.ios)}</p>
            <p className="mt-2 text-xs">未签名，需自行签名后安装</p>
          </div>
          <a className="key" href={origin + "/ios/latest.ipa"}>
            <Download size={17} aria-hidden="true" />下载 IPA
          </a>
        </div>
      </div>
    </div>
  );
}

export function AppDownload() {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<"hover" | "pinned" | null>(null);

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (root.current?.contains(document.activeElement)) button.current?.focus();
      setOpen(null);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="hidden lg:block [@media(pointer:coarse)]:hidden"
      onPointerEnter={e => { if (e.pointerType === "mouse" && !open) setOpen("hover"); }}
      onPointerLeave={() => {
        if (open === "hover" && !root.current?.contains(document.activeElement)) setOpen(null);
      }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(null); }}
    >
      <button
        ref={button}
        type="button"
        className="key bg-accent"
        aria-expanded={!!open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(open === "pinned" ? null : "pinned")}
      >
        <Smartphone size={18} strokeWidth={2.5} aria-hidden="true" />
        下载 APP
        <ChevronDown size={16} className={open ? "rotate-180" : ""} aria-hidden="true" />
      </button>
      {open && <DownloadPanel id={id} />}
    </div>
  );
}
