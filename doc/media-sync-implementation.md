# Mac mini 媒体增量扫描与调度实施计划

> **执行方式**　按下列任务在 Codex 中逐项实施和勾选。各任务共享接口、运行状态和发布顺序，默认串行。仅在至少三项工作真正独立、无共享可变状态且互不依赖时考虑使用 `dispatching-parallel-agents`。
>
> **目标**　正常在线、无历史积压时，Mac mini 每 60 秒发现一次新入库或换了媒体的帖子。长时间转码期间仍能记录新任务，日常新增不再触发全库翻页。
>
> **架构**　主站 Worker 只读现有 `import_batches` 和 `ideas`。Mac mini 的扫描器按批次拉取变化，处理器独立消费本地待办，继续通过 NAS 向 Mac mini、N1 分发工作。北京时间每天 04:00 全量核对，覆盖管理员手工编辑和历史遗漏。
>
> **技术栈**　Node.js 24、npm、TypeScript、Cloudflare Workers / D1 / R2、Node 内置测试与 SQLite、launchd、systemd、NAS、ffmpeg、ffprobe、cwebp。

## 共同约束

- 不改游戏数据库、媒体预算数据库、`/save`、前端、媒体 Worker 和 R2 对象命名。无需迁移、新云服务或新增 npm 依赖。本计划不涉及来源采集、临时上传和 Skill。
- 继续用 [mediaKeys](../web/src/lib/media.ts) 校验原地址和对象键。只下载已支持的 HTTPS 媒体，禁止跟随重定向。`postid` 始终为 1～30 位十进制字符串。
- Mac mini 独占上传权限。N1 只读写 NAS 队列和读取媒体源。保留原子领取、心跳 30 秒、租约 900 秒、失败隔离、配额暂停和归档。图片及小于 100 MB 的视频交给 Mac mini，达到 100 MB 交给 N1。并发仍为 2 和 1。
- 以 [media-limits.ts](../web/src/lib/media-limits.ts) 和云端预算为准。当前总上限 40 GB、每日 A 类操作 5,000 次、上传视频上限 20 MB、大视频目标 19 MB。保留只上传封面标记。清理队列不删除 R2 对象、NAS 归档或预算记录。
- 只用临时目录、模拟 HTTP、内存数据库和假时钟做自动化测试。密钥、认证头、带查询参数的媒体地址不得进入日志、仓库或构建产物。生产变更只在明确安排发布时执行。

---

## 分期和判断依据

