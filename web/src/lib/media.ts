// Decimal MB. This is a write limit only. Existing larger objects remain playable.
export const maxVideoBytes = 20_000_000;

// Shared with the Mac mini synchronizer. Only these public asset paths are eligible.
// An X delivery tag can vary between posts without changing the file.
export function mediaKeys(raw: string | null) {
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const path = url.pathname;
  if (url.hostname === "video.twimg.com") {
    const match = /^\/(?:(?:amplify_video|ext_tw_video)\/(\d{1,30})\/(?:pu\/)?vid\/(?:avc1\/)?\d{1,5}x\d{1,5}|tweet_video)\/([\w-]{1,100})\.mp4$/.exec(path);
    if (!match) return null;
    const key = "v1/v-" + (match[1] ?? "tweet") + "-" + match[2];
    return { file: key + ".mp4", preview: key + ".webp", video: true };
  }
  if (url.hostname === "pbs.twimg.com") {
    const match = /^\/media\/([\w-]{1,100})(?:\.(?:jpe?g|png|webp))?$/i.exec(path);
    if (!match) return null;
    const key = "v1/i-" + match[1];
    return { file: key + ".webp", preview: "v1/t-" + match[1] + ".webp", video: false };
  }
  return null;
}

export function mediaLinks(raw: string | null) {
  const keys = mediaKeys(raw);
  const base = "https://media.gameidea.net/";
  return keys ? { file: base + keys.file, preview: base + keys.preview } : null;
}
