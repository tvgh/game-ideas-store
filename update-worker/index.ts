// A dedicated, read-only public endpoint. Publishing uses the R2 API separately.
export default {
  async fetch(request: Request, env: { UPDATES: R2Bucket }) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    const key = new URL(request.url).pathname.slice(1);
    const manifest = key === "latest.json";
    if (!manifest && !/^[a-f0-9]{64}\.zip$/.test(key)) return new Response(null, { status: 404 });
    const object = await env.UPDATES.get(key);
    if (!object) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
    return new Response(request.method === "HEAD" ? null : object.body, {
      headers: {
        "Content-Type": manifest ? "application/json" : "application/zip",
        "Cache-Control": manifest ? "no-store" : "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
};
