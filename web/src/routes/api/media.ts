import { createFileRoute } from "@tanstack/react-router";

const ALLOWED_HOSTS = new Set(["video.twimg.com", "pbs.twimg.com"]);

export const Route = createFileRoute("/api/media")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const target = new URL(request.url).searchParams.get("u");
        let parsed: URL;
        try {
          parsed = new URL(target ?? "");
        } catch {
          return new Response("bad url", { status: 400 });
        }
        if (parsed.protocol !== "https:" || !ALLOWED_HOSTS.has(parsed.hostname)) {
          return new Response("host not allowed", { status: 400 });
        }

        const headers = new Headers({
          "user-agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          accept: "*/*",
          referer: "https://x.com/",
        });
        const range = request.headers.get("range");
        if (range) headers.set("range", range);

        const upstream = await fetch(parsed, { headers, signal: AbortSignal.timeout(30_000) });
        const out = new Headers();
        for (const name of ["content-type", "content-length", "content-range", "accept-ranges"]) {
          const value = upstream.headers.get(name);
          if (value) out.set(name, value);
        }
        out.set("cache-control", "public, max-age=86400");
        return new Response(upstream.body, { status: upstream.status, headers: out });
      },
    },
  },
});
