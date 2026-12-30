import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { CapacitorUpdater } from "@capgo/capacitor-updater";
import { stageRelease, verifyRelease } from "./release";
import config from "../../../mobile.json";

async function checkUpdate() {
  const info = await App.getInfo();
  if (info.version !== config.native) return;
  const response = await CapacitorHttp.get({
    url: config.origin + "/latest.json",
    connectTimeout: 5000,
    readTimeout: 5000,
    disableRedirects: true,
  });
  if (response.status !== 200) return;
  const build = Number(document.querySelector<HTMLMetaElement>('meta[name="mobile-build"]')?.content);
  if (!Number.isSafeInteger(build)) return;
  const release = await verifyRelease(response.data, info.version, build, config.pin);
  if (release) await stageRelease(CapacitorUpdater, release, config.origin);
}

export async function startMobile() {
  if (!Capacitor.isNativePlatform()) return;
  // Mounting the catalog counts as ready even when offline. A startup crash must not be acknowledged.
  await CapacitorUpdater.notifyAppReady();
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>('a[target="_blank"]');
    if (!link) return;
    event.preventDefault();
    if (link.protocol === "https:" || link.protocol === "http:") {
      void Browser.open({ url: link.href }).catch(() => window.open(link.href, "_blank", "noopener"));
    }
  });
  if (Capacitor.getPlatform() === "android") {
    await App.addListener("backButton", ({ canGoBack }) => {
      const menu = "hidePopover" in HTMLElement.prototype ? document.querySelector<HTMLElement>("[popover]:popover-open") : null;
      if (menu) return menu.hidePopover();
      const state = window.history.state as { fromGallery?: boolean; gameDepth?: number } | null;
      if (
        canGoBack &&
        new URLSearchParams(window.location.search).has("game") &&
        (state?.fromGallery || (state?.gameDepth ?? 0) > 0)
      ) {
        history.back();
      } else if (document.querySelector('[role="dialog"]')) {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      } else if (canGoBack) history.back();
      else void App.minimizeApp();
    });
  }
  let checking = false;
  async function refresh() {
    if (checking) return;
    checking = true;
    try {
      await checkUpdate();
    } catch {
      // Missing network or a bad download must never block startup.
      console.warn("暂时无法检查应用更新，继续使用当前版本");
    } finally {
      checking = false;
    }
  }
  await App.addListener("resume", refresh);
  void refresh();
}
