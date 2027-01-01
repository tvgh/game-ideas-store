# 游戏点子 Cloudflare 运维说明

项目采用 Cloudflare CLI 的 Workers Static Assets 模式，同一个域名提供静态文件和 API。生产 Worker 和 D1 均名为 `ke-wan-ji`。[绑定配置](cloudflare.config.ts) 声明数据库、认证域名、限流、定时任务与密钥名称，不含密钥值。

## 本地启动

需要 Node.js 24、npm 和已安装的 Cloudflare `cf` CLI。使用项目根目录。建议把依赖和本地模拟器数据放在本机磁盘上，网络共享目录对 SQLite 锁和小文件读写的支持可能不同。

```sh
npm ci
npm test
npm run db:local
(umask 077; set -C; printf 'SAVE_API_KEY=%s\n' "$(openssl rand -hex 32)" > .dev.vars)
npm run dev
```

已有本地密钥时跳过生成命令。上面的随机密钥只供目录开发。需要登录时按[本地凭据说明](docs/google-login.md#项目内的本地凭据)准备权限为 `0600` 的 `.dev.vars`，保留 `SAVE_API_KEY` 并配置 `AUTH_ORIGIN=http://localhost:8788`、开发项目的 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET`，重启开发服务器。不要导入整份 `.env` 或使用 `VITE_` 前缀。另一个终端可运行 `npm run seed:local`。浏览器统一访问 [localhost:8788](http://localhost:8788/)，使用 IP 地址时不显示登录入口。模拟器使用本地 D1。

## 批量写入日志

主站管理员可在「后台控制台 → 游戏入库统计」查看 `POST /save` 成功提交的批次，每页 20 批。点击入库时间可展开插入、跳过、覆盖的 ID 及覆盖字段。管理员接口 `GET /api/admin/imports?offset=0&limit=20` 返回累计数和当前页。D1 的 `import_batches` 与游戏变更在同一事务中提交，从功能启用后开始记录。旧日志没有 ID，不自动回填。后台手动编辑游戏不计入导入批次。

在仓库根目录运行以下任一命令。使用已登录且有日志读取权限的 Cloudflare CLI（`cf`），无需写入密钥。

```sh
npm run logs:imports        # 最近 24 小时
npm run logs:imports -- 48  # 最近 48 小时，可指定 1 至 168 小时
```

命令只查询线上 Worker `ke-wan-ji` 的 `save_batch` 事件，按北京时间倒序显示每批的提交、插入、重复覆盖和重复跳过条数，末行汇总本次返回的批次。可查范围受 Cloudflare 日志保留期限限制。若结果被截断，可缩短时间范围。

也可打开 [Cloudflare 线上日志](https://dash.cloudflare.com/?to=/:account/workers/services/view/ke-wan-ji/production/observability/logs)，选择时间范围，在事件视图筛选 `event = save_batch`。若进入账号选择页，选择对应账号，再从 Workers & Pages → ke-wan-ji → Observability → Logs 进入。

每次 `POST /save` 成功提交 D1 事务后记录一条。鉴权失败、校验失败和事务失败均不计入。

```json
{"event":"save_batch","timestamp":"2026-12-26T08:30:00.123Z","received":20,"added":18,"updated":1,"skipped":1,"updated_postids":["123"],"updated_fields":[["prompt"]],"skipped_postids":["456"]}
```

`timestamp` 是本批写入时间，使用 UTC，精确到毫秒，与接口返回的 `last_updated` 一致。上例中，本批收到 20 条，插入 18 条，覆盖 1 条提示词，跳过 1 条无变化的记录。同批重复提交按顺序逐条计数。查询脚本将旧日志缺失的 `updated` 计为 0。日志只记录 ID 和字段名，不记录字段内容。

## 后台访问分析

主站管理员在「后台控制台 → 访问分析」查看两个独立报表。[/api/admin/analytics 的实现](worker/analytics-reports.ts) 通过 [Analytics SQL 绑定](https://developers.cloudflare.com/analytics/sql-api/workers-binding/) 只读查询当前账号，无需新增密钥、D1 迁移或定时任务。

- **访问统计**只统计 `www.gameidea.net`。近 7 天和近 30 天截至北京时间昨天。Visits 按来源主机与请求主机不同的页面浏览估算，包含直接访问。每日无记录时保留空缺，四个分布各显示前 20 项。
- **当日额度**从北京时间 08:00 起算。Workers 只计账号内的 fetch 调用，本站已计入总数。D1 汇总所有库的读写行数。取数时间不保证数据已完整到达。页面可见时每分钟查询一次。
- [配置](cloudflare.config.ts) 中的 `ANALYTICS_PLAN` 由维护者核对套餐后设置。升级套餐或无法确认日上限时移除 `free` 设置，页面将只展示已用量。开发模式省略 `ANALYTICS_SQL`，本地未注入模拟数据时显示「暂不可用」。
- 访问统计和额度的内部缓存分别最长保留 15 分钟和 30 秒。手动刷新会跳过缓存。浏览器响应禁止缓存。停用时移除控制台入口、管理员查询路由和绑定，无需恢复数据库或调整已有的 Web Analytics。

### 一期隔离验收

2026-12-31 以 `c03fe74` 为开发基线。独立 Worker 使用临时鉴权和 `--no-provision` 读通三个数据集，验收后已删除。近 30 天首次查询的四个分布失败，原样复测两次均成功。四个区间的趋势与分布均与相同窗口的账号 SQL 查询一致。12 月 1 日至 30 日共 61 PV、44 Visits，前 25 天无记录。北京时间 12:40:13 的额度窗口稍后重查多出 2 次请求和 176 行读取，写入行数不变。

本地用模拟登录、测试数据库和聚合样本验证权限、切换页签、隐藏与恢复、换日、异常以及退出。回退演练中，移除入口和路由后原后台、目录和收藏仍可用。可用以下命令复跑报表和权限测试。

```sh
node --experimental-strip-types --test tests/admin.test.mjs tests/analytics-reports.test.mjs
```

本次未发布主站。首次发布时确认 CI 的受限令牌能发布带绑定的 Worker，并用主站管理员账号对照 Cloudflare 控制台复核两页的统计口径。

## 发布入口

日常发布请按 [双平台部署手册](DEPLOY.md) 操作。GitHub Actions 统一更新 Cloudflare 和 Render。以下命令只在需要维护 Cloudflare 时使用，彼此独立，日常发布无需依次执行。

## 生产迁移

`0002_game_type.sql` 为 D1 中已有 `game_type` 的记录补建类型索引和计数，不改写原文，也不从旧服务的 `ideas.json` 导入数据。新版 Worker 会为新收录的游戏自动建索引。请在两批导入之间完成迁移和发布，避免旧版 Worker 在迁移后继续写入未建索引的记录。

`0009_prompt.sql` 为已有非空白提示词的游戏补建资源索引和计数，保留提示词原文。请在两批导入之间完成迁移和 Worker 发布，期间避免后台编辑游戏。发布后用 `GET /ideas?prompt=1&fresh=1` 验证「有提示词」筛选。

`0010_import_batches.sql` 新建批次表、标签反查索引和覆盖更新触发器。它依赖趋势表，兼容旧版写入和后台编辑。发布含新 `/save` 的 Worker 前先完成迁移。回滚代码时保留表和触发器。

只有新增迁移时才执行。先检查 [migrations](migrations) 中的待执行 SQL，在本地运行 `npm run db:local` 验证，确认备份可用、迁移兼容当前线上代码。用已有的 `cf` CLI 核对账号和 [生产数据库绑定](cloudflare.config.ts)，在依赖新结构的提交进入 `main` 前应用迁移。

Google 登录与收藏发布前，用 `cf d1 migrations list 15155a61-c838-4796-b0a3-dee4bca7b798` 复查待执行文件。若仍有 `0003_trends.sql`，先确认趋势回填和触发器也在发布范围内。迁移命令会应用全部待执行文件。`0004_auth.sql` 只新增用户、身份关联、会话、授权流程及相应索引，兼容旧目录。当前 Worker 还需要 `0005_favorites.sql`，它新增收藏表、可空昵称和临时待收藏游戏编号。还需应用 `0006_session_avatar.sql`，为会话新增可空的头像地址，旧会话继续有效。`0007_user_roles.sql` 为用户新增 `role` 字段（默认 `free_user`，可选 `paid_user`、`admin`）及角色时间索引；预设管理员邮箱或用户 ID 通过根目录 [roles.json](roles.json) 配置。确认清单止于该文件。按[首次上线说明](DEPLOY.md#google-登录首次上线)核对生产密钥、域名和目标 Worker。确认后执行以下命令并重新检查待执行清单。

```sh
cf auth whoami
npm run db:remote
cf d1 migrations list 15155a61-c838-4796-b0a3-dee4bca7b798
```

主站 Worker 每天 UTC 03:23 按过期索引清理临时流程和会话，每批最多 500 条，每表每次最多 20 批。身份校验独立检查有效期。部署后检查定时任务执行结果和积压。保持查询串脱敏，不记录 Google 响应、授权码、Cookie 或用户邮箱。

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

第二条命令用于向本地 D1 恢复。脚本按 25 条一批调用接口，已存在的 ID 会用备份中的非空值覆盖现值，建议恢复到空库。生产恢复前先在本地校验。大批量回填需分日安排，观察 D1 的写入行数。修改原始迁移不会更新已有数据库，请新增编号迁移。

[定时导出工作流](.github/workflows/scheduled-check.yml) 每天 UTC 06:17 计划运行，从公开 API 读取数据，无需生产写入密钥。在 [导出记录](https://github.com/tvgh/game-ideas-store/actions/workflows/scheduled-check.yml) 选择成功的运行，下载保留 7 天的 `game-ideas-d1` 构件，解压后得到 `catalog.json`。媒体同步使用独立的 R2 桶，不在这份快照内。

### 账号数据恢复

公开快照不含账号、昵称、收藏、会话或授权流程。完整 D1 恢复权限与公开目录导出分开管理，禁止将含账号的备份放进 CI 构件、仓库或共享下载区。首次上线前在隔离库用测试数据演练恢复，确认身份关联、目录总量和详情可用。恢复整库时先暂停认证流量，核对目标库和恢复点，恢复后复核并重新应用恢复点之后的账号删除记录。在恢复库中执行以下 SQL，使所有旧凭据失效。

```sql
DELETE FROM sessions;
DELETE FROM auth_flows;
```

确认两表为空、旧 Cookie 查询返回匿名、旧回调返回 400、新登录和退出正常后再恢复认证流量。只恢复公开目录时无需清空线上会话。

## 容量和媒体

以当前 25 条数据为样本，按不同 ID 和时间模拟 10 万条，含标签、全文索引的本地 SQLite 约 264 MB。实际占用取决于文本、标签、插入顺序和数据库碎片。不要将这个结果视作容量保证。D1 免费单库上限为 500 MB，每日 500 万行读、10 万行写。每天 1 万次查询时，平均每次预算约 500 行，还需扣除备份和其他访问。关注 D1 的 rows_read、rows_written、存储量和 Workers CPU 时间。

主站 Worker 和 Render 不转发视频。游戏 D1 保留原始链接。旧版 Render 与 D1 相互独立。切换采集任务时要更新目标 URL 和密钥，并核对切换期间新增的记录。

### 媒体费用和保护

总容量、提醒阈值、每日 A 类次数和单文件限制集中在 [media-limits.ts](web/src/lib/media-limits.ts)，使用十进制 GB、MB。修改 `mediaLimits` 时先更新独立媒体 Worker，再更新所有处理机、Mac mini 和主站。只修改 `mediaPool` 时更新各处理机与 Mac mini 即可。同步脚本逐页核对云端配置，参数不一致时暂停，保留已有额度记录。Mac mini 在跨过每档阈值时记录日志并尝试发送系统通知。达到 40 GB 时保留读取和列目录能力，拒绝任何新增字节。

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

完整的命令、配置表、扩容和回退见 [媒体容量与费用操作手册](MEDIA.md)。Mac mini 的运行目录是 `~/.local/share/ke-wan-ji-media/`，N1 的运行目录是 `/opt/gameidea-media/`。两台机器使用 Node.js 24、FFmpeg、ffprobe、curl 和 cwebp。[部署脚本](scripts/deploy-media-host.sh) 按机器角色分发脚本，只有 Mac mini 能读取上传密钥。不要把 `state.json`、密钥或本地锁复制到处理节点。

Mac mini 每 10 分钟检查目录和 NAS 的成品，数量变化时重新分页扫描，覆盖补录，数量不变时每天全量核对。按媒体键去重后，先用 HEAD 读取视频原片大小，未知时延后重试。图片和小于 100,000,000 字节的视频由 Mac mini 处理，达到该值的视频由 N1 等 Linux 节点处理。Mac mini 默认并发 2，N1 默认并发 1。旧版只因原片过大而跳过的条目会重新分流。

两台机器分别通过 `/Users/Shared/nas/bak/gameideavideo/` 和 `/mnt/nas/bak/gameideavideo/` 访问同一 NAS 目录。[共享队列](scripts/media-queue.mjs) 在 `queue/` 下为每个媒体键建立独立目录，使用原子重命名领取任务。每个处理进程定期更新心跳，超时后由 Mac mini 回收。成品及封面通过核对后统一由 Mac mini 上传，随后移动到 `archive/v1/` 保留。日志、凭据和数据库锁保留在本机。

小视频使用 VideoToolbox，兼容的低码率视频可直接复制视频流。转码后超过 20,000,000 字节的新增小视频只上传封面。大视频按时长动态分配 H.264 与 AAC 码率，以 19,000,000 字节为目标，超标降码率重试。最低码率仍无法满足要求时只提交封面。仅封面对象标记 `previewOnly=1`，详情保留原始链接。已有视频不重新转码。云端继续在记账前拒绝超出上传上限的 MP4。

手动复查可运行 `node scripts/media-sync.mjs --sync --force`，仍执行容量保护，跳过已标记的封面和 `state.json` 中 `ignored` 数组列出的文件。临时排除或恢复条目时，先暂停任务，再编辑这个数组，值为主文件的对象键，如 `v1/v-123-example.mp4`。恢复后再运行手动复查。

暂停至下次登录可用 `launchctl bootout "gui/$(id -u)/net.gameidea.media"`。长期停用时在暂停后移走 `~/Library/LaunchAgents/net.gameidea.media.plist`。已上传媒体可独立访问。回退前端按部署手册操作，保留存储桶和域名供已缓存页面使用。
