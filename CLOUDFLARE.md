# 游戏点子 Cloudflare 运维说明

项目采用 Cloudflare CLI 的 Workers Static Assets 模式，同一个域名提供静态文件和 API。生产 Worker 和 D1 均名为 `ke-wan-ji`。绑定见 [cloudflare.config.ts](cloudflare.config.ts)，其中只包含数据库标识，不包含写入密钥。

## 本地启动

需要 Node.js 24、npm 和已安装的 Cloudflare `cf` CLI。使用项目根目录。建议把依赖和本地模拟器数据放在本机磁盘上，网络共享目录对 SQLite 锁和小文件读写的支持可能不同。

```sh
npm ci
npm test
npm run db:local
(umask 077; set -C; printf 'SAVE_API_KEY=%s\n' "$(openssl rand -hex 32)" > .dev.vars)
npm run dev
```

已有本地密钥时跳过生成命令。另一个终端运行 `npm run seed:local`，再访问 [本地目录](http://127.0.0.1:8788/)。模拟器使用本地 D1，不会把测试数据写入线上。

## 批量写入日志

在仓库根目录运行以下任一命令。使用已登录且有日志读取权限的 Cloudflare CLI（`cf`），无需写入密钥。

```sh
npm run logs:imports        # 最近 24 小时
npm run logs:imports -- 48  # 最近 48 小时，可指定 1 至 168 小时
```

命令只查询线上 Worker `ke-wan-ji` 的 `save_batch` 事件，按北京时间倒序显示每批的提交、成功和重复忽略条数，末行汇总本次返回的批次。可查范围受 Cloudflare 日志保留期限限制。若结果被截断，可缩短时间范围。

也可打开 [Cloudflare 线上日志](https://dash.cloudflare.com/?to=/:account/workers/services/view/ke-wan-ji/production/observability/logs)，选择时间范围，在事件视图筛选 `event = save_batch`。若进入账号选择页，选择对应账号，再从 Workers & Pages → ke-wan-ji → Observability → Logs 进入。

记录从日志功能发布后开始，无法回查更早的批次。每次 `POST /save` 成功提交 D1 事务后记录一条；鉴权失败、校验失败和事务失败均不计入。以下为示例。

```json
{"event":"save_batch","timestamp":"2026-12-26T08:30:00.123Z","received":25,"added":18,"skipped":7}
```

`timestamp` 是本批写入时间，使用 UTC，精确到毫秒，与接口返回的 `last_updated` 一致。上例中，本批收到 25 条，成功新增 18 条，因 `postid` 重复忽略 7 条。重复包括库中已有和同批内重复。整批都重复时也会记录，`added` 为 0。

## 发布入口

日常发布请按 [双平台部署手册](DEPLOY.md) 操作。GitHub Actions 统一更新 Cloudflare 和 Render。以下命令只在需要维护 Cloudflare 时使用，彼此独立，日常发布无需依次执行。

## 生产迁移

只有新增迁移时才执行。先检查 [migrations](migrations) 中的待执行 SQL，在本地运行 `npm run db:local` 验证，确认备份可用、迁移兼容当前线上代码。用已有的 `cf` CLI 核对账号和 [生产数据库绑定](cloudflare.config.ts)，在依赖新结构的提交进入 `main` 前应用迁移。

```sh
cf auth whoami
npm run db:remote
```

## 单独发布 Cloudflare

仅在需要单独修复 Worker 时使用。从目标提交的干净工作副本运行，保留首页的版本标记并复用已有 Worker Secret。此操作不会更新 Render，完成后按部署手册恢复双平台版本一致。

```sh
cf auth whoami
GITHUB_SHA="$(git rev-parse HEAD)" npm run deploy
```

## 初始化或轮换写入密钥

本机私有文件 `$HOME/.config/ke-wan-ji/save.env` 保存单行 `SAVE_API_KEY=...`。仅在初始化或轮换时使用下列命令，执行前核对账号、目标提交与密钥来源，同步更新外部调用方。普通发布复用已部署的密钥。

```sh
GITHUB_SHA="$(git rev-parse HEAD)" npm run build &&
  cf deploy --prebuilt --no-provision --secrets-file "$HOME/.config/ke-wan-ji/save.env"
```

生产数据库已建好，迁移按记录增量执行。新建独立环境时，使用 `cf d1 create --name <新库名>`，同时更新配置中的 Worker 名称、数据库名称、ID 及 package.json 中两条迁移命令。生产已部署内容不受本地构建影响。

## 数据备份和恢复

D1 自带 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) 时间点恢复，免费计划可回溯 7 天。额外的逻辑备份仅包含公开游戏数据和时间信息。导出时检查总量与重复 ID，文件已存在时拒绝覆盖。

```sh
node scripts/export.mjs https://ke-wan-ji.yiche.workers.dev catalog.json
node --env-file=.dev.vars scripts/seed.mjs http://127.0.0.1:8788 catalog.json
```

第二条命令用于向本地 D1 恢复。脚本按 25 条一批调用接口，已存在的 ID 会被跳过。生产恢复前先在本地校验。大批量回填需分日安排，观察 D1 的写入行数。修改原始迁移不会更新已有数据库，请新增编号迁移。

[定时导出工作流](.github/workflows/scheduled-check.yml) 每天 UTC 06:17 计划运行，从公开 API 读取数据，无需生产写入密钥。在 [导出记录](https://github.com/tvgh/game-ideas-store/actions/workflows/scheduled-check.yml) 选择成功的运行，下载保留 7 天的 `game-ideas-d1` 构件，解压后得到 `catalog.json`。R2 未启用。

## 容量和媒体

以当前 25 条数据为样本，按不同 ID 和时间模拟 10 万条，含标签、全文索引的本地 SQLite 约 264 MB。实际占用取决于文本、标签、插入顺序和数据库碎片。不要将这个结果视作容量保证。D1 免费单库上限为 500 MB，每日 500 万行读、10 万行写。每天 1 万次查询时，平均每次预算约 500 行，还需扣除备份和其他访问。关注 D1 的 rows_read、rows_written、存储量和 Workers CPU 时间。

媒体由浏览器直连外部链接，失败时可打开详情中的原帖。Worker 不代理或保存第三方视频。旧版 Render 与 D1 相互独立。切换采集任务时要更新目标 URL 和密钥，并核对切换期间新增的记录。
