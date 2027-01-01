# 游戏点子双平台部署手册

**默认发布方式**　向 [tvgh/game-ideas-store](https://github.com/tvgh/game-ideas-store) 的 `main` 推送一次。已有 [CI 工作流](.github/workflows/ci.yml) 负责测试、发布和初步验收。仅改动 Markdown、`docs/**`、根目录的 `ideas.json` 和 `ideas-*.json` 时跳过构建，包括这些文件的混合提交。已有成功部署且线上版本正确时，无需重复发布。

**按标签发布**　新建并推送 `web-v1.2.0` 会部署双站并热更新 App，`server-v1.2.0` 只部署双站，`ota-v1.2.0` 只发热更新。原生标签 `android-v1.2.0`、`ios-v1.2.0`、`app-v1.2.0` 和 `v1.2.0` 打包归档后自动更新[首页安装包下载](MOBILE.md#首页安装包下载)。[标签规则与操作示例](MOBILE.md#按标签正式发布) 列出各标签的产物、版本要求与验收方法。标签发布须核对标签名和提交，下面带 `-b main` 的命令仅查询分支发布。

| 目标 | 地址 | 用途 |
| --- | --- | --- |
| 主站 | [www.gameidea.net](https://www.gameidea.net/) | Cloudflare 自定义域名，需单独验收 |
| Cloudflare Worker | [ke-wan-ji.yiche.workers.dev](https://ke-wan-ji.yiche.workers.dev/) | React 静态资源、读写 API、D1 绑定 |
| Render 静态站 | [ke-wan-ji.onrender.com](https://ke-wan-ji.onrender.com/) · [部署记录](https://dashboard.render.com/static/srv-dcnlllu8bjmc73fsd12g) | 同一份前端，读取请求转发至 Worker |
| 旧版 Render Python 服务 | [game-ideas-store.onrender.com](https://game-ideas-store.onrender.com/) · [旧控制台](https://dashboard.render.com/web/srv-dcnj02cipgvc73cnfdb0/deploys) | 保留给旧调用方，不参与双平台发布 |

Worker 和 D1 都名为 `ke-wan-ji`，数据库通过 [cloudflare.config.ts](cloudflare.config.ts) 的 `DB` 绑定访问。Render 只转发 `/ideas`、`/ideas/*` 和 `/stats`。两个站点共用数据源，Worker 或 D1 故障会同时影响两站查询。

**写入地址**　外部系统使用 `POST https://ke-wan-ji.yiche.workers.dev/save`，按 [写入协议](README.md#外部系统写入) 发送 Bearer 凭据。Render 静态站的 `/save` 可能返回空的 HTTP 200，数据不会写入。调用方应检查 JSON 的 `status`、`backend`、`added` 和 `skipped`。日常发布验收使用只读请求。

## 1. 确定要发布的提交

媒体域名使用独立 Worker。CI 检查其构建，主站部署令牌仅发布原有站点。变更 `media-worker/` 时按[独立媒体服务说明](CLOUDFLARE.md#独立媒体服务)单独发布和验证。同步脚本更新需同时复制到 Mac mini。

在仓库根目录使用 Git、已登录的 GitHub CLI（`gh`）、Bash、curl 和 jq。下列命令在同一 Bash 会话中执行。先核对仓库、分支及工作区，保留其他人的未提交改动。

```bash
repo=tvgh/game-ideas-store
git remote get-url origin
git fetch origin main
git status --short --branch
git log -1 --oneline origin/main
git log --oneline origin/main..HEAD
gh auth status
```

在已确认归属的 NAS 目录遇到 Git 的 `dubious ownership` 时，可将单条命令的 `git` 换为 `git -c safe.directory="$PWD"`。不要全局放开所有目录。

- **有新提交**　确认 `HEAD` 包含最新 `origin/main`，且待推送内容均属于本次发布。需要合并审查时走 PR，合并后以实际的 `main` 提交为准。直接发布已确认的提交时执行下面这组命令。

```bash
sha=$(git rev-parse HEAD)
git merge-base --is-ancestor origin/main "$sha" && git push origin "$sha:refs/heads/main"
```

- **仅文档或旧服务数据**　推送后无需等待 CI 或手动补发。
- **已在 main**　使用 `sha=$(git rev-parse origin/main)`，先查询该提交的运行记录。已有排队或运行中的任务时等它结束。只有需要重发当前远端版本时才执行 `gh workflow run ci.yml --ref main -R "$repo"`。这条命令不会发布本地未推送的代码。
- **只做本地检查**　在干净工作副本中使用 Node.js 24，依次运行 `npm ci`、`npm test`、`npm run build:cloudflare`、`npm run build:render`、`diff -qr dist .cloudflare/output/v1/workers/default/assets`。本地开发见 [CLOUDFLARE.md](CLOUDFLARE.md)。

### Google 登录首次上线

仅在获准发布后执行，先完成以下准备再推送。普通发布复用已有绑定和表。

1. 按 [生产迁移](CLOUDFLARE.md#生产迁移) 核对趋势功能、认证表、收藏迁移 `0005_favorites.sql`、头像迁移 `0006_session_avatar.sql` 和备份恢复演练。核对 Google 生产项目的数据访问范围包含 `openid`、`userinfo.email` 和 `userinfo.profile`。确认生产构建中 `AUTH_ORIGIN` 固定为 `https://www.gameidea.net`，Google 生产客户端仅登记 `https://www.gameidea.net/api/auth/google/callback`。核对公开的[隐私政策](web/public/privacy.html)、[服务条款](web/public/terms.html)、支持邮箱和删除申请流程。
2. 首次配置或轮换时，按[登录方案](docs/google-login.md#16-一期发布与验收)在仓库外创建权限为 `0600` 的临时 JSON 文件。根据当前 CLI 的 secret 对象格式只写生产 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET`，不要包含 `SAVE_API_KEY`、开发值或整份环境文件。关闭命令跟踪，执行 `cf workers secrets bulk-edit --worker ke-wan-ji --secrets @"$secret_file"`，用后立即清理临时文件。用 `cf workers secrets list --worker ke-wan-ji` 确认三个名称。不在 Render、GitHub 构建变量或移动端配置 Google 凭据。
3. 在依赖新表的提交进入 main 前应用已核对的迁移。按常规流程发布双站，无需同步 Blueprint。回滚代码时保留新增表。若旧版本不执行清理任务，恢复新版后复查过期记录。
4. 三站验收后检查主站 `/privacy` 和 `/terms` 匿名直达，填入[生产品牌信息](https://console.cloud.google.com/auth/branding?project=gameidea-prod)，按[验证中心](https://console.cloud.google.com/auth/verification?project=gameidea-prod)要求完成审核与发布。开发项目继续使用 Testing。Testing 的测试用户列表不能充当本站访问控制。

## 2. 跟踪自动发布

按完整 SHA 查询 [CI 运行记录](https://github.com/tvgh/game-ideas-store/actions/workflows/ci.yml)。刚推送时可能需等待几秒。选择对应触发事件的运行 ID，手动重发时优先使用命令返回的运行链接。不要将较早的成功记录当作本次结果。

```bash
gh run list -R "$repo" -w ci.yml -b main --commit "$sha" --limit 5 \
  --json databaseId,event,headSha,status,conclusion,createdAt,url
```

将下方 `RUN_ID` 替换成上一步的数字 `databaseId`。若运行失败，用 `gh run view "$run" -R "$repo" --log-failed` 定位步骤。

```bash
run=RUN_ID
gh run watch "$run" -R "$repo" --exit-status
gh run view "$run" -R "$repo" --json headSha,conclusion,url
```

1. CI 安装锁定依赖、测试并比对两个构建目录。PR 只检查，普通开发分支推送不触发发布。手动运行 `ci.yml` 重发网站不会触发热更新。
2. CI 用 `cf deploy --prebuilt --no-provision` 发布已有 Worker，随后通过新静态站的 Deploy Hook 传入 `ref=<完整 SHA>`。Render 自己执行 `npm ci --include=dev && npm test && npm run build:render` 并发布 `dist`。`autoDeployTrigger: 'off'` 是预期设置，避免重复触发。
3. CI 最多等待 8 分钟，检查 Worker 域名和 Render 首页是否出现目标 SHA，以及两站 `/stats` 是否返回 D1 数据。Hook 请求成功仅代表 Render 收到了任务。
4. 推送到 `main` 的变更涉及 [前端构建输入](scripts/build-scope.mjs) 时，同一任务复用依赖和测试结果，在双站通过验收后发布 [App 热更新](MOBILE.md)。若仅此步骤失败，修复后可单独重试 `gh workflow run hot-update.yml --ref main`。

## 3. 验收三个入口

核对运行的 `headSha` 与目标 `sha` 一致、`conclusion` 为 `success`。再执行下面的只读检查，覆盖自定义域名。脚本在子 Shell 内遇错退出，保留当前终端。数据总量随业务变化，不固定为首次部署时的 25 条。

```bash
(
  set -euo pipefail
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]]
  for site in https://www.gameidea.net https://ke-wan-ji.yiche.workers.dev https://ke-wan-ji.onrender.com; do
    echo "Checking $site"
    curl -fsS --max-time 20 "$site/?revision=$sha" | grep -F "name=\"revision\" content=\"$sha\""
    curl -fsS --max-time 20 "$site/stats" | jq -e 'select(.store_path == "d1:ideas" and (.total | type == "number")) | {total,last_updated}'
    curl -fsS --max-time 20 "$site/ideas?limit=3&fresh=1" | jq -e 'select((.ideas | type) == "array") | [.ideas[].postid]'
  done
)
```

对照三站总量、更新时间和首批 ID。若恰逢新增记录，重新读取确认。涉及 UI 变更时再验证搜索、筛选、加载更多和详情。向用户报告目标提交、CI 链接、实际通过的入口及任何未解决的问题。

登录变更还需从三站各取一个首批 ID 检查 `/ideas/<ID>`。无 Cookie 请求主站 `GET /api/auth/me` 应返回两个空字段和 `Cache-Control: no-store`。用专用测试账号从卡片发起登录，验证收藏、刷新、Google 头像显示和悬停提示、昵称设置、取消收藏和退出，再分别从 Worker 备用站筛选页和 Render 详情页发起登录，确认返回主站原视图。备用站不读写会话，App 仍可匿名浏览和试玩。验证取消和失败不影响目录。不要记录浏览器 Cookie、授权链接或回调参数，线上不使用 `/save` 做验收。

## 4. 配置变更与故障处理

| 场景 | 操作 |
| --- | --- |
| 新增数据库迁移 | 先在本地验证并检查备份，按 [迁移说明](CLOUDFLARE.md#生产迁移) 在依赖新结构的代码发布前执行兼容旧版的迁移。CI 不会自动迁移。 |
| 修改 Render 构建、路由或环境变量 | 检查 [render.yaml](render.yaml)，在 [Blueprint](https://dashboard.render.com/blueprint/exs-dcnivgt9fdbs73e5q72g) 手动同步并核对变更范围。只更新预期服务，必要时重发最新 `main` 并重新验收。 |
| Worker 发布失败 | 检查构建日志、账号变量、单 Worker 令牌及现有 D1 绑定。不要用扩大权限、强制覆盖或新建数据库来处理普通错误。 |
| Worker 已更新，Render 版本落后 | 查看新静态站部署记录中 `Deploy Hook` 的提交和构建日志，核对钩子所属服务。修复后重发最新 `main`。 |
| 仅主域名失败 | 单独检查 `www.gameidea.net` 的 DNS、证书和 Worker 自定义域名绑定。CI 只验收两个平台默认域名。 |
| 需要回滚 | 两个平台不会自动一起回滚。先核对 D1 兼容性，使用 `git revert` 撤销目标代码变更，以新提交走同一发布流程。代码回滚不会还原 D1 数据。 |

### 凭据与备份

可用 `gh variable list -R "$repo"` 和 `gh secret list -R "$repo"` 核对配置名称。不要把密钥值或完整钩子 URL 放入文档、前端或日志。

| 配置 | 存放位置与作用 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub Actions 仓库变量，指定 Worker 所属账号 |
| `KE_WAN_JI_CF_API_TOKEN` | GitHub Actions Secret，仅允许发布 `ke-wan-ji`，以 `CLOUDFLARE_API_TOKEN` 传给发布步骤 |
| `KE_WAN_JI_RENDER_DEPLOY_HOOK` | GitHub Actions Secret，仅对应新静态站 `srv-dcnlllu8bjmc73fsd12g` |
| `SAVE_API_KEY` | Worker Secret 和外部写入方的服务端密钥，日常 CI 不读取、不上传 |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | 仅供主站 Worker 登录使用，日常 CI 不读取、不上传 |

[定时导出](https://github.com/tvgh/game-ideas-store/actions/workflows/scheduled-check.yml) 每天 UTC 06:17 计划运行，公开目录快照 `catalog.json` 放在 `game-ideas-d1` 构件中，保留 7 天。[备份与恢复](CLOUDFLARE.md#数据备份和恢复) 包含导出和本地恢复命令。

首次双平台验收记录为 [c16c4f2 的发布](https://github.com/tvgh/game-ideas-store/actions/runs/51934046516) 和 [首次导出](https://github.com/tvgh/game-ideas-store/actions/runs/51907869625)。日常部署按目标 SHA 查询最新记录。

---

## 附录 · 旧版 Render Python 服务

以下内容只供维护旧调用方。旧服务的 GitHub 存储与 D1 相互独立，日常发布跳过本节。

<details>
<summary>查看原有 GitHub 存储配置</summary>



### 存储方式
原有 Web Service 的本地文件可能在重启或重新部署后丢失。旧服务通过 GitHub 保存数据：第一个分片是 `ideas.json`，写满前切换到 `ideas-0002.json`、`ideas-0003.json`。超过 1 MB 的分片通过 Git blob 接口读取。仅更新这些数据文件的提交不会触发双平台 CI，也不会发布 Cloudflare Worker 或 Render 静态站 `ke-wan-ji`，并且不会将 JSON 导入 D1。代码、文档和工作流变更仍会发布这两个入口。

### 旧服务配置

构建和启动命令见 [render.yaml](render.yaml) 的 `game-ideas-store` 服务。原有环境变量如下。

   | Key              | Value                          |
   |------------------|--------------------------------|
   | STORE_BACKEND    | github                         |
   | GITHUB_TOKEN     | 仅保存在旧服务的环境变量中      |
   | GITHUB_OWNER     | tvgh                           |
   | GITHUB_REPO      | game-ideas-store               |
   | GITHUB_PATH      | ideas.json                     |
   | GITHUB_BRANCH    | main                           |

旧服务凭据仅需该仓库的 Contents 读写权限。读取、分片和缓存逻辑见 [ideas_store.py](ideas_store.py)。

</details>
