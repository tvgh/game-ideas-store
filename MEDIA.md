# 媒体容量与费用操作手册

**日常只看这里**　图片和小于 100 MB 的视频由 Mac mini 处理，恰好 100 MB 及更大的视频由 N1 处理。Mac mini 负责分发任务，并且是唯一向 Cloudflare R2 上传的机器。N1 没有上传密钥。

| 机器 | 角色与运行目录 | 访问同一个 NAS 的路径 |
| --- | --- | --- |
| 管理电脑 MacBook Pro | 编辑项目、执行下方 SSH 命令 | `/Users/Shared/nas/bak/` |
| `macmini` | 调度、小视频、图片和上传，`~/.local/share/ke-wan-ji-media/` | `/Users/Shared/nas/bak/` |
| `n1noble1` | 大视频转码，`/opt/gameidea-media/` | `/mnt/nas/bak/` |

两边都能在 NAS 根目录下的 `syncthing/soho/gitty/game-ideas-store/` 查看项目。实际运行的是各自的本地副本。MacBook Pro 关机不影响运行。Mac mini 关机时，N1 可继续处理已经入队的大视频，新增任务和上传等 Mac mini 恢复后继续。

- **只想看用量和费用**，运行第 1 节的查询即可。
- **想调整容量或视频大小**，看第 2 节的参数表，再按第 3 节发布。
- **查队列、暂停、重试或回退**，看第 4 节。
- **再接入一台转码机**，看第 5 节。

## 1. 查看用量，判断是否需要扩容

在管理电脑的项目根目录运行。需要 Node.js 24 和已登录的 Cloudflare CLI（`cf`）。

```bash
npm run media:budget
```

例如看到 `7.215 / 40 GB`，表示已预留约 7.215 GB，还能新增约 32.785 GB。预留量包括在途写入和结果未确认的上传，可能比桶内实际文件稍大。操作数旁的日期是最近一次同步的 UTC 日期。

**用量读取线上记录，上限和费用估算读取本地配置。** 修改文件后可先用这条命令试算。要确认线上生效，还需完成第 3 节的同步核对。

### 会花多少钱

提高上限本身不会预购空间。R2 按账期内每天的存储峰值取平均值，Standard 每月有 10 GB 月免费量。以下假设整月保持表中用量、免费量都可供本站使用，且操作次数在免费范围内。

| 整月用量 | 本订阅在 2027 年 3 月 15 日前 | 调价后 |
| --- | ---: | ---: |
| 10 GB 以内 | $0 | $0 |
| 40 GB | $0.45 | 约 $0.56 |
| 50 GB | $0.60 | $0.74 |

