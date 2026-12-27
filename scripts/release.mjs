import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const repo = "tvgh/game-ideas-store";
const sites = ["https://www.gameidea.net", "https://ke-wan-ji.yiche.workers.dev", "https://ke-wan-ji.onrender.com"];

function run(command, args, live = false) {
  const result = spawnSync(command, args, {
    encoding: "utf8", stdio: live ? "inherit" : ["ignore", "pipe", "inherit"],
    timeout: live ? 600_000 : 60_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0]} 未成功，请检查上方提示。`);
  return result.stdout ?? "";
}

const git = (...args) => run("git", args).trimEnd();
const gh = (...args) => run("gh", [...args, "-R", repo]).trim();
const files = (...args) => git(...args, "-z").split("\0").filter(Boolean);
const remoteHead = () => git("ls-remote", "--exit-code", "origin", "refs/heads/main").split("\t")[0];

export function dataOnly(paths) {
  return paths.length > 0 && paths.every((path) => /^ideas(?:-[^/]*)?\.json$/.test(path));
}

function checkPaths(paths, configReady) {
  for (const path of paths) {
    if (/(^|\/)(\.env.*|\.dev\.vars.*|\.npmrc|id_rsa|id_ed25519|credentials\.json|.*\.(env|pem|key|p12))$/i.test(path)) {
      throw new Error(`疑似凭据文件 ${path}，请先排除。`);
    }
    if (!configReady && (path.startsWith("migrations/") || path === "render.yaml")) {
      throw new Error(`涉及 ${path}，请按 DEPLOY.md 第 4 节处理后加 --config-ready。`);
    }
  }
}

function listRuns(sha) {
  return JSON.parse(gh("run", "list", "-w", "ci.yml", "-b", "main", "--commit", sha,
    "--json", "databaseId,event,headSha,status,conclusion,url"))
    .filter((r) => r.headSha === sha && ["push", "workflow_dispatch"].includes(r.event));
}

async function waitForCI(sha, pushed) {
  let runs = listRuns(sha);
  let current = pushed ? runs.find((r) => r.event === "push") : runs[0];
  let matches = (r) => r.event === "push";
  if (!pushed && (!current || (current.status === "completed" && current.conclusion !== "success"))) {
    if (remoteHead() !== sha) throw new Error("远端 main 已变化，停止重发。");
    const previous = new Set(runs.map((r) => r.databaseId));
    const output = gh("workflow", "run", "ci.yml", "--ref", "main");
    const id = output.match(/\/actions\/runs\/(\d+)/)?.[1];
    matches = (r) => r.event === "workflow_dispatch" &&
      (id ? String(r.databaseId) === id : !previous.has(r.databaseId));
    current = undefined;
    console.log("已请求重新发布当前 main。");
  }

  const start = Date.now();
  while (!current && Date.now() - start < 120_000) {
    await delay(5000);
    current = listRuns(sha).find(matches);
  }
  if (!current) throw new Error("未找到对应的 CI，请检查 GitHub Actions 后重试。");
  console.log("CI", current.url);
  while (current.status !== "completed") {
    if (Date.now() - start > 30 * 60_000) throw new Error("等待 CI 超时，可通过上方链接查看进度。");
    await delay(10_000);
    current = JSON.parse(gh("run", "view", String(current.databaseId),
      "--json", "databaseId,headSha,status,conclusion"));
  }
  if (current.headSha !== sha || current.conclusion !== "success") {
    throw new Error(`CI 未通过 (${current.conclusion})，请查看上方运行记录。`);
  }
}

export async function checkSite(site, sha) {
  async function read(path) {
    const response = await fetch(site + path, { signal: AbortSignal.timeout(20_000), redirect: "error" });
    if (!response.ok) throw new Error(`${path} HTTP ${response.status}`);
    return response.text();
  }
  const html = await read("/?revision=" + sha);
  if (!html.includes(`name="revision" content="${sha}"`)) throw new Error("首页版本不匹配");
  const { store_path, total, last_updated } = JSON.parse(await read("/stats"));
  const page = JSON.parse(await read("/ideas?limit=3&fresh=1"));
  if (store_path !== "d1:ideas" || !Number.isSafeInteger(total) || total < 0 || page.total !== total ||
      !Array.isArray(page.ideas) || page.ideas.length !== Math.min(total, 3) ||
      !page.ideas.every((idea) => typeof idea.postid === "string" && /^\d{1,30}$/.test(idea.postid))) {
    throw new Error("D1 统计或列表数据异常");
  }
  return { total, last_updated, ids: page.ideas.map((idea) => idea.postid) };
}

export async function verifySites(sha) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const results = await Promise.allSettled(sites.map((site) => checkSite(site, sha)));
    const snapshots = new Set();
    for (const [i, result] of results.entries()) {
      if (result.status === "rejected") console.warn(sites[i], result.reason.message);
      else {
        snapshots.add(JSON.stringify(result.value));
        console.log(sites[i], result.value);
      }
    }
    if (results.every((r) => r.status === "fulfilled") && snapshots.size === 1) return;
    if (attempt < 3) await delay(5000);
  }
  throw new Error("三个入口的版本或读取结果未全部通过一致性检查。");
}

async function release() {
  const { values, positionals } = parseArgs({
    options: { "dry-run": { type: "boolean" }, "config-ready": { type: "boolean" } },
    allowPositionals: true,
  });
  const message = positionals[0] ?? `发布游戏点子 ${new Date().toISOString()}`;
  if (positionals.length > 1 || !message.trim() || /\[(?:skip (?:ci|actions)|(?:ci|actions) skip|no ci)\]|skip-checks:/i.test(message)) {
    throw new Error('用法 npm run release -- [--dry-run] [--config-ready] "提交说明"，请勿跳过 CI。');
  }
  if (git("branch", "--show-current") !== "main") throw new Error("请在 main 分支发布。");
  for (const flag of [[], ["--push"]]) {
    const url = git("remote", "get-url", "--all", ...flag, "origin").replace(/\.git$/, "");
    if (![`https://github.com/${repo}`, `git@github.com:${repo}`, `ssh://git@github.com/${repo}`].includes(url)) {
      throw new Error(`origin 必须唯一指向 ${repo}。`);
    }
  }
  for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge"]) {
    if (existsSync(git("rev-parse", "--git-path", marker))) throw new Error("请先完成正在进行的 Git 操作。");
  }

  const dry = values["dry-run"];
  if (!dry) git("fetch", "origin", "main");
  const base = dry ? remoteHead() : git("rev-parse", "FETCH_HEAD");
  if (git("merge-base", base, "HEAD") !== base) throw new Error("本地未包含最新 origin/main，请先同步。");
  const pending = files("status", "--porcelain=v1", "--no-renames", "-uall");
  const ahead = git("log", "--oneline", base + "..HEAD");
  const paths = [...files("diff", "--name-only", "--no-renames", base, "HEAD"), ...pending.map((s) => s.slice(3))];
  if (ahead) console.log("待推送提交\n" + ahead);
  if (pending.length) console.log("待提交文件\n" + pending.join("\n"));
  checkPaths(paths, values["config-ready"]);
  const state = run("gh", ["api", `repos/${repo}/actions/workflows/ci.yml`, "--jq", ".state"]).trim();
  if (state !== "active") throw new Error("GitHub Actions 的 ci.yml 未启用。");
  if (dry) {
    console.log("预览结束，未暂存、提交、推送或触发工作流。");
    return;
  }

  if (pending.length) {
    if (!dataOnly(paths)) run("npm", ["test"], true);
    git("add", "-A");
    const staged = files("diff", "--cached", "--name-only", "--no-renames");
    checkPaths(staged, values["config-ready"]);
    if (staged.length) run("git", ["commit", "-m", message], true);
  }
  const sha = git("rev-parse", "HEAD");
  const pushed = base !== sha;
  const changes = files("diff", "--name-only", "--no-renames", pushed ? base : "HEAD^", sha);
  console.log("目标提交", sha);
  if (pushed) run("git", ["push", "origin", sha + ":refs/heads/main"], true);
  if (dataOnly(changes)) {
    console.log("仅旧服务 JSON 数据变更，跳过双站发布。");
    return;
  }
  await waitForCI(sha, pushed);
  await verifySites(sha);
  console.log("Cloudflare 和 Render 发布验收通过", sha);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  release().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
