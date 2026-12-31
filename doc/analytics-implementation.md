# 游戏点子访问统计与行为埋点分期实施计划

> **当前只做[一期](#phase-1)**　将 Cloudflare 已有的访问统计和当日额度接入管理后台。直接查询最近 30 天的变化，无需自行在 D1 存储历史数据。
>
> **后续按需启动**　二期用 Workers Analytics Engine（WAE）记录搜索点击并统一管理模块，三期再引入客户端合批。后续采集、配置与归档均可独立于一期决定。
>
> **技术栈**　Node.js 24、npm、TypeScript、React、Cloudflare Workers、Analytics SQL。二期起增加 WAE、D1 当前配置和配置审计。沿用现有测试工具。

## 分期总览

| 阶段 | 做完能看到什么 | 什么时候值得开工 |
| --- | --- | --- |
| [一期 · Cloudflare 只读 API](#phase-1) | 主站访问趋势与来源、当日 Workers 和 D1 额度消耗 | **现在**。复用已有数据，在后台直接查看 |
| [二期 · 搜索点击与模块管理](#phase-2) | 搜索结果点击趋势、游戏排行、采集总开关。每个模块注册一次，自动生成用量统计和独立开关 | 需要知道用户每天从搜索结果点开了哪些游戏 |
| [三期 · 搜索、详情与试玩](#phase-3) | 搜索有无结果、哪些游戏被查看和点击试玩、客户端上报花费 | 需要区分搜不到游戏、只看详情、点击试玩这几种情况 |
| [四期 · 账号、收藏与功能](#phase-4) | 登录、注册、收藏变更，以及筛选、趋势、分享等功能的使用次数 | 有具体的账号流程或功能优化任务。两个模块可分开做 |
| [五期 · 曝光与转化](#phase-5) | 搜索点击率、详情试玩转化率、列表曝光及试玩点击率 | 需要比较展示机会不同的游戏，且能验证分子分母来自同一批展示 |
| [六期 · 回访与留存](#phase-6) | 会话、活跃时长、估算 UV、次日和第 7 日留存 | 需要判断用户是否回来，且已确认标识用途、保存期限和退出方式 |
| [独立扩展](#extensions) | 受控网页统计、其他入口、长期历史 | 分别按实际需求启动，无需等六期完成 |

**一期验收后可以暂停后续开发。** 需要自定义行为统计时再启动二期。二期完成后可直接做 4.1 的账号与收藏统计。4.2 的功能使用、五期和六期分别依赖三期，彼此独立。

## 共同约束

- **范围**　一期只读主站访问统计与账号用量，原有访客端行为不变。二期起建议首个自定义采集渠道仅为 `web_main`（`https://www.gameidea.net`）。Worker 默认域名、Android、iOS 各自默认关闭。Render 永久排除在自定义采集之外。开发和自动化测试使用模拟响应或隔离数据集。
- **许可（二期起）**　自定义采集尚未实施。新增采集项默认关闭，明确渠道、事件、保存期限、隐私告知和适用的同意流程后才可启用。未选择、拒绝、过期、读取失败、后台操作和可识别管理员均跳过。匿名或跨入口时可能无法识别管理员，注明覆盖限制。
- **数据**　访问分析只提供聚合结果。统计载荷、统计日志和 WAE 禁止写入搜索词、原始 IP、账号 ID、邮箱、昵称、Cookie、完整 URL、表单、错误原文或堆栈。游戏 ID 始终是 1 至 30 位数字字符串。无个人明细、账号检索、会话回放或跨设备合并。热搜词不在各期范围内。
- **业务优先**　统计故障不得阻断浏览、搜索、登录、收藏或外链跳转。禁止为统计补发业务请求、重复查询游戏或转发至另一个 Worker。优先复用已有会话结果。仅当候选请求带会话 Cookie 且缺少可信角色时，允许[一次只读会话检查](#click-guard)，不按事件重复查。WAE 不参与权限、排序或存量计算。
- **成本**　所有启用渠道及公共开销合计，新增 Worker 调用目标 **≤ 5,000 次／UTC 日**。同账号其他项目及本站业务优先。以接入前相同业务操作为基线。关掉采集后，后台查询、配置等公共开销仍计入预算。新增调用、WAE 写入与查询次数分开计。访客端禁止心跳、空批次、策略轮询。管理员前台查看额度的刷新请求计入公共开销。
- **日期**　网页流量按 Cloudflare 事件时间、自定义行为按 WAE 自动记录的写入时间，均按北京时间自然日展示，区间左闭右开。额度日从 UTC 00:00（北京时间 08:00）开始。报表标注范围、时间、渠道、采样和缺失时段。确认覆盖且无事件才显示 0，未启用显示「未采集」，查询失败显示「暂不可用」，分母为零显示「—」。

### 动工前对照现状

原方案记载的 2026-12-30 UTC 核对结果仅作基线。实施时按目标提交复查，以下记录不代表最新线上状态。

| 已有能力 | 本次规划如何利用 |
| --- | --- |
| 三个网页入口当时均为 `c03fe74`，生产 D1 已应用 [0007](../migrations/0007_user_roles.sql) 和 [0008](../migrations/0008_search_clicks.sql) | 沿用角色与搜索排行。下文迁移编号按顺序实施举例，跳期时以实际下一个空闲编号为准，已应用的迁移不重跑 |
| 主站有 Web Analytics 自动注入，Worker 默认域名和 Render 当时未检出 | 一期通过 API 查看流量与来源，性能指标仍在 [Cloudflare 控制台](https://dash.cloudflare.com/?to=/:account/web-analytics) 查看。Visits 不能代替 UV 或会话，两个系统的数字不相加 |
| [网站动态统计](../web/src/admin/console-page.tsx) 已有注册、有效登录会话、收藏和排行 | 保留原页面。有效登录会话不代表正在浏览的人数。`search_clicks` 是累计排行计数，不能据此还原每天的点击量 |
| [Worker](../worker/index.ts) 当前只定时清理认证数据，[配置](../cloudflare.config.ts) 关闭了自动调用日志 | 本机能列出数据集、查询账号用量，仍须在隔离 Worker 验证运行时权限、延迟和日志覆盖 |

---

<a id="phase-1"></a>
## 一期 · 集成 Cloudflare 只读 API

**交付两个后台页签**　在现有管理后台新增「访问分析」，下设「访问统计」和「当日额度」。管理员可以查看近 30 天的访问变化，也可以随时查看当日额度还剩多少。两个页签分别加载、刷新和处理错误。

**一期边界**　只读 Cloudflare 已有数据。沿用现有管理员鉴权，不在 D1 保存访问记录、额度快照或查询缓存，不新增迁移、定时任务、WAE 写入、访客端请求或统计脚本。保留原「网站动态统计」及现有业务行为。搜索点击、Render 排除、偏好和采集开关从二期开始。

### 1.1 接入只读查询

- [ ] 在 [cloudflare.config.ts](../cloudflare.config.ts) 配置 `ANALYTICS_SQL`，优先使用 [Analytics SQL 绑定](https://developers.cloudflare.com/workers/runtime-apis/bindings/analytics-sql/)。在 [worker/auth.ts](../worker/auth.ts) 和 [worker/admin.ts](../worker/admin.ts) 传递绑定并复用主站管理员鉴权。在隔离 Worker 中分别验证下表三个数据集的权限和实际返回字段。
- [ ] 在 `worker/admin.ts` 的 `isAdminRoute` 和 `handleAdmin` 注册 `GET /api/admin/analytics`。新增 `worker/analytics-reports.ts`，只接受下列报表和时间枚举。固定账号范围、主机名和查询模板，绑定时间参数，拒绝任意 SQL、账号、主机和额外参数。
- [ ] 在 [后台入口](../web/src/admin/console-page.tsx)、[请求封装](../web/src/admin/api.ts) 和新增 `web/src/admin/analytics.tsx` 接入页签。鉴权通过后才能读取内部缓存。仅缓存聚合数据，对浏览器另建 `private, no-store` 响应。若用 [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)，使用独立内部键和可缓存的聚合响应，不把对外响应传给 `caches.default.put()`。退出或切换账号后清除页面数据并停止刷新。

| 页签与请求参数 | Cloudflare 数据集 | 展示内容 |
| --- | --- | --- |
| 访问统计 · `report=traffic&range=30d` | `events.rumPageloadEvents` | PV、Visits、每日趋势，来源域名、国家或地区、设备、浏览器分布 |
| 当日额度 · `report=quota` | `events.workersInvocations` | 账号 Workers 请求用量估算，单列本站 `ke-wan-ji` 的贡献 |
| 同一次 `report=quota` 响应 | `events.d1BackendRequest` | 账号 D1 当日读取行数和写入行数，分别计算使用率 |

2026-12-31 本机通过 [Cloudflare Analytics SQL API](https://developers.cloudflare.com/analytics/sql-api/) 只读查到了主站 30 天窗口的每日访问量、账号当日 Workers 调用及 D1 读写行数。上线前仍须验证 Worker 运行时权限、统计延迟及与控制台的口径差异。本机登录凭据不进入项目或构建产物。

一期只验上表三项，按[验收环境分工](#verification)在本地验证后台、远程验证绑定与发布权限。二期启用前再验日志和 WAE。

### 1.2 访问统计

- [ ] 支持今天、昨天、近 7 天、近 30 天，对应 `today`、`yesterday`、`7d`、`30d`。默认近 30 天。近 7／30 天取截至昨天的完整北京时间自然日，今天截至查询时刻。页面显示实际起止日期。
- [ ] 仅查询 `requestHost = 'www.gameidea.net'`。按北京时间日界转换为 UTC，使用左闭右开区间。按 `toDate(timestamp + INTERVAL '8' HOUR)` 分组，以 `COUNT(*)` 计算 PV，以 `countIf(refererHost != requestHost)` 估算 Visits。对照 [Cloudflare 指标定义](https://developers.cloudflare.com/web-analytics/data-metrics/high-level-metrics/) 核验直接访问、外部来源和站内跳转。Visits 不代表独立访客。
- [ ] 显示区间合计和每日双折线。来源用 `refererHost` 按 Visits 排名，排除站内跳转，空值标为「直接访问或来源未知」。国家或地区、设备和浏览器分别按 `clientCountryCode`、`deviceType`、`userAgentBrowser` 汇总 PV。沿用自动注入现有范围，注明可能包含管理员访问及单页路由变化。
- [ ] 按主机、日期窗口和维度缓存聚合结果，最长 15 分钟，跨北京时间日期失效。打开、切换区间或手动刷新时读取。无返回行的日期保留日期刻度并标「无记录」，折线断开，不补零。查询失败单独显示错误，保留上次成功时间。

### 1.3 当日额度实时查看

- [ ] 以 **UTC 00:00 至查询时刻** 为统计窗口，独立于访问统计的日期筛选。显示北京时间起点、下次重置时间（北京时间 08:00）、各项已用量、日上限、剩余量、使用率和最近成功查询时间。
- [ ] Workers 先统计账号内 `invocationType = 'fetch'` 的 `COUNT(*)`，按 `scriptName` 区分本站与其他项目。本站已计入账号合计，调度、子请求及静态文件访问不可再叠加。D1 分别汇总账号各库的 `SUM(rowsRead)` 和 `SUM(rowsWritten)`，不读取业务表或 SQL 原文。
- [ ] 若账号使用 Free 套餐，按 [Workers 每日 10 万次请求](https://developers.cloudflare.com/workers/platform/limits/) 和 [D1 每日读 500 万行、写 10 万行](https://developers.cloudflare.com/d1/platform/pricing/) 核算。实施时核对实际套餐，无法确认日上限时只显示已用量。剩余量最低为 0，超额时显示超出量。本站每日 5,000 次新增调用是内部预算，二期开始按模块计量、按项目预警，三期增加批次分摊。
- [ ] 打开额度页立即查询。建议页签处于前台且可见时每 **60 秒**刷新一次，支持手动刷新。请求未完成时合并重复操作，隐藏、离开或退出即停，恢复可见时立即更新。仅刷新额度，不连带重查访问趋势。短时缓存最多 30 秒，手动刷新跳过缓存。跨 UTC 日丢弃昨日缓存和迟到响应。
- [ ] 标注「用量估算，Cloudflare 数据可能延迟」。最近成功查询时间只表示取数时间。若平台提供数据截止时间，单独展示。无权限、限流、数据缺失或超时时仅标记受影响项目，旧值注明「已过期」，不把取数失败显示为已用 0 或剩余 100%。后台查询自身也消耗请求额度。

### 一期验收单

| 勾选 | 操作 | 通过标准 |
| --- | --- | --- |
| [ ] | 未登录、普通用户、管理员依次访问，测试预热缓存、非法参数和写请求 | 分别返回 401、403、200。缓存不绕过鉴权。非法参数 400，非 GET 请求不能写入 |
| [ ] | 固定北京时间 2026-12-31，回放 12 月 1 日至 30 日的历史查询样本 | 30 个日期刻度。26 至 30 日的 PV 为 13、26、16、1、5，Visits 为 13、18、9、1、3，合计 61 和 44。前 25 天显示无记录。样本只用于测试 |
| [ ] | 切换四个区间，对照同一主机与时间窗口的 Cloudflare 查询结果 | 趋势、合计和各维度同步切换。记录抽样、时区或延迟造成的差异。不会改变额度日 |
| [ ] | 模拟 Free 账号，已用 25,000 次请求、读 100 万行、写 1 万行 | 使用率依次为 25%、20%、10%，余额依次为 75,000 次、400 万行、9 万行。本站请求不重复相加 |
| [ ] | 模拟前台计时、切走、恢复、手动刷新以及北京时间 07:59 跨至 08:00 | 进入立即查，前台每分钟刷新，隐藏后无轮询。换日重新取数，昨日迟到结果不覆盖今天 |
| [ ] | 让 D1 用量查询超时，检查管理员和普通访客的网络记录 | Workers 与访问统计仍可查看，D1 显示过期或不可用。访客端无新增请求，未新增 D1 统计表、写入、定时任务或自定义事件 |

- [ ] 在 [tests/admin.test.mjs](../tests/admin.test.mjs) 和新增 `tests/analytics-reports.test.mjs` 覆盖权限、日界、空值、合计、缓存与错误，运行 `node --experimental-strip-types --test tests/admin.test.mjs tests/analytics-reports.test.mjs`。浏览器实测前后台切换，按[通用验收](#release)完成构建和回归。
- [ ] **交付与回退**　远程隔离 Worker 实际读通三个数据集，本地用脱敏聚合样本核对两页结果后即可结束一期。出现问题时停用新页签和查询路由，原有网页统计、目录及管理功能照常工作，无统计数据需要回滚。

---

<a id="phase-2"></a>
## 二期 · 搜索点击与模块管理

**交付范围**　依赖一期。仅在主站接入 `search_result_click`，复用原搜索点击 POST，访客新增 Worker 请求为 **0**。「搜索点击」看近 7 天趋势和排行，「当日额度」管理开关、用量和预警。没有曝光分母，不算点击率。合批、调度、自动降频和访客标识留到后续阶段。

<a id="verification"></a>
<a id="binding-check"></a>
### 验收环境与平台限制

| 环境 | 必须验证 | 容易踩的坑 |
| --- | --- | --- |
| 本地全流程 | Node.js 24 和浏览器模拟 `https://www.gameidea.net`，访客与管理员分开。真实前后端、测试 D1、模拟 Google 与统计绑定。浏览器在导航前拦截请求，禁止回退到真实主站 | [后端](../worker/auth.ts)和[前端](../web/src/auth/api.ts)不接受独立测试域的同源登录。[setupFull](../tests/admin.test.mjs) 默认写死 localhost，模拟登录需同步调整请求基址、`AUTH_ORIGIN`、写请求 Origin 和模拟 OAuth 项目。保留生产白名单。当前 Vite 插件不模拟 Analytics SQL，开发模式省略真实绑定并使用测试数据 |
| 远程真实绑定 | 用短期 Bearer 保护独立最小 Worker，只开放固定样本和聚合。沿用一期三个只读数据源，二期实测隔离 WAE 写入、趋势、排行和[日志分组求和](#usage)。核对延迟、采样、截断与小数分摊 | 使用独立脚本名和隔离数据集，不接生产 D1、Google 或后台。令牌仅存临时 Worker Secret，测完移除。合并前核对 [CI](../.github/workflows/ci.yml) 的受限发布权限、`--no-provision` 和账号 WAE 可用性 |

**本次核对**　基于 `c03fe74`，临时副本显式配置 `bindings.analyticsSql()` 和 `bindings.analyticsEngineDataset({ name: "game_events_v1" })` 后，构建产物包含两项绑定，双站资源一致。2026-12-31 本机 `cf sql query` 已用现有 `save_batch` 验证顶层字段分组、求和。用量模板、WAE 趋势与前 20 查询均返回空集，仍需远程非空样本验收。

**平台限制**　[Worker 绑定](https://developers.cloudflare.com/analytics/sql-api/workers-binding/)自动限定账号，SQL 不加 `accountTag`、`zoneTag` 或 `FORMAT`。[每条语句只查一个数据集且必须有时间下界](https://developers.cloudflare.com/analytics/sql-api/limits/)。绑定不支持 Log Explorer 后端，须实测本账号 `logs.workersLogs`。不兼容时分别验证[账号 SQL HTTP API](https://developers.cloudflare.com/analytics/sql-api/)和 [WAE 专用 API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/)，只用独立只读 Worker Secret。无法核实的项目标明未通过，采集保持关闭。

### 2.1 入口和用户选择

[双站构建必须一致](../.github/workflows/ci.yml)。网页按运行时 `location.origin` 精确判断，勿用 `MODE === "render"`。沿用[移动构建和原生桥判断](../web/src/auth/useAuth.ts)，避免 App 热更新带入主站偏好。

| 入口 | 真实搜索结果点击 | 自定义采集 |
| --- | --- | --- |
| 主站非原生网页 | 同源 POST，满足[前端条件](#click-guard)附来源，否则空体 | 唯一显示偏好、读写偏好 Cookie 和允许写 WAE 的入口 |
| `https://ke-wan-ji.onrender.com` | 在 [recordSearchClick](../web/src/lib/game-link.ts) 发请求前返回。保留[目录与排行读取](../render.yaml) | 永久排除，初始化前退出，远程开关不可覆盖 |
| Worker 默认域名、移动端、本地 HTTP | 保留原空体业务请求。移动端仍由 [shareUrl](../web/src/platform/catalog.ts) 指向主站 | 无偏好入口、标识或 WAE 写入 |

- **同意范围**　主站无需登录即可拒绝或撤回。使用仅限当前主机的版本化偏好 Cookie（`Secure; Path=/; SameSite=Lax`），新用途超出原许可时重新征求同意。缺失、冲突、过期或读写失败均跳过。点击时重读，撤回同步到其他标签页，清理待发数据。
- **三个独立行为**　更新[隐私政策](../web/public/privacy.html)，区分原 D1 累计排行、Cloudflare 自动网页统计和自定义 WAE。关闭自定义采集不停止前两者。用无敏感信息的测试参数核对实际信标和日志元数据，含登录返回、后台和搜索路径。超出披露范围时按[网页统计切换](#extensions)处理，不重复注入。启用前确认许可、保存期及退出方式，核对 [WAE 三个月保留期](https://developers.cloudflare.com/analytics/analytics-engine/limits/)。

<a id="registry"></a>
### 2.2 模块只注册一次

在 `worker/analytics-registry.ts` 声明稳定的模块 ID、名称、事件、上报方式和字段校验。二期只有 `search_click → search_result_click`（`business`）。接入统一采集方法后，**白名单、模块开关、用量行、全站合计与预警自动扩展**。专属业务报表按需开发。

- 模块 ID、事件名各自唯一，不复用已退役标识。归属由服务端决定。新模块及已开启模块下的新事件默认关闭，无配置或日志也显示。关闭总开关保留各模块选择，恢复仅启用已批准事件，不补录。未知或已移除项不能采集。
- `0009_analytics_config.sql` 建当前配置和审计两表。[后台测试](../tests/admin.test.mjs)在 0007 后补齐 0008、0009 并启用外键。单行 `analytics_config` 存总开关（默认关）、按模块保存已批准事件列表的 `modules_json`、版本、更新时间和全站 `first_enabled_at`。
- `analytics_config_audit` 从版本 0 的关闭基线起保存每版完整快照、变更时间和操作者。用可空的 `actor_id TEXT REFERENCES users(id) ON DELETE SET NULL`，删号保留覆盖历史。操作者仅在审计表留存。保留期须覆盖报表窗口及此前最近基线。
- [后台路由](../worker/admin.ts)同时更新 `isAdminRoute` 和 `handleAdmin`，沿用鉴权、同源和 `X-Expected-User-Id`。`POST /api/admin/analytics/config` 仅合并提交项，错配或未知项整次拒绝。用 [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/) 原子保存快照和配置，先按旧版本条件追加快照，再按同一旧版本更新配置。零行命中不会自动回滚，冲突时两条都必须不写。
- **区分两种 409**　[apiRequest](../web/src/auth/api.ts) 当前把所有 409 当作账号变更。配置冲突单独返回并识别 `config_version_conflict`，重新取配置，不覆盖、不重试写入。账号变化仍走 `AccountChanged`。
- 保存成功直接返回新配置和版本，后台从 D1 主库读配置，忽略迟到的旧响应。仅访客采集路径可缓存配置最多 30 秒，保存后清本实例缓存，缺失或过期读失败停写。开关由 Worker 执行，传播期间其他实例和在途请求仍可能写入。二期不为通知开关新增访客请求。

<a id="click-guard"></a>
### 2.3 点击只走原业务请求

1. **只计真实结果。** [Gallery](../web/src/components/gallery.tsx) 的 `showIdea` 也供随机和个人页使用，计数挂在搜索结果 [IdeaCard.onOpen](../web/src/components/idea.tsx)。沿用组件内「已展示的搜索词 + 游戏 ID」去重。要求 `filters.q?.trim()` 且 `!catalog.isPlaceholderData`，不按防抖中的输入框值归因。排除随机、相关推荐、收藏、趋势、占位旧卡和直接试玩，不占去重键。沿用原交互范围，不推断新标签页打开。
2. **来源只是提示。** 主站偏好明确允许且 `!auth.loading && !auth.failed && auth.user !== undefined && auth.user?.role !== "admin"` 时，附 `text/plain` 的 `{"source":"search"}`。成功匿名为 `null`。[原 POST](../web/src/lib/game-link.ts) 保持一次，无新请求头或预检。服务端关闭时前端仍可能附来源。
3. **先完成 D1 排行。** [Worker](../worker/index.ts) 仅在 `meta.changes > 0`、目标和 Origin 都等于主站 `env.AUTH_ORIGIN`、偏好 Cookie 明确允许时处理白名单标志。空体、跨站、缺失或 `null` Origin 跳过统计，保持原业务响应。游戏 ID 取自路径。返回 204 前限时按流读取，实际请求体上限 256 B，超限或异常只放弃统计。
4. **排除管理员。** 开关和标志通过后，无会话 Cookie 按匿名处理。重复或格式异常直接跳过，[现有 token()](../worker/auth.ts) 会把这些情况和缺失都返回 `null`。有会话时复用本次角色或最多联查一次有效会话，沿用 [resolveUserRole](../worker/roles.ts) 排除配置及数据库管理员。过期、无匹配或查询失败均跳过。
5. **隔离故障。** 解析后的统计任务可交给 [waitUntil](https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil)，异常不改变业务结果，也不落入原始错误日志。测试传空 `ctx` 时直接等待，有 `waitUntil` 时收集并等待任务再断言。[catalog 测试](../tests/catalog.test.mjs)的 SQLite `changes` 需映射到 D1 的 `meta.changes`。

<a id="coverage"></a>
### 2.4 报表、用量与停用

- **搜索点击**　`report=clicks` 按北京时间查含今天的 7 天，按[数据约定](#data)分别聚合每日次数和全窗口前 20，一次批量补游戏名。不得从每日前 20 拼总榜，或用 D1 累计排行补历史。明确样本仅含已许可、通过去重的点击。
- **覆盖状态**　从窗口前的审计基线和窗口内版本还原目标事件实际获准时段，检查缺版与跨日传播。首次配置启用时间不能从首条 WAE 事件或其他模块的全站起点推断。[首次写入才创建数据集](https://developers.cloudflare.com/analytics/analytics-engine/get-started/)，生产首点前允许显示「未采集」或「等待首条数据」，不能据此判定绑定可用，也不能要求先有生产数据才能打开开关。
- **零和缺失**　全程关闭且无记录显示「未采集」，中途启停、传播或故障标「部分覆盖」并保留实收。只有覆盖、查询和数据完整性可确认时才显示 0。采样、延迟、缺基线或查询异常单独标明，不从空结果推断无人点击。
- **当日额度**　`report=quota` 按 UTC 日合并注册表、配置与[模块用量](#usage)，逐模块显示配置与生效状态、有效事件数、WAE 写入及新增调用，另列公共开销、全站合计、[四级预警](#alerts)和各项更新时间。二期只预警。聚合最多缓存 5 分钟，换日失效，保留一期账号额度刷新周期。
- **停用不能依赖报表成功。** [请求封装](../web/src/auth/api.ts) 10 秒超时，[查询默认重试一次](../web/src/main.tsx)。报表查询应在前端超时前独立降级并返回配置，限流时避免自动重试叠加轮询。配置写入不查统计源。保存超时先重读核实，禁止盲目重放。

### 二期验收单

按[通用验收](#release)执行。本地流程和远程绑定分别留存结果，均通过才算隔离验收完成。线上未批准时保持关闭。

| 验收 | 通过标准 |
| --- | --- |
| [ ] 自动扩展 | 只在测试注册表加含两个事件的模块，自动出现默认关闭的行。启用后同一模拟业务调用触发该模块 2+1 次和搜索点击 1 次。两条模块日志分别为 3、1，全站 4，新增调用 0，查询数不变。独立停用、总关再开和新增事件均符合授权范围 |
| [ ] 点击与入口 | 每轮新页面重复点同一结果只发一次，D1 +1。授权且开启时 WAE 1 点，否则 0。占位和随机不抢去重键。Render 无点击 POST，其他备用入口按 2.1 验证。主站实际信标另查 |
| [ ] 拒绝与故障 | 覆盖撤回、多标签、会话失败、两类管理员、伪造来源、30 位 ID、不存在的游戏、分块超限和旧客户端。统计失败不影响业务。首次写入抛错仍有一条模块日志，有效、尝试、异常各 1 |
| [ ] 管理与审计 | 验证 401、403、两种 409、并发保存、事务回滚、删号留审计及跨实例刷新不回退。让统计查询挂起仍可关闭。正常路径额度页加载一次、保存一次，首次刷新前共 2 次公共开销 |
| [ ] 取数和边界 | 隔离集写 A、A、B，未采样时趋势合计 3、排行 2 和 1。核对日志与 WAE 查询各自的延迟、权重和用量。回放北京时间午夜、UTC 换日、未启用、零事件、暂停、缺失和预警边界 |

---

<a id="phase-3"></a>
## 三期 · 搜索、详情与试玩

**依赖二期**。写入、权限、用量和停用均须通过。在[注册表](#registry)分别注册搜索、详情、试玩三个模块，各含下表一个 `batch` 事件。复用二期模块开关和用量明细，后台另增「搜索分析」和「游戏分析」。先完成预算保护，再启用客户端。暂不做卡片曝光、登录漏斗和跨访问追踪。

| 事件 | 触发一次的条件 | 要排除的情况 |
| --- | --- | --- |
| `search` | 非空搜索经 350 毫秒防抖或提交后，首批真实结果展示。记录随机 `search_id` 和是否有结果 | 输入中、旧占位数据、相同提交、翻页、重试、焦点刷新。查询失败不算无结果 |
| `game_detail_view` | 详情实际显示，记录游戏、入口、可试玩状态及本次 `detail_id` | 预取、骨架屏、失败和重渲染。切换游戏或关闭后重新打开算新展示 |
| `game_play_click` | 点击「立即试玩」，区分列表直达和详情内点击，携带对应列表或详情标识 | 不推断外站加载成功、游玩次数或时长 |

### 3.1 先保护预算

- [ ] 新增 `worker/analytics-budget.ts`、`tests/analytics-budget.test.mjs` 和 `migrations/0010_analytics_budget.sql`。先按[预算算法](#budget)写边界测试，再实现分摊、预测、降频、过期停发。扩展二期配置，新增按 UTC 日与 5 分钟窗口覆盖写入的 `analytics_budget`，仅存用量、覆盖、模式、版本、有效期和预测。
- [ ] 在 [cloudflare.config.ts](../cloudflare.config.ts) 增加 `*/5 * * * *`，在 [worker/index.ts](../worker/index.ts) 按 cron 分派。保留原 `23 3 * * *` 清理，任务失败互不影响。旧任务不能覆盖新配置。额度页的埋点预算区域读取预算快照，账号用量继续实时查询。增加按模块分摊、项目分布、预测、实际模式、原因和可调参数。
- [ ] 执行 `npm run db:local` 和 `node --experimental-strip-types --test tests/analytics-budget.test.mjs tests/auth.test.mjs tests/admin.test.mjs`。管理员不开页面也能保护。模拟 288 次调度、一次重复调度，公共开销 289 次，重算同一窗口不重复累计历史事件，认证清理仍按原时刻执行。

### 3.2 再接入批量发送

- [ ] 在 `worker/index.ts` 的通用 `/api/*` 认证分支前精确匹配 `POST /api/analytics/events`。新增 `worker/analytics-events.ts` 校验来源、许可、限流、策略和大小。只允许注册表中已启用的 `batch` 事件，逐条走二期统一采集方法。策略和服务端校验共用注册表，不开放整个认证路由跨域。
- [ ] 在 `web/src/lib/analytics.ts` 和 [catalog.ts](../web/src/platform/catalog.ts) 实现[策略与队列](#batch)。使用 `/ideas` 首屏及分页、`/stats`、详情、趋势和批次已有响应续期。先验证无策略、乱序、失效、撤回、页面隐藏与恢复，再接组件。
- [ ] 在 [gallery.tsx](../web/src/components/gallery.tsx) 和 [idea.tsx](../web/src/components/idea.tsx) 接入表中事件。`search_no_result` 从首批 `ideas` 为空派生，`total` 为全库数量。原 `search_result_click` 只在已有 POST 附加有效 `search_id` 和排名，不进队列，不绕过原去重。
- [ ] 扩展 `worker/analytics-reports.ts` 和 `web/src/admin/analytics.tsx` 的 `report=search`、`report=games`。展示搜索次数、有结果次数、无结果率、结果点击次数、详情和两种试玩点击次数及游戏排行。无结果率 = 成功展示且为空的搜索次数 ÷ 成功展示的搜索次数。
- [ ] 新增 `tests/analytics-batch.test.mjs`，执行 `node --experimental-strip-types --test tests/analytics-batch.test.mjs tests/gallery.test.mjs tests/catalog.test.mjs tests/admin.test.mjs`。覆盖 `204`、`400`、`403`、`413`、`429`，伪造登录成功和搜索点击均不得写入。

### 三期验收单

- [ ] 固定脚本在 30 秒内先搜到游戏，点开一款、在详情试玩一次并返回，再从列表直接试玩一次，最后搜一次无结果的内容。模拟外链点击时保持页面可见，到最后才连续触发隐藏和离页。正常模式下应有 **5 条客户端事件、1 个批次、1 次复用点击**。后台搜索 2、有结果 1、无结果率 50%、结果点击 1、详情 1、两类试玩各 1。
- [ ] 回车与防抖重合、分页、刷新、返回同一列表不重复计数。额外模拟一次请求失败，搜索分母仍为 2。直达、搜索、筛选、随机、相关推荐、收藏、普通列表及未知入口能区分。
- [ ] 空闲 5 分钟无统计请求。分别只分页、只看详情、只看趋势和只收批次响应均可续期。关闭、过期或预算不足后无新批次，恢复不补发。若二期复用事件仍开启，按其独立开关运行。
- [ ] 完成[预算算例](#budget)和[分摊算例](#usage)，在本地用隔离样本回放一个完整 UTC 日。首次小范围启用后再核对一个完整 UTC 日，新增调用合计 ≤ 5,000 次且业务预留未被挤占。超标先关闭批量上报，排查后再扩大范围。

---

<a id="phase-4"></a>
## 四期 · 账号、收藏与功能

**交付边界**　按需选择 4.1 或 4.2，各自独立验收。只展示发生次数与趋势，不推断个人轨迹、登录成功率或回访。未选模块不开启。

### 4.1 账号和收藏变更

**依赖二期**，全部复用业务请求，无需先做三期。在[注册表](#registry)登记账号和收藏两个 `business` 模块。前三个事件归账号，最后两个归收藏。两个模块自动获得各自的开关和用量统计，默认关闭。

- [ ] 在 `migrations/0011_analytics_auth.sql` 给 `auth_flows` 新增默认拒绝的布尔字段 `analytics_allowed`。更新 [worker/auth.ts](../worker/auth.ts) 与 [worker/favorites.ts](../worker/favorites.ts)，复用发起写入、回调 `DELETE … RETURNING`、账号识别和收藏的实际变更结果。同步更新测试内显式加载的迁移清单。
- [ ] 只在发起和回调时均许可、开关有效且角色允许时写入回调事件。复用已有账号查询返回实际角色与是否新建，竞争失败后找到已有账号按老用户处理。统计失败不能转入登录失败分支。
- [ ] 在 `worker/analytics-reports.ts` 和 `web/src/admin/analytics.tsx` 增加 `report=users` 的登录、注册和收藏变更趋势。D1 保留当前账号与收藏存量，取消收藏不抹掉过去的新增事件。

| 事件 | 唯一可信触发点 |
| --- | --- |
| `login_start` | 主站成功创建登录流程，区分账号入口和未登录收藏，跨入口无法判断时标未知 |
| `register_success` | 确认实际创建新账号，重复或并发命中已有账号不计 |
| `login_success` | 会话写入成功 |
| `game_favorite` / `game_unfavorite` | 普通收藏、回调自动收藏或删除的对应 D1 语句 `meta.changes > 0` |

**验收与停用**

- [ ] 在 `tests/auth.test.mjs` 和 `tests/analytics.test.mjs` 先覆盖新旧账号、并发、取消、失败、旧流程和中途撤回。运行 `npm run db:local` 与 `node --experimental-strip-types --test tests/auth.test.mjs tests/auth-worker.test.mjs tests/analytics.test.mjs`。
- [ ] 新用户从未登录收藏进入，授权成功。发起 1 次，回调内注册、登录、收藏各 1 次，共 4 点，其中账号模块 3 点、收藏模块 1 点，新增 Worker 请求 0。重复收藏再删除两次，只新增取消收藏 1 点。旧流程或中途撤回时回调写入 0 点，登录照常完成。
- [ ] 单独关闭账号与收藏事件，验证登录、自动收藏、取消、退出和原后台数据不受影响。

### 4.2 功能使用

**依赖三期**。按本轮优化的问题选一行，在[注册表](#registry)中将该行事件登记为一个 `batch` 模块，沿用现有队列。

| 模块与文件 | 事件 | 固定操作与预期 |
| --- | --- | --- |
| [筛选](../web/src/components/filters.tsx)和[目录](../web/src/components/gallery.tsx) | `filter_change`、`filter_clear`、`sort_change` | 加两个筛选、清空、切换一次排序，依次为 2、1、1。只传受控维度、选中状态、清空前数量或新排序 |
| [趋势](../web/src/components/trends.tsx) | `trends_view`、`trends_period_change`、`trends_tag_click` | 进入 7 天榜、切到 30 天、点一个榜单标签，各 1 次。窗口限 7、30、90 天，刷新数据不重记进入 |
| [游戏互动](../web/src/components/idea.tsx) | `game_video_play`、`game_share`、`game_source_click`、`game_post_click`、`related_game_click` | 主动播放真正开始、复制成功、打开源码、原帖和相关游戏各 1 次。失败不计，相关游戏区分当前和目标 ID |
| [目录](../web/src/components/gallery.tsx)与[个人中心](../web/src/auth/my-page.tsx) | `random_game_click`、`submit_open`、`my_page_view`、`page_error` | 选中随机游戏、打开收录弹窗、进入个人中心、一次请求最终失败各 1 次。不收表单，错误只传模块和受控分类 |

- [ ] 在对应组件接入触发逻辑，在 `worker/analytics-reports.ts` 和 `web/src/admin/analytics.tsx` 增加 `report=features`，搜索与游戏页同步展示相关次数，禁止重复写入。
- [ ] 扩充 `tests/analytics-batch.test.mjs`，运行 `node --experimental-strip-types --test tests/analytics-batch.test.mjs tests/gallery.test.mjs tests/trends.test.mjs`。逐行核对上表，再关闭该行事件并重放，新增点数为 0，三期统计保持正常。

---

<a id="phase-5"></a>
## 五期 · 曝光与转化

**依赖三期**。先验证搜索和详情能否配对。仅在需要列表指标时，才在[注册表](#registry)登记曝光模块及其 `batch` 事件 `game_impression`。可以只交付一项有可靠分母的转化率。无需访客 ID。

| 指标 | 同一批展示如何计算 | 何时隐藏 |
| --- | --- | --- |
| 搜索点击率 | 至少有一次结果点击的有结果 `search_id` 数 ÷ 有结果的 `search_id` 数，按搜索展示日归属 | 同词重搜仍被旧去重键拦截、跨日无法关联或点击与展示覆盖不同。保留原排行规则 |
| 详情试玩转化率 | 至少试玩一次的可试玩 `detail_id` 数 ÷ 可试玩详情展示数 | 缺少详情标识、展示丢失或无法判断是否可试玩 |
| 列表试玩点击率 | 同一样本中直接试玩过的可试玩卡片展示数 ÷ 可试玩卡片展示数。按 `list_id + postid` 配对，分子分母用相同权重 | 无法配对、采样策略跨版本不可还原，或曝光覆盖不足 |

- [ ] 在 `web/src/lib/analytics.ts`、`web/src/components/gallery.tsx` 和 `web/src/components/idea.tsx` 中复用三期标识。搜索、筛选、排序结果真正变化才换列表 ID，追加分页、焦点刷新、关闭详情返回沿用。单次展示内多次点击只转化一次，点击次数仍照实记录。
- [ ] 如需列表指标，卡片在前台可见面积 ≥ 50% 且连续满 1 秒才判定曝光，每轮列表同款只判一次。按列表和游戏稳定抽样，记录位置、是否可试玩、概率及版本。快速点击、未抽中或曝光丢失仍计试玩次数，不计入配对分子。
- [ ] 扩展 `worker/analytics-budget.ts`、`worker/analytics-events.ts`、`worker/analytics-reports.ts` 和 `web/src/admin/analytics.tsx`。曝光默认关，批准后建议 10%。预计当日 WAE 写入点数低于 30,000、达到 30,000／50,000／70,000／85,000 时，比例上限依次为 100%／50%／20%／10%／0%。取管理员设置、写入上限与请求限制的最小值。未知则关，不为曝光另发一批。

**验收与停用**

- [ ] 新增 `tests/analytics-conversion.test.mjs`，执行 `node --experimental-strip-types --test tests/analytics-conversion.test.mjs tests/analytics-budget.test.mjs`。49%、未满 1 秒、切入后台均不算。50% 满 1 秒算一次，回到原视口不重复。测试 0%、100% 和各写入阈值前后，配置 10% 时不得自动升至 100%。
- [ ] 固定样本中 4 次可试玩详情只有 1 次展示被点了 3 次，计算结果为 3 次点击、1 次转化、25%。平台权重 2、客户端曝光率 10% 时，一条曝光折算 20 次，实际写入 1 点。模拟缺失和跨日错配，隐藏对应比率。
- [ ] 页面同时展示原始样本量和覆盖情况。建议每项有效分母少于 30 个原始样本时仅显示次数和「样本不足」，阈值可调整。小样本算例只测算法。将曝光设为 0 后，列表转化隐藏，普通试玩仍计数。

---

<a id="phase-6"></a>
## 六期 · 回访与留存

**依赖三期**。拆成两项选择。先做会话即可看活跃时长。只有明确需要跨日回访、已确认保存期限和退出机制时才启用持久标识。未批准则隐藏相关指标。

- [ ] **会话**　在[注册表](#registry)登记会话模块及其两个 `batch` 事件 `session_start` 和 `session_summary`，在 `web/src/lib/analytics.ts` 接入。首次活动或连续 30 分钟无有效活动后建立新会话。刷新和多标签页复用有效会话。只在页面可见且最近 30 秒内有操作时累计活跃秒数（建议初值）。浏览深度取已浏览的最深列表位置，随现有批次或离页提交未报增量，无变化不发，不为启动单发请求。
- [ ] **回访**　各端本地随机生成 `visitor_id`，建议自生成起固定 90 天，不续期、不绑定账号。允许后在相关批次附带北京时间首访日期，过期、撤回或清除存储时重置，存储不可用则仅保留临时会话。同步更新 [隐私政策](../web/public/privacy.html) 及服务端白名单。
- [ ] 在 `worker/analytics-reports.ts`、`worker/analytics-events.ts` 与 `web/src/admin/analytics.tsx` 增加 `report=overview` 和 `report=users` 的已启用指标，未实施 4.1 时只建回访部分。降频、缺失、标识被关闭或轮换时注明影响，无法同口径计算则隐藏。

| 指标 | 口径 |
| --- | --- |
| 会话与平均活跃时长 | 会话 ID 去重。活跃秒数之和 ÷ 有时长样本的去重会话数。后台停留和重复区间不计 |
| 估算 UV、近期活跃 | 区间有效客户端事件的非空访客 ID 去重。近期建议用最近 5 分钟收到的前台活动，不用心跳，只有汇总时隐藏 |
| 新访客与留存 | 按首访日分组，第 1、7 个自然日回访的去重人数分别除以首访人数。只展示观察日已结束且覆盖完整的组。区间 UV 不累加每日 UV |

**验收与停用**

- [ ] 新增 `tests/analytics-retention.test.mjs`，运行 `node --experimental-strip-types --test tests/analytics-retention.test.mjs tests/analytics-batch.test.mjs`。覆盖 29 分钟复用、30 分钟重建、跨标签退出、90 天到期、跨日及重复汇总。两次有效会话分别活跃 60 和 120 秒，平均 90 秒。
- [ ] 固定 100 个首访 ID，次日 20 个、第 7 日 8 个回访，重复事件不改变 20% 和 8%。第 7 日未结束时显示「观察中」。访客去重不乘抽样倍数。
- [ ] 关闭持久标识后不再发送访客 ID 或首访日，隐藏 UV、近期活跃、回访和留存。拒绝全部统计后清除会话、队列和计时器，搜索、登录与收藏仍可用。

---

<a id="extensions"></a>
## 独立扩展

各项单独评估、启用和回退。需要调整现有自动注入时，网页统计切换可提前到二期处理。

| 项目与前提 | 实施范围 | 验收和退回方式 |
| --- | --- | --- |
| 网页统计切换 · 需要按许可加载、排除后台或固定 PV 口径 | 清点 `gameidea.net` 其他子域依赖。在 [main.tsx](../web/src/main.tsx) 先部署默认关闭的手动逻辑，确认自动脚本已消失后才启用。主站复用公开站点标识，配置 `spa: false`。二期提前切换时在已有 `/api/auth/me` 响应下发网页开关和到期时间，三期起复用统一策略。只在已启用、许可有效且排除管理员后加载，跳过隐私页、条款页和移动构建 | 实际加载一次只注入一次。筛选、翻页、弹窗不增 PV，直达刷新计一次。会话失败不加载。已加载脚本退出后提示重新加载，紧急情况在 Cloudflare 停用对应站点并查实际信标 |
| Worker 默认域名 · 确有独立流量需要分析 | 仅允许 `https://ke-wan-ji.yiche.workers.dev`，标记 `web_worker`，独立偏好与站点标识。行为批次依赖三期，只走同源。认证与管理仍在主站 | 分开核对两个网页入口，关闭一个不影响另一个。Render 接收相同构建和策略仍为 0。测试 `node --experimental-strip-types --test tests/auth-web.test.mjs tests/gallery.test.mjs` |
| Android、iOS · 有真机验证条件且三期已通过 | 分别启用 `app_android`、`app_ios`。在 [原生传输](../web/src/platform/catalog.ts) 显式转交策略响应头，另走原生 HTTP 向主站匿名合批，不改变目录只读通道，不打包密钥或网页脚本 | `node --experimental-strip-types --test tests/mobile.test.mjs tests/analytics-batch.test.mjs` 和 `npm run build:mobile` 通过。两端各测允许、拒绝、前后台、断网、策略过期与远程关闭。未通过的平台独立保持关闭 |
| 长期归档 · 已确认需要超出 WAE 保留期的趋势及保存期限 | 新增 `migrations/0012_analytics_daily.sql` 与 `worker/analytics-daily.ts`，按北京时间日期和渠道唯一，保存固定汇总、分子分母、覆盖及更新时间。复用现有每日调度，不存个人事件或标识 | 新增并执行 `node --experimental-strip-types --test tests/analytics-daily.test.mjs tests/auth.test.mjs`。重复执行无重复行，失败保留旧值。停归档后认证清理不变，旧汇总可读 |

归档每次重算昨日及前一日。若已启用留存，对两个观察日 `D` 分别回写首访日 `D−1`、`D−7` 的对应字段。例如 12 月 29 日的回访分别更新 12 月 28 日的次日留存和 12 月 22 日的第 7 日留存。覆盖不完整保留待定。历史不足只显示实际覆盖区间。


---

## 实施时查阅

以下细节随对应功能启用。**一期只需执行[只读 API 集成](#phase-1)和[通用验收](#release)**。以下 WAE 字段、用量摘要和预警仅用于二期及以后。

<a id="data"></a>
### 数据与查询约定 · 二期起

- 生产与隔离集分别显式指定名称。二期仅写 `search_result_click`、`web_main`、`search`、字符串游戏 ID 和必要版本，按下表固定位置，空位不前移。后续按[注册表](#registry)扩展。按 [WAE 自动时间戳](https://developers.cloudflare.com/analytics/analytics-engine/get-started/)划日，跨午夜的异步写入可能与 D1 业务日期不同。
- [通用 SQL 自动加权](https://developers.cloudflare.com/analytics/sql-api/datasets/)，次数用 `COUNT(*)`。仅 [WAE 专用 SQL](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/) 用 `SUM(_sample_interval)`，不得混用语法或重复加权。
- 后台沿用 `GET /api/admin/analytics`，服务端按 `report`、日期和渠道白名单构造固定查询。三期起业务页支持今天、昨天、近 7／30／90 天及已启用渠道。按当前页取数，自定义行为报表的内部缓存按报表、渠道与日期隔离，最多 5 分钟，近期活跃最多 1 分钟。查询失败标明最后成功时间，不下发个人明细。
- 五期曝光只额外校正客户端抽样。专用 API 用 `SUM(_sample_interval / double1)`，仅用于概率大于 0 且未额外抽取会话的样本。去重和转化先在同一数据集验证，不依赖跨表关联。
- 游戏排行先取前 20 个 ID 再一次补名，已删除的游戏显示 ID。趋势保留完整日期刻度，依[配置审计和覆盖规则](#coverage)区分暂停、无事件与缺失。

| WAE 位置 | 按顺序保留的含义 |
| --- | --- |
| `index1` | 二期用独立随机分桶，避免单个热门索引触发[写入采样](https://developers.cloudflare.com/analytics/analytics-engine/sampling/)，六期可按会话或访客稳定分桶 |
| `blob1…5` | 事件名、渠道、来源、游戏 ID、目标游戏 ID |
| `blob6…10` | 访客 ID、会话 ID、首访日期、搜索 ID、详情展示 ID |
| `blob11…14` | 维度名、受控维度值、保留空位、错误类别 |
| `blob15…19` | 策略版本、模式、应用版本、批次 ID、列表 ID |
| `double1…4` | 曝光入选概率、排名、活跃秒数、浏览深度 |
| `double5…10` | 有结果、可试玩、首次转化、满足曝光条件、曝光计数增量、筛选条件数 |
| `double11…12` | 会话入选概率、卡片是否入选 |

<a id="usage"></a>
### 用量摘要与核对 · 二期按模块计量，三期增加逐批分摊

**只记实际开销。** 在原调用中按模块汇总，结算一次。[现有配置](../cloudflare.config.ts)已关闭自动调用日志并隐藏查询串，需另验自定义日志及附带元数据。统计日志只用[顶层标量](https://developers.cloudflare.com/analytics/sql-api/sql-reference/data-types/)，固定 `event=analytics_usage`，计数填数字，缺项填 0。不为监控写 D1、增加 WAE 点或发送请求。

| 类型 | 每次请求如何记 |
| --- | --- |
| 复用业务请求 | 各模块一行 `kind=module`，新增调用 0。校验通过计 `valid_count`，尝试写入计 `wae_writes`，同步抛错再计 `wae_errors`。三项均为 0 才省略。四期回调内注册、登录和收藏分两行，账号 2、收藏 1 |
| 公共开销 | 报表、配置、预检、新调度、拒绝或无有效事件的独立批次，每次一行 `kind=overhead`，保留 `module_id=__overhead__`，新增 1。在 [Worker 入口](../worker/index.ts) 识别统计路由，鉴权失败、提前返回和异常也计一次。重试另计 |
| 三期有效批次 | 每模块分摊「模块有效条数 ÷ 本批有效条数」，汇总后再舍入。部分写入失败仍只分摊 1 次，不再记公共开销 |

**固定用量查询**　脚本名与 UTC 起止由服务端绑定。模块 ID 作为分组值，新增模块无需修改 SQL。查询次数独立于模块数量。

```sql
SELECT attributes['kind'] AS usage_kind,
       attributes['module_id'] AS module_id,
       SUM(attributes['valid_count']) AS valid_count,
       SUM(attributes['wae_writes']) AS wae_writes,
       SUM(attributes['wae_errors']) AS wae_errors,
       SUM(attributes['wae_queries']) AS wae_queries,
       SUM(attributes['added_invocations']) AS added_invocations
FROM logs.workersLogs
WHERE timestamp >= $start AND timestamp < $end
  AND scriptName = $script
  AND attributes['event'] = 'analytics_usage'
GROUP BY attributes['kind'], attributes['module_id']
```

- **模块新增调用之和 + 公共开销 = 本站埋点新增调用**。不数日志行，不把当前取数请求算入自己的响应。已停用和移除的模块仍按原 ID 计入当日合计。`wae_queries` 只计实际 WAE 查询，跨模块不重复，日志查询另计。调用数不能证明成功收录。
- 账号 HTTP 总量另查一期调用数据，调度只计项目预算。验证[日志留存和采样](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)、截断和跨日延迟。缺失或无法核对时标「未核实」，不能显示零消耗或正常预警，三期按[用量失效](#budget)处理。

**三期分摊测试**　同批 3 次搜索、5 次详情、2 次试玩，另有一次复用搜索点击及一次管理请求。未抽样且全部写入成功时，批次分别分摊 0.30、0.50、0.20 次，复用点击 0 次，管理请求 1 次，合计 **2 次新增、11 个写入点**。再发一批只有 1 条试玩，试玩累计分摊 1.20 次，总计 3 次新增。五期亦可将 5 次详情换成 10% 抽样的 5 条曝光，估算 50 次曝光仍只写 5 点。

<a id="alerts"></a>
### 四级预警 · 二期显示，三期联动

按当日已新增调用 ÷ 当日项目预算的未舍入值判断。预算为 0 时暂停独立上报。5,000 次为内部目标，异常调用、在途请求和数据延迟都可能造成超额。

| 使用率 | 预算为 5,000 次时 | 二期显示 | 三期自动动作 |
| --- | ---: | --- | --- |
| < 60% | 0–2,999 | 正常 | 正常合批 |
| 60% 至不足 80% | 3,000–3,999 | 注意 | 延长合批等待，降低已启用的曝光比例 |
| 80% 至不足 95% | 4,000–4,749 | 警告 | 关闭曝光，减少低优先级事件 |
| ≥ 95% | ≥ 4,750 | 保护 | 停发独立批次，给在途请求和控制操作留余量 |

测试 2,999、3,000、3,999、4,000、4,749、4,750 六个边界。调低预算立即重算。账号余量不足、手动关闭、用量失效可以更早停发，页面分别显示预警与实际模式。

<a id="batch"></a>
### 策略与队列 · 三期起

**请求样例**　批次 ID 每批随机生成。三期不发送会话、访客标识或首访日。

```json
{
  "version": 1,
  "channel": "web_main",
  "policy_version": 12,
  "collection_mode": "normal",
  "app_version": "c03fe74",
  "batch_id": "fb1b2591-ea8b-43ea-90a3-4afe4476ec0d",
  "events": [
    {
      "name": "game_play_click",
      "postid": "12345678901234567890",
      "source": "detail",
      "detail_id": "ccbd86c7-7333-42e4-a6cb-cfe339d68daa"
    }
  ]
}
```

- **签发**　使用 `X-Analytics-Policy` 响应头，仅含公开开关、采集参数、版本、签发和过期时间。命中业务缓存后再附加，不改业务 JSON，不把策略写入长期缓存。预算快照每 5 分钟刷新，有效期最多 10 分钟。策略最长 5 分钟，且不超过快照到期和 UTC 日末。
- **续期**　只接受更高版本或同版本更新的签发时间。入队、发出、页面恢复时重查。仅续期时保留队列，收紧时丢弃已禁事件，关闭或过期时清理队列、监听和定时器。长时间没有业务响应可能漏报，禁止主动刷新目录或补发。
- **合批**　默认 10 条或首条等 30 秒，非空才开一次性定时器。每批上限 10 条、16 KiB。页面隐藏与 `pagehide` 连续触发最多发一批，曝光优先丢弃。失败只记脱敏计数，丢弃该批。
- **校验**　网页只走同源，拒绝 Render 来源及 `web_render`。客户端不能指定 SQL、WAE 索引、任意权重或代报服务端事件。按已发布策略核对版本、模式和概率。成功 `204` 携带策略响应头，格式错误 `400`、来源拒绝 `403`、超大 `413`、超频 `429`。不记录请求体。


<a id="budget"></a>
### 预算算法 · 三期启用独立批次前完成

**配置**　沿用二期总开关、模块开关和版本校验，增加独立批次开关、渠道开关、模块内事件开关、日预算（0 至 5,000）、账号安全预留（建议 20,000）、合批等待（默认 30 秒）、每批条数（1 至 10）和自动降频（默认开）。事件选项由注册表生成，复用二期模块配置。五期才增加曝光率。关闭自动降频仍保留 95% 停发、账号不足、用量过期和写入保护。保存失败保留旧值，手动关闭优先于所有自动调整。

**计算**　每个窗口重算近期数据，接纳迟到日志。按账号和项目用量、近期同时段峰值预估剩余业务需求，区分 HTTP 与调度。账号剩余量已经扣除已发生的埋点，不再重复扣除。按剩余时段估算尚未发生的公共开销。

```text
账号可分配量 = 账号剩余请求 − 网站及其他项目预计剩余需求 − 安全预留
埋点剩余量   = max(0, min(日预算 − 当日已新增调用, 账号可分配量))
保护线余量   = max(0, ceil(日预算 × 95%) − 当日已新增调用)
可发批次数   = max(0, floor(min(埋点剩余量, 保护线余量) − 预计剩余公共开销))
```

- [ ] **日初**　账号余量充足，日预算 5,000，预留公共开销 500（含 288 次调度），初始最多 4,250 批。按每访客 3 批，1,000 名访客预计 3,000 批，3,000 名访客预计 9,000 批，后者必须降频。
- [ ] **业务优先**　日预算 5,000，已新增 2,000，账号剩余 8,000，其他业务预计还需 6,000，测试安全预留 1,000，预计剩余公共开销 200。可发批次数为 **800**。
- [ ] **失效保护**　模拟预算归零、缺失窗口、调度漏跑导致快照过期、其他项目突增、旧版本覆盖以及 UTC 换日。可发批次为 0 或无法可靠取数时停发，清待发数据。全局关闭同时停止复用接口的 WAE 写入。

按正常、节流、暂停逐级控制。先合批，再减低优先级事件。六期有会话汇总后才增加「仅汇总」模式，每个入选会话最多 1 批，稳定抽样比例不高于可发批次数 ÷ 预计剩余会话数，记录模式、版本及概率，隐藏覆盖不一致的指标。WAE 写入和读取另设保护，接近预算时同时缩减相应写入或查询。

### 容量基线与参考

Free 套餐规划基线为 [Workers](https://developers.cloudflare.com/workers/platform/pricing/) 每日 10 万次动态请求、[WAE](https://developers.cloudflare.com/analytics/analytics-engine/pricing/) 每日 10 万写入点与 1 万次读取、[D1](https://developers.cloudflare.com/d1/platform/pricing/) 每日读取 500 万行与写入 10 万行。[WAE 限制](https://developers.cloudflare.com/analytics/analytics-engine/limits/)为保留 3 个月、单次 Worker 调用最多 250 点。上线前复核账号套餐、[额度日](https://developers.cloudflare.com/workers/platform/limits/)、保留期及实际用量。

原方案记录 2026-12-23 至 12-29 七个完整 UTC 日，账号 Workers 的 `fetch` 估算日均 2,111 次、峰值 6,442 次。该数包含其他项目，不能推算本站访客数或当前余量。

- 网页统计参阅 [PV 与 Visits](https://developers.cloudflare.com/web-analytics/data-metrics/high-level-metrics/)、[可用维度](https://developers.cloudflare.com/web-analytics/data-metrics/dimensions/)、[手动安装](https://developers.cloudflare.com/web-analytics/get-started/)及 [SPA 配置](https://developers.cloudflare.com/web-analytics/get-started/web-analytics-spa/)。
- 采集与查询参阅 [WAE 绑定](https://developers.cloudflare.com/analytics/analytics-engine/get-started/)、[采样](https://developers.cloudflare.com/analytics/analytics-engine/sampling/)、[Analytics SQL 绑定](https://developers.cloudflare.com/workers/runtime-apis/bindings/analytics-sql/)、[通用查询函数](https://developers.cloudflare.com/analytics/sql-api/sql-reference/functions/)、[WAE 专用 SQL API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/) 和 [Workers 用量查询备选方案](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/)。

---

<a id="release"></a>
## 每期通用验收、发布与回退

以下命令供对应功能实施后使用。纯 Markdown 变更按 [CI 规则](../.github/workflows/ci.yml) 跳过构建与部署。

- [ ] **本地**　按本期任务先跑定向测试，再在仓库根目录用 Node.js 24 运行下列检查。新增迁移先执行 `npm run db:local`，验证已存在数据和旧代码兼容。修改共享前端或移动端时再执行 `npm run build:mobile`。按[构建范围](../scripts/build-scope.mjs)核对共享前端变更触发的 App 热更新，验证原生入口不会因双站发布而出现主站偏好控件。

```sh
npm test
npm run build:cloudflare
npm run build:render
diff -qr dist .cloudflare/output/v1/workers/default/assets
```

- [ ] **隔离环境**　按[验收环境分工](#verification)分别留存结果。远程验证一期只读数据源，二期追加[日志和 WAE 实测](#binding-check)。本地验证会话、权限、页面、时间窗口、刷新、错误和回退，一期检查原有业务行为，二期起核对数据清理、开关前后的 D1 变更与模拟写入数，并复跑 Render 零埋点检查。每期检查日志、构建产物脱敏和已交付功能。
- [ ] **发布时**　按 [DEPLOY.md](../DEPLOY.md) 和 [CLOUDFLARE.md](../CLOUDFLARE.md) 确认备份与迁移顺序，CI 不代为迁移。核对目标提交、双平台运行结果、主站、Worker 默认域名和 Render 首页版本及读取接口。移动端按 [MOBILE.md](../MOBILE.md) 验证。
- [ ] **启用时**　一期核对两个只读页签及原有后台。二期起每次只开已确认的渠道与事件，记录目标版本、环境、时间及时区、开关状态、操作样本、预期与实收、用量差异和结论。区分「隔离验收通过」「已发布未启用」「线上验证通过」。没有真实访问时保留待观察状态。
- [ ] **退回演练**　一期按第 1 节停用查询入口。二期起出现重复或超额先停受影响的事件或批次。隐私异常立即关闭自定义采集、相关网页脚本和归档。必要时回退版本，保留业务数据。确认搜索、详情、登录、收藏、排行和管理后台正常，恢复后不补发。