| 阶段 | 交付 | 验收后可停在哪里 |
|---|---|---|
| [一期](#phase-1) | 增量读取、独立扫描、任务优先级、每日补漏、恢复与回滚 | 可长期运行。保留有实际工作时的 R2 盘点、N1 五分钟间隔和原重试策略 |
| [二期](#phase-2) | 同步耗时与积压统计、R2 清单缓存、N1 轮询调优、分类重试 | 先采集基线，余下三项可逐项启用、验证和关闭 |

**规划基线**　2027-01-01 核对运行副本，仓库参考提交 `580bb0f`。Mac mini 每 600 秒启动一次，最近记录 4,385 个游戏、2,284 个去重后的可识别媒体键。此前 24 小时观察到 5 轮完整目录扫描，按每页 100 条估算约 220 次分页请求。最长一轮从目录和对象盘点结束到处理完成约 650 秒。实施前重新取数。

当前 [media-sync.mjs](../scripts/media-sync.mjs) 发现总数变化后按发帖时间翻完整个目录，同一进程接着做分发、转码和上传。仅改定时器会让长任务继续阻塞发现。当前 [media-queue.mjs](../scripts/media-queue.mjs) 按目录遍历结果领取，入队顺序也不能保证领取顺序。

**衡量口径**　扫描间隔是 60 秒。发现延迟从批次提交至本地待办持久化，另计等候领取、转码、上传和归档时间。单页空闲轮询每天约 1,440 次轻量请求，另计积压翻页、失败重试和每日核对。目标是减少全量数据读取、缩短发现延迟，不能据此承诺总请求次数或完成时间。

### 数据流

```text
主站 /save → D1 现有入库批次 → 只读增量接口
                                    ↓ 每 60 秒
                             Mac mini 扫描器
                                    ↓ discovery.json
每日 04:00 完整目录核对 → Mac mini 处理器 → state.json 确认已接收
                                    ↓ NAS 共享队列
                     Mac mini 图片与小视频 / N1 大视频
                                    ↓ 已完成成品
                             Mac mini 上传 R2
```

## 文件和职责

| 文件 | 工作内容 |
|---|---|
| 新增 `worker/media-changes.ts`，修改 [worker/index.ts](../worker/index.ts)、[cloudflare.config.ts](../cloudflare.config.ts) | 一期只读路由、鉴权、按批次提取媒体变化 |
| 新增 `scripts/media-discover.mjs`、`scripts/media-state.mjs` | 独立扫描进程、本地原子读写、批次合并和确认 |
| 修改 [scripts/media-sync.mjs](../scripts/media-sync.mjs) | 消费待办、维护完整引用、每日核对、上传及恢复 |
| 修改 [scripts/media-queue.mjs](../scripts/media-queue.mjs)、[scripts/media-node.mjs](../scripts/media-node.mjs) | 统一优先级、兼容旧任务、状态输出 |
| 修改 [scripts/install-media.sh](../scripts/install-media.sh)、[scripts/deploy-media-host.sh](../scripts/deploy-media-host.sh)、[MEDIA.md](../MEDIA.md) | 两个 LaunchAgent、文件白名单、预检、备份、运行手册 |
| 二期新增 `scripts/media-metrics.mjs`、`scripts/media-inventory.mjs`、`scripts/media-retry.mjs`，修改 [scripts/install-media-node.sh](../scripts/install-media-node.sh) | 本地统计、对象缓存、重试分类和 N1 定时器 |
| `tests/media-*.test.mjs` | 每项任务列出新建或扩展的测试。从仓库根目录运行，沿用 `node --experimental-strip-types --test` |

<a id="phase-1"></a>
## 一期 · 新入库快速发现

### 任务 1　主站提供只读增量接口

**涉及文件**　`worker/media-changes.ts`、`worker/index.ts`、`cloudflare.config.ts`、新建 `tests/media-changes.test.mjs`。对照 [写入事务](../worker/imports.ts) 和 [批次表](../migrations/0010_import_batches.sql)。

**接口**　`GET https://ke-wan-ji.yiche.workers.dev/api/media/changes?after=1025`。`after` 使用上次已持久化的批次号。每页返回下一个完整批次。示例中的地址仅说明格式。

```json
{
  "cursor": 1026,
  "has_more": true,
  "items": [
    {
      "batch_id": 1026,
      "imported_at": "2027-01-01T06:35:00.000Z",
      "kind": "added",
      "postid": "2138802969336508565",
      "media_url": "https://pbs.twimg.com/media/example.jpg"
    }
  ]
}
```

- [x] **先写失败测试**　用 `node:sqlite` 建内存夹具，复用 [catalog.test.mjs](../tests/catalog.test.mjs) 的 Worker 调用方法。覆盖缺密钥、错误令牌、重复参数、空库、仅跳过的批次、改标题、仅改媒体、同帖同批多次修改、30 位 ID、跨页和一次 1,000 条。运行 `node --experimental-strip-types --test tests/media-changes.test.mjs`，确认新路由尚未通过。
- [x] **接入路由**　在 `worker/index.ts` 通用 `/api/*` 分发之前精确匹配此路径。增加主站专用 Secret `MEDIA_CHANGES_TOKEN`，仅接受 Bearer，沿用现有等时比较。拒绝登录 Cookie、写入密钥和媒体上传密钥替代。只读请求不写 D1，统一 `Cache-Control: no-store`。方法错误 405、未授权 401、参数错误 400、缺配置或数据库故障 503。认证通过后才访问 DB。
- [x] **实现游标**　`after` 只接受单个非负安全整数或 `latest`。`latest` 只返回当前最大批次号，空库为 0，`items=[]`、`has_more=false`。常规查询用 `WHERE id > ? ORDER BY id ASC LIMIT 2` 判断是否有下一页，仅处理首批。无新批次原样返回游标。若传入值大于库中最大批次号，返回 409，要求重建本地基线。查询按 ID 范围读，不使用后台的汇总、偏移分页或帖子发布时间。
- [x] **提取候选**　读取 `details.added_postids`，并将 `updated_postids[i]` 与 `updated_fields[i]` 对齐，只取包含 `media_url` 的更新。同批按帖子去重，新增优先。用 `json_each(?)` 加 `ideas.postid` 唯一索引一次查询当前 `media_url`，只返回需要的字段。`kind` 取 `added` 或 `updated`，`imported_at` 使用该批 `timestamp`。已删除或已无媒体的候选返回 `media_url: null` 以清掉旧引用。坏批次、字段错位等返回错误，禁止伪造空页。
- [x] **验证**　运行 `node --experimental-strip-types --test tests/media-changes.test.mjs tests/catalog.test.mjs tests/auth-worker.test.mjs` 和 `npm run build:cloudflare`。确认无关批次返回空数组且推进到该批 ID，查询计划使用主键和帖子索引，没有逐帖查询。发帖时间再早的补录也出现在新批次中。

### 任务 2　独立扫描与可靠交接

**涉及文件**　`scripts/media-discover.mjs`、`scripts/media-state.mjs`、新建 `tests/media-discover.test.mjs`。消费任务 1 的 JSON。运行根目录沿用 `~/.local/share/ke-wan-ji-media/`。

| 文件 | 唯一写入方 | 持久化内容 |
|---|---|---|
| `discovery.json` | 扫描器 | `version`、`epoch`、`lastBatchId`、`pending`。按 `postid` 保存未确认的最新事件及发现时间 |
| `state.json` | 处理器 | 在原状态上增加 `epoch`、`appliedBatchId`、`sources`、`lastFullScan`。`sources` 按帖子保存有效地址、批次及优先级，保留原有重试、暂停、忽略、已排队信息 |
| `discovery.lock.sqlite`、`lock.sqlite` | 各进程各一把锁 | 各自用本机 SQLite `BEGIN IMMEDIATE` 互斥，进程退出释放。扫描器不持有处理器锁 |

- [x] **先写失败测试**　用两个临时状态文件和假 HTTP 覆盖空页推进、相同批次重放、跨批换地址、确认与新事件交错、写盘失败、进程重启。运行 `node --experimental-strip-types --test tests/media-discover.test.mjs`。
- [x] **扫描器入口**　实现 `node scripts/media-discover.mjs --once`。只从 `~/.config/ke-wan-ji/media-changes.env` 读取专用令牌，权限 0600，固定 Worker 域名，禁止跳转，单请求超时 10 秒。首次用 `after=latest` 记录基线并生成随机 `epoch`，交由处理器全量核对。扫描器不访问 NAS、R2 或转码工具。
- [x] **逐页落盘**　后续使用 `after=lastBatchId`，校验响应结构、批次号、时间、ID 和游标单调性。同帖后批覆盖前批，保留删除信号。游标和待办写入同目录临时文件，刷盘后原子重命名。`has_more=true` 立即续读，单次最多运行约 45 秒，余下下轮续读。错误或无进展循环停止在上一成功页，401/503/超时不清空待办。
- [x] **确认交接**　处理器读一次完整快照，将新事件合入 `sources` 和待处理清单后，连同 `appliedBatchId` 原子保存，再执行网络和转码。扫描器只清理同一 `epoch` 下 `batch_id ≤ appliedBatchId` 的待办。确认表示责任已转交本地处理器，上传结果仍需独立跟踪。读取旧快照只会多处理一次，不能删除新版本事件。
- [x] **恢复**　首次安装、游标超前、文件损坏或两份状态代次不一致时，禁止据此清理 NAS。保留损坏文件用于诊断，重新取得基线，完成任务 3 的全量核对后再确认。处理器单独丢失状态时，从当前扫描快照和完整目录恢复。旧代次的确认不能清空新待办。
- [x] **验证**　运行 `node --experimental-strip-types --test tests/media-discover.test.mjs`。模拟持有处理锁 650 秒、NAS 离线及在重命名前后退出。扫描仍能持久化新增批次，恢复后同一媒体只生成一个有效任务。

**交接示例**　处理器读到 1026 批的 A 图，扫描器随后收到了 1027 批对同一帖的 B 图更新。处理器确认 1026 时，扫描器必须保留 1027 的 B 图。如果处理器确认后立即崩溃，下一轮从 `state.json` 的待处理清单继续，不能只读取 `discovery.json`。

### 任务 3　处理器增量调度与每日对账

**涉及文件**　`scripts/media-sync.mjs`、`scripts/media-state.mjs`、新建 `tests/media-sync.test.mjs`，扩展 [tests/media.test.mjs](../tests/media.test.mjs)。入口继续使用 `node scripts/media-sync.mjs --sync`。

- [x] **先写失败测试**　注入临时根目录、时钟、目录和存储客户端。覆盖增量只包含 A 但 B 正在转码、两帖共用文件后其中一帖换图、只更新媒体且游戏总量不变、无新帖但 N1 完成、纯空闲、离线跨过 04:00。运行 `node --experimental-strip-types --test tests/media-sync.test.mjs`。
- [x] **保留完整引用**　从现有 `readCatalog` 抽出返回 `Map<postid, media_url>` 的分页读取，保留原调用约定。全量建立 `sources`，增量只替换变化帖子的引用。按 `mediaKeys(url).file` 去重，失效或不支持的地址移除该帖引用。用完整引用构造 `eligible`，用新增、变更、未完成和到期重试构造工作清单。禁止把增量页当全量传入旧的 `retire` 清理分支。
- [x] **替换唤醒条件**　去掉依赖 `prev.total` 变化触发全量的路径。依次检查待办、NAS 已完成结果、待领取的本机任务、过期租约、到期重试、每日核对和暂停复查。仅有正常运行中的任务或等待 N1 的大视频时不做云端盘点。无工作直接退出，不查 `/stats`、`/ideas` 或 R2。原 `checkAfter` 不得盖住新待办和完成结果，配额暂停期间只记录待办，不恢复上传。
- [x] **全量核对**　首次启动、恢复、手动 `--sync --force` 和北京时间每日 04:00 后首次可运行时执行。以最近一个已到达的 04:00 为判断边界，错过多天只补一次。扫描前固定本地批次快照，分页使用 `/ideas?limit=100&fresh=1` 和原游标。开始和结束比较 `/stats` 的 `total` 与 `last_updated`，核对行数和重复 ID。结果不一致就丢弃本次临时快照，保留旧状态稍后再试。
- [x] **处理并发**　全扫以目录当前值为准，相同媒体键保留已知批次和优先级。只确认扫描开始前取得的批次，扫描期间新落盘的变化在随后消费。对账失败不能推进 `lastFullScan` 或大批清退任务。有可用基线时增量照常处理。只有目录和 R2 全部核对成功才记录此次对账完成。管理员手动增删改最迟在下一次成功全扫时发现。
- [x] **上传与恢复**　一期保留 `inventory`、`missing`、`publishResult` 和 `uploadPlan`。有实际工作才盘点，先发送已完成结果，再分发，再发送本轮成品。上传前重新读取最新待办并核实引用和策略，旧地址无引用时不再发布，不中断已领取的转码。每次成功或失败都持久化剩余任务、重试和暂停信息。部分 PUT 只补缺失对象，失败不丢归档。保留 `--pilot` 和 `--prepare-only` 隔离行为。
- [x] **验证**　运行 `node --experimental-strip-types --test tests/media-sync.test.mjs tests/media.test.mjs tests/media-source.test.mjs tests/media-worker.test.mjs`。断言 4,385 条夹具新增一条，正常增量轮的目录列表请求为 0。连续空闲 60 轮无 R2 请求。手动删除共享引用不影响其他帖子，只有完整对账成功后才能根据缺失清理。

### 任务 4　Mac mini 与 N1 统一优先级

**涉及文件**　`scripts/media-queue.mjs`、`scripts/media-sync.mjs`、`scripts/media-node.mjs`、[tests/media-queue.test.mjs](../tests/media-queue.test.mjs)。

| 优先级 | 适用任务 | 处理规则 |
|---|---|---|
| P0 | 已转码待上传 | 由 Mac mini 在本轮新转码前发布，不参与重新领取 |
| P1 | 新增帖子的媒体 | 同级按 `batchId` 降序，同批按 `queued` 升序 |
| P2 | 修改了媒体的已有帖子 | 同 P1 |
| P3 | 到期的重试 | 未到期不参与排序 |
| P4 | 每日全扫补漏和旧任务 | 同级优先最早等待的任务 |

- [x] **先写失败测试**　打乱目录顺序，构造不同批次和相同时间、缺元数据、旧任务持续积压、两个节点同时领取。运行 `node --experimental-strip-types --test tests/media-queue.test.mjs`。
- [x] **传递元数据**　在 `enqueue(root, item, attempt, probe, scheduling)` 末尾增加可选 `scheduling={batchId, priority}`，写入 `job.json`，沿用 `queued`。旧文件按 `batchId=0`、P4 读取。多个帖子共用文件只建一个任务，取最高优先级及该级最新批次。继续以媒体键和原子重命名决定唯一归属。
- [x] **分发与领取都排序**　`dispatch` 和 `drain` 共用排序规则，先过滤节点允许的分组和暂停状态，再按上表排序，最终按文件键稳定打破平局。等待满一小时的可领取任务排在新转码任务前，最老优先。当前任务跑完再切换，按并发数分小轮领取。Mac mini 每小轮结束先合并新待办、发布成品，再分发下一轮。N1 重新读取 NAS 待领取目录。状态输出显示分组、优先级和等待时长，不打印源地址。
- [x] **验证**　运行 `node --experimental-strip-types --test tests/media-queue.test.mjs tests/media-sync.test.mjs`。确认新补录的旧帖子排在普通补漏前，老任务能被领取。重复领取、失租后迟到的结果、100 MB 边界、封面降级和暂停保护继续通过。

### 任务 5　定时器、部署脚本与一期验收

**涉及文件**　`scripts/install-media.sh`、`scripts/deploy-media-host.sh`、`MEDIA.md`、新建 `tests/media-install.test.mjs`。预检和行为测试使用临时 HOME、假命令或输出到临时目录的 plist，不触碰正在运行的服务。

- [x] **拆分定时器**　安装两个 `RunAtLoad` 的 LaunchAgent。`net.gameidea.media.discover` 运行 `scripts/media-discover.mjs --once`，`net.gameidea.media` 运行 `scripts/media-sync.mjs --sync`。两个 `StartInterval` 均为 60 秒，分别记录 `discovery.log` 和 `sync.log`。安装脚本统一定义该间隔，旧 `mediaPool.macIntervalSeconds` 只保留给连续失败后的退避。N1 一期仍为 300 秒。
- [x] **验证安装计划**　两个 plist 均通过 `plutil -lint` 后才能替换。`--check` 不启停任务。`--apply` 检查两个任务均空闲，若第二个停止失败则恢复第一个。备份两个 plist、运行脚本和受限的本地状态，禁止复制 Secret。启动失败恢复上一版任务。`deploy-media-host.sh` 只向 Mac mini 分发新增扫描器和状态模块，确保远程 `--check` 也检查新增文件、令牌文件权限和 Node 24。
- [x] **保持节点兼容**　当前 `policy` 包含整个 `mediaPool`。保留原有共享参数和摘要算法，调度字段向后兼容。不得仅在 Mac mini 改共享参数导致 N1 拒领。更新 `MEDIA.md`，写清两个定时器、只读检查、重建基线和手动强制核对的副作用。
- [x] **本地验收**　运行下列检查。预期脚本语法、安装夹具、完整测试以及三个构建通过，双站静态资源相同。临时模拟 1,000 条单批、多页、断网恢复、每日扫描中途新增和 650 秒长转码。以测试替身统计实际请求，禁止靠生产写入造数据。

```bash
bash -n scripts/install-media.sh
bash -n scripts/install-media-node.sh
bash -n scripts/deploy-media-host.sh
node --experimental-strip-types --test tests/media-install.test.mjs
npm test
npm run build:media
npm run build:cloudflare
npm run build:render
diff -qr dist .cloudflare/output/v1/workers/default/assets
```

**一期放行条件**　独立扫描在处理器忙碌时仍能记录批次。普通增量不翻游戏目录，重复消费不会重复转码或上传，超额暂停不被新任务解除，已完成的 N1 任务在无新帖时也能发布。按[发布与回滚](#release)完成上线与观察后，再决定二期各项开关。

<a id="phase-2"></a>
## 二期 · 减少盘点开销和排队等待

**启动条件**　一期至少跑过一次正常入库、一次 N1 完成回传和一次成功的每日对账。先做任务 6，再依据观测分别实施任务 7～9。所有更改均复用一期的只读接口。二期新增 Mac mini 文件要同时加入 `scripts/deploy-media-host.sh` 白名单、`scripts/install-media.sh` 预检和 `MEDIA.md` 运维说明。

### 任务 6　测量每一段耗时和积压

**涉及文件**　新增 `scripts/media-metrics.mjs`、`tests/media-metrics.test.mjs`，修改 `scripts/media-discover.mjs`、`scripts/media-sync.mjs`、`scripts/media-queue.mjs`、`scripts/media-node.mjs`。

- [ ] **先写失败测试**　构造已上传、仅封面、重试、未完成、重复回放、跨日及节点时钟偏差的事件。运行 `node --experimental-strip-types --test tests/media-metrics.test.mjs`，验证样本数、分位数和重复计数处理。
- [ ] **记录时间**　把 `imported_at`、本机发现和持久化时间、入队时间传入任务。节点在 `completed/result.json` 增加领取与完成时间，失败记录增加阶段和错误类别。归档前由 Mac mini 汇总。旧任务缺字段时记缺失，不把负耗时或未知耗时计为零。P1、P2 才统计从导入到发现的延迟。
- [ ] **生成本地报告**　输出不含凭据或完整 URL 的每日 JSONL，按角色分文件、仅保留 14 天。用批次、媒体键和尝试次数关联，按媒体键去重汇总成功上传。提供 `node scripts/media-metrics.mjs --hours 24`，报告发现、排队、转码、完成至上传的样本数与 P50/P95，各分组积压与最长等待、重试原因、目录页数、R2 LIST/HEAD/PUT 次数。区分空样本和采集错误。
- [ ] **验证**　运行 `node --experimental-strip-types --test tests/media-metrics.test.mjs tests/media-discover.test.mjs tests/media-queue.test.mjs`。上线后记录连续 7 天基线，标注停机和网络异常时段，比较每百个成功媒体的请求数和分组耗时。样本不足时保留原配置。

### 任务 7　缓存 R2 对象清单

**涉及文件**　新增 `scripts/media-inventory.mjs`、`tests/media-inventory.test.mjs`，修改 `scripts/media-sync.mjs`。仅在非空轮次重复列目录成为主要开销时启用。

- [ ] **先写失败测试**　模拟多页清单、缓存丢失、对象只剩一半、仅封面标记、上传超时但对象已写入、412、429、分页失败及预算账本异常。运行 `node --experimental-strip-types --test tests/media-inventory.test.mjs`。
- [ ] **保存完整快照**　由处理器单独写 `inventory.json`，保存版本、最近完整盘点时间、对象键与字节数、`previewOnly` 集合、策略摘要。首轮、北京时间 04:00、缓存损坏或策略变化时走原 `inventory(storage)`，只有分页结束、限额一致且实际总量不超过账本时原子替换。失败保留旧快照，不使用残缺清单做清退。
- [ ] **增量维护**　启用时，普通有工作轮次用现有 `GET /sync` 首页核实限额与预算，保留首次请求，只省略后续翻页。首页未出现的键不能视为缺失。PUT 前持久化待确认键，成功且字节数匹配后更新缓存。超时、中断或 412 时用固定媒体域名的无凭据 HEAD 核实状态、长度和视频封面的 `X-Preview-Only`。404 只补缺失项，临时错误保留待确认状态。无法确认时退回完整盘点。
- [ ] **守住限额**　用云端预算和本轮新增预留量检查整组文件，缓存不能代替配额校验。429 立即暂停，账本或配置异常停止上传。只把已确认对象计入成功，未经核实不重放 PUT，不回退云端预留。没有任务的普通轮次不做 LIST 或 HEAD。
- [ ] **验证和退出**　运行 `node --experimental-strip-types --test tests/media-inventory.test.mjs tests/media-worker.test.mjs tests/media-queue.test.mjs tests/media-sync.test.mjs`。模拟五页库存，常规已有缓存轮次从五页降至一页，每日仍完整五页，最终对象和仅封面集合与一期相同。处理器运行目录以 `inventory.enabled` 文件作为开关，缺省关闭。移除标记后下一次有工作时恢复完整盘点，标记旧缓存失效，保留待确认记录。重新启用时先构建完整快照。

### 任务 8　缩短 N1 空闲等待

**涉及文件**　`scripts/install-media-node.sh`、`scripts/deploy-media-host.sh`、`tests/media-install.test.mjs`、`MEDIA.md`。

- [ ] **检查瓶颈**　用任务 6 的报告区分 N1 空闲等待、持续忙碌和完成后等待 Mac mini 上传。只有空闲节点仍常让大视频等待时缩短轮询。转码耗时高或回传慢时保留原间隔。
- [ ] **实现可回退的调度**　保留现有 `OnUnitInactiveSec=300s` 默认值。为安装脚本增加 `--interval 60` 和 `--interval 300` 两种选择，写入节点本地 systemd 定时器覆盖配置，先清空旧的定时表达式，再显式写回 `OnActiveSec=10s` 和选定的 `OnUnitInactiveSec`。保留 `AccuracySec=10s`、单任务并发和 `flock`。只重载定时器，不重启运行中的转码服务。预检和重装时保留已选值，不把间隔写进共享任务摘要。
- [ ] **验证**　运行 `bash -n scripts/install-media-node.sh` 和 `node --experimental-strip-types --test tests/media-install.test.mjs tests/media-queue.test.mjs`。验证非法间隔被拒、重复安装只存在一个有效间隔、服务忙时不重复领取。节点上运行 `systemctl list-timers --all gameidea-media.timer --no-pager`，确认下一次触发。观察 7 天相近负载下的大视频排队 P95、NAS 错误和主机负载。无改善或错误增加时恢复 300 秒。

### 任务 9　按失败原因重试

**涉及文件**　新增 `scripts/media-retry.mjs`、`tests/media-retry.test.mjs`，修改 `scripts/media-convert.mjs`、`scripts/media-sync.mjs`、`scripts/media-queue.mjs`。在原 `state.json` 中兼容已有 `retries[file]` 数字时间戳。

- [ ] **先写失败测试**　用假时钟验证重启不重置退避、连续失败不重复占满队列、更换媒体后旧重试失效、暂停优先于任何重试。运行 `node --experimental-strip-types --test tests/media-retry.test.mjs`。
- [ ] **分类**　下载、探测、转码和上传返回结构化 `stage`、`code`、`status`，不记录请求头或原始命令。共享转码模块只负责产生分类信息，N1 通过失败文件传回，Mac mini 独立计算重试时间。新增 `retryMeta[file]` 保存首次失败时间、尝试次数和类别。保留原 `retries[file]` 作为下次允许尝试的绝对时间，成功后同时清除两项。

| 失败场景 | 建议初始策略 |
|---|---|
| 网络超时、源站 5xx | 5 分钟、30 分钟、2 小时，之后每 24 小时一次 |
| 源站 429 | 尊重有效 `Retry-After`，缺失时走网络退避。禁止影响无关源站 |
| 源站 403、404 | 先核实最新引用，仍有效则 1 小时后复查，随后每天复查。新地址及时生效 |
| 内容无效、转码反复失败 | 保留失败原因，24 小时后复查。沿用人工忽略名单 |
| 媒体服务 401、429、预算异常 | 停止相关云端操作并告警。核实凭据、容量和每日额度后再恢复，扫描器继续记账 |
| PUT 返回 412 或结果未知 | 先核实对象，沿用任务 7 的核实逻辑。未启用缓存时重新盘点，不盲目重传 |

- [ ] **验证和退出**　运行 `node --experimental-strip-types --test tests/media-retry.test.mjs tests/media-source.test.mjs tests/media-queue.test.mjs tests/media-sync.test.mjs`。保留现有单轮失败上限和超额暂停。处理器仅在运行目录存在 `retry.enabled` 时启用分类退避，移除后仍遵守已记录的下次重试时间，后续失败恢复原来的 1 小时和 24 小时策略。

**二期放行条件**　对照任务 6 的基线，列出各组样本量、发现与排队 P95、每百组媒体的 LIST/HEAD/PUT、失败和重复上传情况。按项记录启用前后差异。缓存失效、调度回退或分类重试关闭均不影响一期的游标、待办、仅封面标记和配额保护。

<a id="release"></a>
## 发布、验收和回滚

以下命令用于完成对应阶段开发后的发布窗口。保存本文档无需执行任何发布命令。

### 发布前

- [ ] 在干净工作副本使用 Node.js 24 和 `npm ci`，执行任务 5 的完整检查。执行 `git diff --check`。记录目标 SHA、原线上版本、已安装定时器和备份路径。检查 `node scripts/media-node.mjs --status` 及 `npm run media:budget`，优先选择空闲窗口。保留正在执行的任务和现有暂停标记。
- [ ] 一期首次上线时，通过受控渠道为主站 Worker 和 Mac mini 配置同一份专用只读令牌。Mac mini 文件为 `~/.config/ke-wan-ji/media-changes.env`，变量名为 `MEDIA_CHANGES_TOKEN`。禁止用生产写入密钥替代或把令牌送到 Render、N1。令牌缺失时不启用增量模式。
- [ ] 先按 [DEPLOY.md](../DEPLOY.md) 发布目标版本，核对该 SHA 的 CI、主域名、Worker、Render 网站及读取接口。确认新接口未认证返回 401。Mac mini 的扫描器另提供 `--check`，仅请求 `after=latest`，验证认证与响应结构，不改游标。由更新后的部署脚本在远程暂存目录预检时运行。无须发布独立媒体 Worker。

### 节点更新

在管理电脑仓库根目录执行。预检只传临时副本。两台都通过后才更新运行副本，先 N1，后 Mac mini。二期单项更新只涉及 Mac mini 时无需重装 N1。

```bash
bash scripts/deploy-media-host.sh worker n1noble1 --check
bash scripts/deploy-media-host.sh macmini macmini --check
```

```bash
bash scripts/deploy-media-host.sh worker n1noble1 --apply
bash scripts/deploy-media-host.sh macmini macmini --apply
```

- [ ] 保存部署脚本输出的独立备份目录，位于 `/Users/Shared/nas/bak/download/backup-bycodex/` 或 N1 的同一 NAS 挂载点。将二期新增状态、开关、定时器覆盖配置纳入备份，不复制密钥。运行副本更新失败时先恢复对应节点，避免半套新旧脚本同时运行。
- [ ] 二期仅在任务 6 有基线后逐项试用。任务 7 和 9 在 Mac mini 运行目录分别创建 `inventory.enabled` 或 `retry.enabled` 空文件，处理器每轮读取。任务 8 在 N1 的 `/opt/gameidea-media` 执行 `bash scripts/install-media-node.sh --enable --interval 60`，回退时将 60 换成 300。两种命令均须先完成对应实现和预检。

### 线上只读验收

```bash
ssh macmini 'for label in net.gameidea.media.discover net.gameidea.media; do
  launchctl print "gui/$(id -u)/$label" | grep -E "state =|last exit code|run interval"
done'
ssh n1noble1 'systemctl list-timers --all gameidea-media.timer --no-pager'
node scripts/media-node.mjs --status
npm run media:budget
```

- [ ] 两个 LaunchAgent 的间隔均为 60 秒、上次成功退出码为 0。任务间隙的 `not running` 正常。首轮先记录批次基线，再完成全量核对，保留原忽略和重试记录。
- [ ] 在 `discovery.log` 与 `sync.log` 只记录时间、游标、页数、数量、阶段、暂停原因和耗时。观察下一次自然入库，核对入库批次、扫描时间、处理器确认、NAS 领取与最终上传。预期常规单页轮次在下一次成功轮询发现，目录分页为 0。无新批次时游标稳定，空闲期不盘点 R2。无样本时标记为未验证。
- [ ] 核对下一个北京时间 04:00 后成功的全量扫描，核实管理后台手动编辑的引用变化和 R2 缺失对象。生产不造测试帖、不删除对象、不通过强制同步制造样本。汇报版本、CI 链接、两台机器的任务状态、发现延迟和未验证项。

### 回滚顺序

1. **二期单项异常**　先关闭对应标记或恢复 300 秒。缓存异常改走完整盘点，保留未确认对象和配额暂停。统计读取失败不应阻止同步。
2. **一期异常**　出现游标跳跃、误清队列、重复 PUT、预算校验失效或两轮以上连续鉴权失败时停止新增分发。先停 `net.gameidea.media.discover`，等待已有处理和上传结束，停 `net.gameidea.media`，按 [MEDIA.md](../MEDIA.md) 的故障恢复流程保护在途任务。记录最新进度，禁止清空 NAS、回写旧预算或用旧状态覆盖新进度。
3. **恢复原调度**　从本次备份恢复兼容的节点脚本、配置和原定时器。保留新状态文件副本，旧程序只读兼容字段，保留 `ignored`、`retries`、`stopped`。核对共享策略一致后恢复旧的单个 600 秒任务。确认旧程序已完成一次正常全量核对。如需手动 `--force`，先核对预算并明确该命令会触发真实处理。
4. **最后处理网站**　旧调度器不依赖新路由，可保留只读接口。确需回滚主站时按 [DEPLOY.md](../DEPLOY.md) 发布回退提交并完成三站验收。再次启用增量前重新建立扫描基线和完整引用，核实暂停状态及待办。