本站订阅在 2027 年前开通，超出免费部分的单价由每 GB 月 $0.015 调至 $0.0185。按现有每天 5,000 次 A 类操作和 Workers 免费版限制估算，本站受控路径的请求量在免费范围内。其他桶、直接写入 R2、升级套餐都可能改变费用。详见 [R2 定价](https://developers.cloudflare.com/r2/pricing/) 和 [Cloudflare 实际账单](https://dash.cloudflare.com/?to=/:account/billing/billable-usage)。

**账户的 1 美元邮件告警只发通知，不会停扣。** 要修改金额或收件人，按 [Cloudflare 预算告警说明](https://developers.cloudflare.com/billing/manage/budget-alerts/) 编辑现有规则 `Gameidea - account usage USD 1`。项目里的容量上限仅约束经媒体 Worker 写入的内容。

## 2. 改哪一项

在管理电脑上编辑 [web/src/lib/media-limits.ts](web/src/lib/media-limits.ts)。下表为本手册编写时的配置。数字使用十进制，1 GB 等于 1,000 MB，1 MB 等于 1,000,000 字节。数值参数直接填写数字，保留行末逗号。

| 想调整的内容 | 字段 | 当前值 | 触发后的行为 |
| --- | --- | ---: | --- |
| 免费额度用尽前提醒 | `firstWarningGB` | 9 GB | Mac mini 写日志并尝试发送系统通知 |
| 接近总上限时提醒 | `secondWarningGB` | 35 GB | 再提醒一次，仍可上传 |
| 云端总容量 | `maxStorageGB` | 40 GB | 视频、图片、封面合计，刚好达到上限允许写入，再多 1 字节即拒绝 |
| 每日 A 类操作 | `dailyClassA` | 5,000 次 | 上传和列目录共用，每天北京时间 08:00 重置 |
| 大小视频分界 | `maxSourceVideoMB` | 100 MB | 按原片字节数分流。只要达到这个数值就归大视频组，没有另设 500 MB 上限 |
| 转码后 MP4 上限 | `maxUploadVideoMB` | 20 MB | 超过只上传封面，详情保留原始链接。仍会消耗下载和转码资源 |
| 原图片下载上限 | `maxSourceImageMB` | 24 MB | 限制图片下载大小 |
| 单张 WebP 上传上限 | `maxUploadImageMB` | 95 MB | 云端拒绝超限图片或封面 |

同一文件的 `mediaPool` 管理两台机器的本地处理规则。

| 参数 | 默认值 | 用途 |
| --- | --- | --- |
| `largeTargetMB` | 19 | N1 的 MP4 成品目标，包含音频和容器，封面另计。不得高于 `maxUploadVideoMB` |
| `largePreset`、`largeThreads`、`largeFPS` | veryfast、3、24 | Linux 编码速度、x264 线程数及大视频帧率上限 |
| `largeAudioKbps`、`largeMaxKbps`、`largeMinKbps` | 64、1200、96 | 音频预算和视频码率上下限，单位为 kbps |
| `largeAttempts` | 3 | 成品超标时降低码率重新编码，最多编码三次，不重复下载 |
| `largeDownloadSeconds`、`largeEncodeSeconds` | 3600、14400 | 单次大视频下载和单次编码超时，单位为秒 |
| `minFreeGB` | 2 | 开始下载前，NAS 除原片外至少还要有的可用空间 |
| `macConcurrency`、`nodeConcurrency` | 2、1 | 每台机器同时处理的任务数。N1 保持单任务较稳妥 |
| `macIntervalSeconds`、`nodeIntervalSeconds` | 600、300 | 前者仅用于 Mac mini 连续失败后的退避，后者是 N1 每轮结束后的等待秒数。Mac mini 两个常驻定时器的间隔由安装脚本统一设为 60 秒 |
| `heartbeatSeconds`、`leaseSeconds` | 30、900 | 每 30 秒更新任务目录时间。超过 15 分钟无心跳，由 Mac mini 在下次检查时回收 |
| `retrySeconds`、`repeatRetrySeconds` | 3600、86400 | 首次失败与重复失败的重试间隔 |
| `macRoot`、`linuxRoot` | 各平台的 NAS 媒体目录 | 两个路径必须指向同一份 `gameideavideo` 目录 |

N1 从 19,000,000 字节中留出 6% 余量，按时长算出总码率，扣除音频预算后分给视频，最长边最多 1280 像素。码率不足时降低分辨率和帧率。成品按实际大小复查，超过目标会降码率重试。若视频太长、达不到最低码率，或重试后仍超标，只交付封面并保留原站链接。下载或编码发生故障会重试，不会被当作正常完成。

保持 `0 < firstWarningGB < secondWarningGB < maxStorageGB`。缩容前先查线上预留量，若新上限低于预留量，连同步列目录也会被拒绝。缩容不会删除已有文件或降低已产生的费用。NAS 副本不占用这 40 GB。

### 示例：从 40 GB 调到 50 GB

只将下面两行替换进原配置，保留 9 GB 提醒和其他设置。

```ts
secondWarningGB: 45,
maxStorageGB: 50,
```

运行时只读这一份参数。测试另有固定的边界值和费用预期，用来发现误改。这个例子还需同步更新两处测试。

| 文件 | 示例中需要调整的断言 |
| --- | --- |
| [tests/media.test.mjs](tests/media.test.mjs) | 把第二档的 `34_999_999_999` 改为 `44_999_999_999`，`warningGB: 35` 改为 `warningGB: 45`，容量边界的 `39_999_999_999` 改为 `49_999_999_999` |
| [tests/media-worker.test.mjs](tests/media-worker.test.mjs) | 账本边界的 `39_999_999_999` 和 `40_000_000_000` 分别改为 `49_999_999_999` 和 `50_000_000_000`。满额费用预期从 `0.45`、`0.555` 改为 `0.60`、`0.74` |

若调整分界或 19 MB 目标，还要核对 [队列测试](tests/media-queue.test.mjs) 和 [原片下载测试](tests/media-source.test.mjs)。调整 MP4 或每日操作数时，核对上表两份测试中相应的断言。保留“刚好允许”和“超出一字节拒绝”的检查。

## 3. 修改参数和发布

在管理电脑的项目根目录操作。以下命令适用于已配置好的两台机器。每步成功后再继续。

### 首次启用增量扫描

1. 通过受控渠道为**主站 Worker** 和 Mac mini 配置同一个独立的只读令牌 `MEDIA_CHANGES_TOKEN`。Mac mini 文件为 `~/.config/ke-wan-ji/media-changes.env`，权限严格为 `0600`，仅含一行该变量的赋值。上传继续用单独的 `media-upload.env`。两个文件都留在用户配置目录。不要复用写入或上传密钥，也不要向 Render、N1、仓库或日志传送令牌。
2. 按 [DEPLOY.md](DEPLOY.md) 发布主站并核对三个入口。在 Worker 域名请求 `GET /api/media/changes?after=latest`，无凭据应返回 401。503 可能表示未配置 Secret。此次调度改造无需迁移、重建服务或发布媒体 Worker。
3. 按下文分别预检两台机器。Mac mini 直接从暂存副本检查 Node 24、脚本、两个 plist 及只读令牌。认证或预检失败时保留原任务。都通过后先更新 N1，再更新 Mac mini。两个节点须使用一致的共享策略摘要。

### 第一步　确认发布范围

| 这次改什么 | 要更新谁 |
| --- | --- |
| 只改 `mediaPool`，例如 19 MB 目标、线程数、心跳或轮询间隔 | 所有转码机及 Mac mini |
| 改 `mediaLimits`，包括 100 MB 分界、40 GB 总容量、20 MB 上传上限 | 独立媒体 Worker、所有转码机及 Mac mini。按 [部署手册](DEPLOY.md) 发布主站和 Render |
| 只改账户邮件告警 | 在 Cloudflare 控制台修改，不用发布代码 |

先查看第 4 节的队列状态。尽量等 `jobs: 0` 后再改配置，保留正在运行的工作。Mac mini 逐页核对云端限额，每台转码机领取前核对任务的配置摘要。版本不一致时应补齐部署，不能通过清空数据库解决。

```bash
git status --short --branch
npm run media:budget
npm test
bash scripts/deploy-media-host.sh worker n1noble1 --check
bash scripts/deploy-media-host.sh macmini macmini --check
```

`--check` 仅传送临时副本做校验。检查 NAS 路径、工具和文件校验值，保留正在运行的程序。Mac mini 的预检会用 `node scripts/media-discover.mjs --check` 请求一次最新批次号，不改游标、待办或 NAS。

### 第二步　仅在修改云端限额或媒体 Worker 时执行

主站 CI 只构建独立媒体 Worker。确认当前提交与待发布版本一致，先预演，核对私有媒体桶 `ke-wan-ji-media` 和专用预算数据库绑定 `BUDGET`。

```bash
npm run build:media && (cd media-worker && cf deploy --prebuilt --no-provision --dry-run)
```

确认后从同一份构建发布。普通调额无需执行迁移、重建桶或上传密钥。

```bash
(cd media-worker && cf deploy --prebuilt --no-provision --message "media limits $(git rev-parse --short HEAD)")
```

### 第三步　更新本地运行副本

[部署脚本](scripts/deploy-media-host.sh) 只复制指定文件，在 NAS 的 `download/backup-bycodex/` 中创建独立备份。Linux 节点不会收到上传程序、密钥或 Mac mini 的状态文件。遇到忙碌提示，等该机本轮处理结束后再执行。

```bash
bash scripts/deploy-media-host.sh worker n1noble1 --apply
bash scripts/deploy-media-host.sh macmini macmini --apply
```

增加节点后，每个节点各执行一遍第一条命令，最后更新 Mac mini。Mac mini 安装程序确认两个任务均空闲，备份运行文件、已有 plist 和受限的两份 JSON 状态，再替换并加载两个定时器。停止或加载失败时恢复原文件及已停止的任务。记下每台机器输出的备份路径。备份不含 Secret，状态仍含源地址，须限制访问。

**手动强制核对会实际执行工作。** 先确认预算、NAS 和空闲状态。`--sync --force` 读取完整目录和 R2 清单，可能清退已无引用的队列项、下载、转码、上传并归档。配额暂停优先，强制核对不会提前解除暂停。只做检查时用上一节的 `--check`。

```bash
ssh macmini 'bash -se' <<'REMOTE'
cd "$HOME/.local/share/ke-wan-ji-media"
plist="$HOME/Library/LaunchAgents/net.gameidea.media.plist"
export PATH="$(dirname "$(plutil -extract ProgramArguments.0 raw -o - "$plist")"):/opt/homebrew/bin:$PATH"
node scripts/media-sync.mjs --sync --force
REMOTE
```

### 第四步　验收

用第 4 节的命令确认定时任务正常，Mac mini 日志出现 `failures: 0` 和 `stopped: false`。有任务正在转码时，`queued` 可以大于零。核对下方三份配置的摘要相同。若同时发布了网站，还应核对 [三站验收步骤](DEPLOY.md) 中的版本和数据接口。

```bash
shasum -a 256 web/src/lib/media-limits.ts
ssh macmini 'cd ~/.local/share/ke-wan-ji-media && shasum -a 256 web/src/lib/media-limits.ts'
ssh n1noble1 'cd /opt/gameidea-media && sha256sum web/src/lib/media-limits.ts'
```

## 4. 队列、日志与故障恢复

### 查看谁正在做什么

管理电脑和两台机器共享 NAS。以下命令在管理电脑的项目根目录执行，任选一个入口查看同一队列。

```bash
node scripts/media-node.mjs --status
ssh n1noble1 'cd /opt/gameidea-media && bin/node scripts/media-node.mjs --status'
```

每个媒体键只有一个固定目录，下面只移动代表处理状态的子目录。这样既能按文件名查找，也能避免多台机器在不同队列重复创建同一任务。示例中列出的是同一任务可能经历的状态，不会同时出现。

```text
gameideavideo/
├── queue/
│   └── v-123-example.mp4/
│       ├── job.json                   来源、大小、分组和配置摘要
│       ├── pending-large/             等待大视频处理机
│       ├── processing-时间-机器-批次/   领取成功，原片与临时文件在其 v1/ 下
│       ├── completed/                 有 result.json 和待上传成品
│       └── failed/                    失败，查看 error.json 或节点日志
└── archive/v1/                        完成上传后的 MP4 与 WebP 归档
```

- `pending-small` 和 `pending-images` 由 Mac mini 领取。`pending-large` 由 N1 或新增的大视频节点领取。读取不到原片大小时先记入本机重试计划，不直接下载。
- 同一共享文件系统内的原子重命名决定谁领到任务。超时回收后，旧进程无法再提交该次结果。NAS 客户端可能短暂显示旧状态，稍后再查，不要手动复制任务。
- Mac mini 先核对已上传对象、同时预留主文件和封面所需容量，再逐个上传。中断后只补缺失的对象。完成归档后清除该任务。总量没有变化时也会检查远端完成的任务。
- `paused: true` 表示队列暂停领取。检查容量和 A 类额度。正常情况下由 Mac mini 复查后自动解除，勿手动删除保护标志。
- 已完成结果优先上传（P0），其次为新增帖（P1）、换媒体（P2）、到期重试（P3）和全量补漏或旧任务（P4）。新增和更新各自按新批次优先。同级同批先到先处理。等待满一小时的可领取任务优先，最早的先做。状态命令显示分组、优先级和等待秒数。切换发生在当前小轮结束后。

### 增量发现与每日核对

| Mac mini 定时器 | 入口和日志 | 状态和锁 |
| --- | --- | --- |
| `net.gameidea.media.discover` | `scripts/media-discover.mjs --once`，`discovery.log` | 写 `discovery.json`，占用 `discovery.lock.sqlite` |
| `net.gameidea.media` | `scripts/media-sync.mjs --sync`，`sync.log` | 写 `state.json`，占用 `lock.sqlite` |

两个 LaunchAgent 都在加载时运行，之后每 60 秒触发。扫描器从固定 Worker 域名按批次拉取，每页落盘，单次约 45 秒，单请求最多 10 秒。首次用最新批次号建立新代次。处理器首次成功核对后保存完整引用。后续仅清理同代次中处理器已经持久接收的变化。确认只表示处理器已接手，成品还需看 NAS 和上传结果。长转码、NAS 离线或配额暂停时扫描仍能继续。

正常增量处理不翻目录，空闲或只等 N1 时不盘点 R2。北京时间每天 04:00 后首次运行做全量核对，离线多天只补一次。分页前后总数和更新时间必须一致，行数、帖子 ID 和 R2 清单也须完整。失败留待下轮重试。管理员手动增删改和历史遗漏通过这一步补齐。

### 定时任务和日志

观察一期时，以两个定时器开始正常运行后的连续 168 小时为窗口。按 UTC 时间戳读取每行 JSON，汇报时换算为北京时间。扫描器的 `batches` 只包含有候选帖的批次，`delayMs` 从入库时间算到该页写盘成功。处理器按轮记录 `catalogPages`、`lists`、`listMs`、`puts`、`uploaded`、`failures` 和暂停状态。请求数包含失败的尝试，异常中断且未输出摘要的轮次需单独标明。节点的 `claimed.waitMs` 和 `completed.convertMs` 分别反映领取前等待和处理耗时。N1 的记录在 systemd 日志，按 `lane` 分组。时钟异常或没有样本时不记零。

每天核实游标与确认、04:00 全量核对、队列最老等待、暂停和预算。周末汇总有效样本数、P50/P95、每百组上传的 R2 操作数及遗漏时段。先确认真实新增、N1 回传与每日核对均有成功样本，再根据瓶颈决定是否实施二期的清单缓存、轮询调优或分类重试。

```bash
ssh macmini 'for label in net.gameidea.media.discover net.gameidea.media; do
  launchctl print "gui/$(id -u)/$label" | grep -E "state =|last exit code|run interval"
done'
ssh macmini 'cd ~/.local/share/ke-wan-ji-media && tail -n 30 discovery.log sync.log'
ssh n1noble1 'systemctl list-timers --all gameidea-media.timer --no-pager'
ssh n1noble1 'journalctl -u gameidea-media.service -n 30 --no-pager'
```

Mac mini 使用当前登录用户的 LaunchAgent，空闲时显示 `not running` 和上次退出码 0 属于正常情况。Linux 的定时器为 `active`、服务在两轮之间为 `inactive` 也正常。N1 立即领取一次可执行 `ssh n1noble1 'systemctl start --no-block gameidea-media.service'`。

| 现象 | 处理方法 |
| --- | --- |
| 一段大视频一直在处理 | 看心跳目录的修改时间、N1 的进程和日志。高分辨率原片可能需要几十分钟。心跳仍更新时不要重新派发 |
| 配置不一致 | 核对摘要、任务创建时间和对应版本。更换全部节点后再让 Mac mini 复查 |
| 429 或超额暂停 | 运行 `npm run media:budget`。当日操作用尽可等北京时间 08:00 后复查。整组文件放不下时即使还有少量空间也会暂停 |
| 503 或预留量异常 | 检查媒体 Worker、D1 和 R2，失败的写入可能仍占额度。不要清空预算表 |
| 只有封面或原始链接 | 核对 `previewOnly`、`ignored`、原站可达性。旧版按 100 MB 跳过的 `originalOnly` 会重新分流。已上传视频、明确忽略项和已有封面标记不会被强制重做 |
| 队列不可用 | 检查 NAS 挂载与目录权限，尤其是 Linux 的 `gameidea-media` 用户能否重命名 Mac mini 创建的目录。不要在未挂载时创建同名本地目录 |

### 暂停、恢复和回退

先停扫描器，暂停所有处理机的定时器，等在途转码和上传完成。停止 Linux 定时器不会中断已启动的转码。确认 Mac mini 处理器空闲后再执行最后一行，避免 `bootout` 中断运行中的任务。

```bash
ssh macmini 'launchctl bootout "gui/$(id -u)/net.gameidea.media.discover"'
ssh n1noble1 'systemctl stop gameidea-media.timer'
ssh macmini 'launchctl bootout "gui/$(id -u)/net.gameidea.media"'
```

若只做临时维护，恢复原来的任务即可。

```bash
ssh n1noble1 'systemctl start gameidea-media.timer'
ssh macmini 'launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/net.gameidea.media.discover.plist"'
ssh macmini 'launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/net.gameidea.media.plist"'
```

**重建基线**　游标超前时扫描器会重新请求最新批次号。损坏文件保存在原目录的 `*.corrupt-*`。代次不同或仅丢失处理状态时，处理器等待完整核对再确认。需要人工重建时，先按上方步骤停任务，在受限目录备份两份状态，仅移走 `discovery.json`，保留最新 `state.json`、重试和暂停标记。先恢复扫描器，确认新基线落盘后再恢复处理器和 N1。首次运行会实际全量核对和处理待办。

**回退到单个 600 秒任务**　先确认旧容量上限能容纳当前预留量。停止任务并另存最新进度，从本次备份恢复两台机器相互兼容的脚本、配置和原定时器。移出新增扫描器的 plist，核对共享摘要后仅加载原 Mac mini 处理器并恢复 N1 定时器。保留当前 `state.json` 的 `ignored`、`retries`、`stopped`，不要用旧状态覆盖新进度。核实旧程序完成一次全量核对。禁止清空 NAS、删除归档或回写旧预算。只读接口可以保留。再次启用增量调度时重新建立基线。

## 5. 再接入一台处理机

假设新机器是带 systemd 的 Linux，SSH 别名为 `n1noble2`，主机名唯一。每台新机器只需要访问 NAS 和媒体源。不要复制上传密钥，不要启动第二个 Mac mini 调度器。

1. 将相同 NAS 共享挂载到 `/mnt/nas/bak`。确认 `gameideavideo/archive` 和 `gameideavideo/queue` 都存在。
2. 在新主机安装适合其架构的 Node.js 24、FFmpeg、ffprobe、cwebp、curl、flock 和 shasum。FFmpeg 需要 libx264 和 AAC。现有 N1 的工具位于 `/opt/gameidea-media/bin`，依赖库位于同机的 `tools/`，这些二进制文件不能直接跨架构使用。
3. 在新机器以 root 身份执行下方初始化命令。若已创建账户或安装专用 Node，保留已有配置。确认 NAS 授予服务账户读写任务目录的权限。

```bash
id gameidea-media >/dev/null 2>&1 || useradd --system --user-group --create-home --home-dir /var/lib/gameidea-media --shell /usr/sbin/nologin gameidea-media
install -d -m 755 /opt/gameidea-media/bin
node -v
test -x /opt/gameidea-media/bin/node || ln -s "$(command -v node)" /opt/gameidea-media/bin/node
runuser -u gameidea-media -- test -w /mnt/nas/bak/gameideavideo/queue
```

4. 回到管理电脑，在项目根目录预检并部署。将示例 SSH 别名换成新机器的实际名称。

```bash
bash scripts/deploy-media-host.sh worker n1noble2 --check
bash scripts/deploy-media-host.sh worker n1noble2 --apply
ssh n1noble2 'systemctl list-timers --all gameidea-media.timer --no-pager'
```

默认每台 Linux 机器每次只处理一个大视频。增加节点后会自动竞争 `pending-large`，无需手动分配编号。若需要专门处理小视频或图片，可在该机运行 `systemctl edit gameidea-media.service`，用下面的覆盖配置选择分组。其他参数仍由共享文件管理。

```ini
[Service]
ExecStart=
ExecStart=/usr/bin/flock -n -E 0 /var/lib/gameidea-media/encoding.lock /opt/gameidea-media/bin/node scripts/media-node.mjs --once --lanes small,images
```

确认下次触发后的日志出现该机的 `claimed` 和 `completed`。需要移除节点时运行 `systemctl disable --now gameidea-media.timer`，等当前服务退出。其余机器会继续领取相同分组的待办。
