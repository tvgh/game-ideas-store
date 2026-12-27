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

[定时导出工作流](.github/workflows/scheduled-check.yml) 每天 UTC 06:17 计划运行，从公开 API 读取数据，无需生产写入密钥。在 [导出记录](https://github.com/tvgh/game-ideas-store/actions/workflows/scheduled-check.yml) 选择成功的运行，下载保留 7 天的 `game-ideas-d1` 构件，解压后得到 `catalog.json`。媒体同步使用独立的 R2 桶，不在这份快照内。

## 容量和媒体

以当前 25 条数据为样本，按不同 ID 和时间模拟 10 万条，含标签、全文索引的本地 SQLite 约 264 MB。实际占用取决于文本、标签、插入顺序和数据库碎片。不要将这个结果视作容量保证。D1 免费单库上限为 500 MB，每日 500 万行读、10 万行写。每天 1 万次查询时，平均每次预算约 500 行，还需扣除备份和其他访问。关注 D1 的 rows_read、rows_written、存储量和 Workers CPU 时间。

主站 Worker 和 Render 不转发视频。游戏 D1 保留原始链接。旧版 Render 与 D1 相互独立。切换采集任务时要更新目标 URL 和密钥，并核对切换期间新增的记录。

### 媒体费用和保护

总容量、提醒阈值、每日 A 类次数和单文件限制集中在 [media-limits.ts](web/src/lib/media-limits.ts)，使用十进制 GB、MB。调整后先发布媒体 Worker，再更新 Mac mini，并发布主站。同步脚本逐页核对云端配置，参数不一致时暂停，保留已有额度记录。Mac mini 在跨过每档阈值时记录日志并尝试发送系统通知。达到 40 GB 时保留读取和列目录能力，拒绝任何新增字节。

在本机仓库运行 `npm run media:budget`，使用现有 cf 登录状态只读查询媒体预算、存储桶公开状态和订阅。查看[账单](https://dash.cloudflare.com/?to=/:account/billing/billable-usage)确认实际用量。Cloudflare [预算告警](https://developers.cloudflare.com/billing/manage/budget-alerts/)在账户按量费用到达 1 美元时发送邮件，原有告警保留。告警不会停服，R2 暂无[按金额停用](https://developers.cloudflare.com/billing/manage/spend-management/)的开关。

| 本项目 | 防护 | R2 Standard 每月免费量 |
| --- | --- | --- |
| 存储 | 9 GB 和 35 GB 提醒，超出 40 GB 拒绝新增 | 10 GB 月 |
| A 类 | 上传和列目录合计每 UTC 日最多 5,000 次 | 100 万次 |
| B 类 | 每个媒体请求最多一次 R2 读取。Workers Free 账户每天共享 10 万请求 | 1,000 万次 |
| 公网传输 | 浏览器缓存一年，边缘缓存，按需播放 | R2 出站免流量费 |

按每个账期最多跨越 32 个 UTC 日期估算，本站路径的上界为 40 GB、16 万次 A 类和 320 万次 B 类。存储按账期内每日峰值的平均数计费。若整月存满 40 GB，扣除 10 GB 月免费量，预计每月 0.45 美元，调价后约 0.56 美元。按[官方价](https://developers.cloudflare.com/r2/pricing/)，超过免费量后的 A、B 类每百万次分别为 4.50、0.36 美元，按整计费单位向上取整。本订阅的标准存储超额费在 2027 年 3 月 15 日从 0.015 调整到 0.0185 美元/GB 月。以上不含其他桶、直连 S3、人工操作或本机电费。升级 Workers 套餐、开放存储桶或新增其他项目时需要重新核算。免费请求额度耗尽时，主站 API 和媒体都可能暂时不可用。

[媒体 Worker](media-worker/index.ts)只对外提供指定文件的 GET 和 HEAD。上传和列目录必须独立鉴权。每次先在专用 D1 中原子预留操作数和字节数，超额返回 429，记账失败返回 503。失败或中断的上传不自动退回额度。若预留值与实际存储相差很大，先暂停上传，核对所有对象、在途写入和历史账期峰值，再核销多预留的字节。不得清空预算表。缓存命中时无需回源。域名防盗链[规则](media-worker/firewall.json)拦截携带外站来源的请求，允许空来源，无法防止伪造来源。

### 独立媒体服务

媒体服务不使用主站 CI 的发布密钥。修改 `media-worker/` 或共享限额时需单独发布媒体 Worker。项目使用私有 R2 Standard 桶 `ke-wan-ji-media`（亚太）和独立的 D1 `ke-wan-ji-media-budget`。禁止给桶绑定公网域名或打开 r2.dev。`media.gameidea.net` 绑定到媒体 Worker，关闭 workers.dev 和预览。新建空环境时先在专用 D1 执行 [budget.sql](media-worker/budget.sql)，仅空桶可从零记账。不得对游戏库执行该文件。

```sh
cd media-worker
../node_modules/.bin/tsc --noEmit
../node_modules/.bin/vite build
cf deploy --prebuilt --no-provision --dry-run
cf deploy --prebuilt --no-provision
```

首次发布或轮换凭据时，最后一条命令追加 `--secrets-file "$HOME/.config/ke-wan-ji/media-upload.env"`。文件仅含 `MEDIA_SYNC_TOKEN`，由 32 字节安全随机数生成 64 位十六进制字符串。Mac mini 上的同名文件通过 SSH 传递，双方权限 600。不要复用主站写入密钥。禁止在仓库、构建目录或日志保存凭据。

### Mac mini 媒体同步

[同步脚本](scripts/media-sync.mjs)读取主站公开目录，只处理[允许的路径](web/src/lib/media.ts)，包括 `video.twimg.com` 的 MP4 和 `pbs.twimg.com/media` 的图片。仅同步有权再分发的内容。两个前端共享同一份路径规则，详情保留原始链接。

Mac mini 使用 Node.js 24、Homebrew 的 `ffmpeg` 和 `webp`。将 `scripts/media-sync.mjs`、`scripts/media-convert.mjs`、`scripts/install-media.sh`、`web/src/lib/media.ts`、`web/src/lib/media-limits.ts` 按原目录结构复制到 `~/.local/share/ke-wan-ji-media/`，目录权限 700。使用安装时的 Node 绝对路径，升级 Node 后重新安装任务。更新时先暂停任务，再同步脚本和路径规则。

```sh
cd ~/.local/share/ke-wan-ji-media
# pilot.txt 每行一个原始链接，最多 10 条
node scripts/media-sync.mjs --pilot pilot.txt --prepare-only
node scripts/media-sync.mjs --pilot pilot.txt
# 核对 HTTP 206、Content-Range、Content-Type、Cache-Control 和实际播放
curl -fsS -D - -o /dev/null --range 0-1023 https://media.gameidea.net/v1/v-2136682062593826816-DBVmRlbCjIqeHwf9.mp4
bash scripts/install-media.sh --check
bash scripts/install-media.sh --enable
launchctl print "gui/$(id -u)/net.gameidea.media"
tail -n 30 sync.log errors.log
```

用户登录后 LaunchAgent 每 10 分钟检查一次 `/stats`。总量变化时重新分页读取目录，覆盖补录的旧帖子。总量不变时每天核对一次。按文件名去重，最多同时转码两条。超过 50 个待同步条目时使用六个并发任务，其余时间只用两个。视频源上限 100 MB，图片源上限 24 MB。使用 VideoToolbox 压缩至最高 720p，兼容的低码率视频直接复制视频流。上传成功后清理缓存，失败一小时后重试，持续失败则间隔一天。达到阈值时写入日志并尝试发送 macOS 通知。

新增视频先用 HEAD 读取原片大小。超过 100,000,000 字节的文件只在 Mac mini 的 `state.json` 中记录 `originalOnly`，不下载、转码、制作封面或上传。无法确定大小时暂缓，稍后重试。没有本站封面时，详情页点击「播放原始视频」后才直接访问原站，受访客网络可达性限制。已上传的视频保持不变。

原片不超过 100 MB 的视频按转码后 MP4 的实际大小判断，封面单独计入总容量。文件恰好 20,000,000 字节时允许上传，超过时只上传 WebP 封面并在 R2 对象的自定义元数据中标记 `previewOnly=1`。媒体 Worker 也会在预留额度前拒收超过上限的 MP4。已上传的大视频照常播放。详情页通过封面的 HEAD 响应读取标记，仅封面时保留原始链接，不加载视频。跳过上传可节省存储和播放流量，仍需下载原片和首次转码。

手动复查可运行 `node scripts/media-sync.mjs --sync --force`，仍执行容量保护，跳过已标记的封面和 `state.json` 中 `ignored` 数组列出的文件。临时排除或恢复条目时，先暂停任务，再编辑这个数组，值为主文件的对象键，如 `v1/v-123-example.mp4`。恢复后再运行手动复查。

暂停至下次登录可用 `launchctl bootout "gui/$(id -u)/net.gameidea.media"`。长期停用时在暂停后移走 `~/Library/LaunchAgents/net.gameidea.media.plist`。已上传媒体可独立访问。回退前端按部署手册操作，保留存储桶和域名供已缓存页面使用。
