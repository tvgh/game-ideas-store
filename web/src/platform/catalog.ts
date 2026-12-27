const site = "https://www.gameidea.net";
const mobile = import.meta.env?.MODE === "mobile";

export function shareUrl(path: string) {
  return new URL(path, mobile ? site : window.location.origin).href;
}

export async function catalogFetch(path: string, signal: AbortSignal) {
  if (!mobile) return fetch(path, { signal });
  // Only public reads go through the native transport. No write credential in the app.
  signal.throwIfAborted();
  const { CapacitorHttp } = await import("@capacitor/core");
  const result = await CapacitorHttp.get({
    url: site + path,
    connectTimeout: 10000,
    readTimeout: 15000,
    disableRedirects: true,
  });
  signal.throwIfAborted();
  return Response.json(result.data, { status: result.status });
}
