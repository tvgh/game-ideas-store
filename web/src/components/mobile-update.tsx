import { useState, type ReactElement } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { LoaderCircle, X } from "lucide-react";
import type { checkForUpdate } from "../platform/mobile";

type Status = Awaited<ReturnType<typeof checkForUpdate>> | "checking" | "applying";
const messages: Record<Status, string> = {
  checking: "正在检查更新。如有新版本，将自动下载，请保持应用打开。",
  latest: "已是最新版本。",
  ready: "更新已下载。立即生效会重新加载应用，也可以稍后切到后台自动更新。",
  applying: "正在应用更新…",
  busy: "更新包正在处理中，请稍后再检查。",
  interrupted: "上次下载中断了，可以重新下载。",
  blocked: "此版本未能正常启用，已保留当前版本。请等待下一版。",
  incompatible: "当前安装包不支持此更新，请安装新版 App。",
  invalid: "版本信息或更新包校验失败，已保留当前版本。",
  failed: "更新未完成，请检查网络后重试。",
};

export function MobileUpdate({ children }: { children: ReactElement }) {
  const [status, setStatus] = useState<Status>("checking");
  const [build, setBuild] = useState<number>();
  const waiting = status === "checking" || status === "applying";
  const retry = ["busy", "interrupted", "invalid", "failed"].includes(status);

  async function run(apply = false) {
    setStatus(apply ? "applying" : "checking");
    try {
      const mobile = await import("../platform/mobile");
      setBuild(mobile.currentBuild);
      if (apply) await mobile.applyUpdate();
      else setStatus(await mobile.checkForUpdate(true));
    } catch {
      setStatus("failed");
    }
  }

  return (
    <Dialog.Root onOpenChange={(open) => { if (open) void run(); }}>
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content className="modal max-w-sm">
          <div className="flex items-center justify-between border-b-4 bg-accent p-4">
            <Dialog.Title className="text-xl font-black">应用更新</Dialog.Title>
            <Dialog.Close className="key key-square" aria-label="关闭"><X size={20} /></Dialog.Close>
          </div>
          <div className="space-y-4 p-5">
            <Dialog.Description className="text-sm font-semibold text-muted">
              当前构建版本 {build || "—"}
            </Dialog.Description>
            <p role="status" className="flex items-start gap-2 font-semibold">
              {waiting && <LoaderCircle aria-hidden="true" className="mt-1 size-4 shrink-0 animate-spin" />}
              {messages[status]}
            </p>
            {status === "ready" || retry ? (
              <button type="button" className="key key-dark w-full" onClick={() => void run(status === "ready")}>
                {status === "ready" ? "立即生效" : "重试"}
              </button>
            ) : !waiting && (
              <Dialog.Close className="key w-full">知道了</Dialog.Close>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
