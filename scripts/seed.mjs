import { readFile } from "node:fs/promises";

const base = new URL(process.argv[2]);
const { SAVE_API_KEY } = process.env;
if (!SAVE_API_KEY) throw new Error("Missing SAVE_API_KEY");
if (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname)) {
  throw new Error("Use HTTPS outside localhost");
}
const file = await readFile(process.argv[3] ?? "ideas.json", "utf8");
const data = JSON.parse(file, (key, value, context) =>
  key === "postid" && typeof value === "number" ? context.source : value,
);
if (!Array.isArray(data.ideas)) throw new Error("Missing ideas");
const ordered = data.ideas.toReversed();
for (let i = 0; i < ordered.length; i += 25) {
  const response = await fetch(new URL("/save", base), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + SAVE_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      generated_at: data.last_generated_at ?? data.generated_at,
      window: data.window,
      ideas: ordered.slice(i, i + 25),
    }),
  });
  if (!response.ok) throw new Error("Import stopped at row " + i + ", HTTP " + response.status);
  const { added, updated, skipped, total } = await response.json();
  console.log({ added, updated, skipped, total });
}
