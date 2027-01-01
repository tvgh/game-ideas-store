# 游戏点子

[主站](https://www.gameidea.net/) · [Cloudflare 入口](https://ke-wan-ji.yiche.workers.dev/) · [Render 入口](https://ke-wan-ji.onrender.com/) · [数据统计](https://ke-wan-ji.yiche.workers.dev/stats) · [列表 API](https://ke-wan-ji.yiche.workers.dev/ideas?limit=5)

React、Vite、Tailwind、TanStack Router 和 TanStack Query 构建展示页。Cloudflare Workers Static Assets 提供静态页面，同域 Worker 处理读写请求，D1 存储游戏、筛选索引和全文索引。线上写入无需重新构建网站。

## 外部系统写入

管理员可在「后台控制台 → 游戏入库统计」查看每批插入、跳过、覆盖条数和涉及的游戏 ID。点击时间展开明细，点击 ID 查看当前游戏。

在项目根目录运行 `npm run logs:imports` 查看最近 24 小时的[线上批量导入日志](CLOUDFLARE.md#批量写入日志)，或打开 [Cloudflare 线上日志](https://dash.cloudflare.com/?to=/:account/workers/services/view/ke-wan-ji/production/observability/logs) 筛选 `event = save_batch`。

向 `https://ke-wan-ji.yiche.workers.dev/save` 发送 POST 请求。把生产密钥放在调用方的服务端密钥管理中，并通过 `Authorization: Bearer <SAVE_API_KEY>` 传入。避免把密钥放进前端或 URL。

```sh
curl --fail-with-body https://ke-wan-ji.yiche.workers.dev/save \
  -H "Authorization: Bearer $SAVE_API_KEY" \
  -H "Content-Type: application/json" \
  --data-binary @sample.json
```

- 请求体沿用 [sample.json](sample.json) 的 `generated_at`、`window`、`ideas` 结构。单次最多 1000 条，请求体不超过 512 KiB。
- 新增游戏至少提供 `postid`、`title`、`posted_at`。日期使用带时区的 ISO 8601 格式。链接仅允许 HTTP 或 HTTPS。整批校验通过后才写入，记录内容会公开展示。
- `game_type` 可选，填写单个游戏类型，如 `"模拟"` 或 `"竞技"`，最多 80 个字符。保存时去除首尾空白，缺失、`null` 或空白按未注明处理，不计入类型筛选项。
- `ideas[].prompt` 是可选的提示词字符串，保留原文中的空格和换行。新增时缺失或为 `null` 则保存为 `""`。列表和详情接口会公开返回提示词，请勿提交敏感信息。
- 新请求无需传 `source_lang`、`evidence` 和 `hype_note`。旧请求仍可携带这三个字段，未提交的字段不会补写。
- 建议把 `postid` 作为十进制字符串发送，例如 `"2136465732909281480"`。接口也接受未丢失精度的整数原文。JavaScript 调用方应在读取源数据时就保留字符串。
- 重复 `postid` 按字段合并。新的非空值替换旧值，空白字符串、空数组、空对象、`null` 和缺失字段保留旧值。非空数组整体替换。只有批次时间或采集窗口变化、内容相同时跳过。同一批内按提交顺序处理，同一 ID 可以先插入再覆盖。
- 已有游戏可以仅提交 ID 和要补充的字段，例如 `{"ideas":[{"postid":"123","prompt":"生成一片森林"}]}`。新 ID 缺少标题或发布时间会导致整批校验失败。无凭据或凭据错误返回 401，格式错误返回 400，超出字节限制返回 413。
- 成功返回 JSON，含 `status: "ok"`、`backend: "d1"`、`total` 及本批 `received = added + updated + skipped`。三个结果列表分别为 `added_postids`、`updated_postids`、`skipped_postids`，`updated_fields` 逐项对应覆盖的 ID。只有插入会增加全库数量。
- 可用 `GET /ideas/<postid>` 立即验证写入。列表 API 默认缓存首屏一分钟，网页用 `fresh=1` 绕过缓存。在已打开的页面点击「刷新游戏目录」即可重新取数。页面没有定时轮询，距上次总数检查满两小时后切回标签页会再次检查总数，单纯覆盖不会引起总数变化。
- 不要向 Render 静态站发送密钥或写入请求。它没有配置 `/save` 转发，可能返回空的 HTTP 200。

## 媒体和费用

调整存储上限、视频大小或费用提醒，请看[媒体容量与费用操作手册](MEDIA.md)。手册包含调整上限、查看队列、部署 Mac mini 和 N1、增加并发处理机及回退步骤。

列表只显示视频封面，打开详情后点击「播放演示」才加载 MP4。原始媒体地址保留在详情和 API 中。Mac mini 处理图片和小于 100 MB 的视频。N1 处理大于等于 100 MB 的视频，目标文件不超过 19 MB。Mac mini 统一上传，两个前端共用 `media.gameidea.net`。在仓库运行 `npm run media:budget` 可以查看已预留容量、当日上传和列目录次数、免费额度估算。详见[费用保护和同步说明](CLOUDFLARE.md#媒体费用和保护)。

## 查询

| 接口 | 说明 |
| --- | --- |
| `GET /stats` | 总量和最后更新时间 |
| `GET /ideas?limit=20` | 最新在前，返回 `ideas`、全库 `total` 和 `next_cursor` |
| `GET /ideas?limit=20&cursor=...` | 使用上页的字符串游标继续，保留原筛选和排序条件 |
| `GET /ideas?sort=oldest&facets=1` | 最早在前，首屏附带全库标签计数 |
| `GET /ideas?q=滑板&platform=browser` | 按标题、作者、玩法等全文检索，结合筛选 |
| `GET /ideas?prompt=1` | 只返回有提示词的游戏，排除空白文本。可与 `playable=1`、`repo=1` 同时使用，须满足所有选中的资源条件 |
| `GET /ideas?game_type=动作&game_type=策略&playable=1` | 查询可试玩的动作或策略游戏，类型可多选，英文大小写不敏感 |
| `GET /ideas?tool=blender&tool=three.js&lang=en&playable=1` | 同类标签取并集，不同类别取交集 |
| `GET /ideas/2136672703889482144` | 单条详情，未收录时返回 404 |

其他筛选项有 `model` 和 `repo=1`。列表默认 50 条，上限 100 条。为兼容旧接口保留 `offset`，深翻页使用游标。查询和写入均使用参数绑定。D1 按读取行和写入行计算额度，索引、触发器和全文检索会影响用量。

## 开发与上线

Web、Android 和 iOS 共用 `web/src/`。本地打包、签名热更新与 GitHub Actions 见 [移动端维护说明](MOBILE.md)。

推送代码到 `main` 后，GitHub Actions 自动测试并向 Cloudflare 和 Render 发布同一个提交。前端变更还会自动发布 App 热更新。仅改动文档和旧服务 JSON 数据时跳过构建。操作命令、重新部署、验收和回滚见 [双平台部署手册](DEPLOY.md)。Agent 从 [AGENTS.md](AGENTS.md) 开始，本地启动和数据恢复见 [Cloudflare 运维说明](CLOUDFLARE.md)。

两站使用同一套前端代码。Render 静态站把读取请求转发到 Cloudflare Worker，共用同一个 D1。外部系统只向上面的 Cloudflare 地址写入。旧版 Render Python 服务保留给原有调用方，它写入的 `ideas.json` 不会自动同步到 D1。
