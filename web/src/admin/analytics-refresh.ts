const DAY = 86_400_000;

// Only quota runs on a clock. Expire an in-flight request at UTC midnight,
// even if a manual refresh started just before the reset.
export function watchReport(
  doc: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">,
  quota: boolean,
  load: (signal: AbortSignal, manual: boolean) => Promise<void>,
) {
  let timer: ReturnType<typeof setTimeout>;
  let current: AbortController | undefined;
  let day = 0;
  let stopped = false;

  function cancel() {
    clearTimeout(timer);
    current?.abort();
    current = undefined;
  }

  function refresh(manual = false) {
    if (stopped || (quota && doc.hidden)) return;
    const now = Date.now();
    const today = Math.floor(now / DAY);
    if (quota && day !== today) cancel();
    day = today;
    if (quota) {
      clearTimeout(timer);
      timer = setTimeout(refresh, Math.min(60_000, (day + 1) * DAY - now));
    }
    if (current) return;
    const controller = new AbortController();
    current = controller;
    void load(controller.signal, manual).finally(() => {
      if (current === controller) current = undefined;
    });
  }

  function visibility() {
    if (doc.hidden) cancel();
    else refresh();
  }

  if (quota) doc.addEventListener("visibilitychange", visibility);
  refresh();
  return {
    refresh: () => refresh(true),
    stop() {
      stopped = true;
      doc.removeEventListener("visibilitychange", visibility);
      cancel();
    },
  };
}
