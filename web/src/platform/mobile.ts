import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { CapacitorUpdater } from "@capgo/capacitor-updater";
import { stageRelease, verifyRelease } from "./release";
import config from "../../../mobile.json";

type UpdateResult = Awaited<ReturnType<typeof stageRelease>> | "latest" | "incompatible" | "failed";

export const currentBuild = Number(document.querySelector<HTMLMetaElement>('meta[name="mobile-build"]')?.content);

async function checkUpdate(manual: boolean): Promise<UpdateResult> {
  const info = await App.getInfo();
  if (info.version !== config.native) return "incompatible";
  const response = await CapacitorHttp.get({
    url: config.origin + "/latest.json",
    connectTimeout: 5000,
    readTimeout: 5000,
    disableRedirects: true,
  });
  if (response.status !== 200) return "failed";
  if (!Number.isSafeInteger(currentBuild) || currentBuild <= 0) return "invalid";
  // Verify even an older manifest before telling the user the app is up to date.
  const release = await verifyRelease(response.data, info.version, 0, config.pin);
  if (!release) return "invalid";
  if (release.build <= currentBuild) return "latest";
  return stageRelease(CapacitorUpdater, release, config.origin, manual);
}

let inFlight: Promise<UpdateResult> | undefined;
export async function checkForUpdate(manual = false): Promise<UpdateResult> {
  // Startup, resume and the button must never download the same bundle concurrently.
  if (inFlight) {
    const result = await inFlight;
    if (manual && result === "interrupted") return checkForUpdate(true);
    return result;
  }
  inFlight = checkUpdate(manual)
    .catch(() => "failed" as const)
    .finally(() => { inFlight = undefined; });
  return inFlight;
}

export const applyUpdate = () => CapacitorUpdater.reload();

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
  const refresh = () => { void checkForUpdate(); };
  await App.addListener("resume", refresh);
  refresh();
}
