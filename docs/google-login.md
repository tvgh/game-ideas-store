# Google 账号登录方案

> **状态**　一期和第 2.6 节的 Web 收藏、昵称设置和 Google 头像已在本地实现，未发布。已在 Chrome 使用开发项目的 Google 测试账号完成真实登录、刷新和退出，确认本地 D1 撤销了测试会话。另已验证取消授权和 Cookie 回传。旧版 App 真机尚待验收。生产迁移、密钥配置、品牌审核与三站验收仍待发布时处理。

| 阶段 | 用户能做什么 | 发布范围 |
|---|---|---|
| 一期 · Web 登录 | 在主站使用 Google 登录，回到原浏览位置，刷新后保持登录，查看当前账号并退出 | Worker、D1 和共享 Web 前端。备用站引导到主站，App 保持匿名 |
| 二期 · 账号管理与跨端使用 | 重新认证、删除账号、提交人工申请、同步收藏，在 Android 和 iOS 登录 | 按功能追加迁移与路由，涉及原生能力时发布新安装包 |

浏览、搜索、筛选、查看详情和试玩始终允许匿名访问。登录服务故障、用户取消授权或会话到期时，公开目录继续可用。用户会话没有 `/save` 写入权限。

## 1. 一期 · Web 登录

浏览器通过 OpenID Connect 授权码流程和 PKCE（S256）登录。Worker `ke-wan-ji` 负责向 Google 换码、验签、关联用户并签发本站 Cookie。D1 保存可撤销的会话，Google 客户端密钥只在服务端使用。

**交付边界**　上线准备与登录一起完成。一期新增四个认证接口，沿用目录根路由和现有双站构建。无需改动 `render.yaml`、同步 Blueprint、增加原生插件或打包 App。删除账号、重新认证、滑动续期、Google 资料扩展和原生登录留到后续批次。Web 收藏和昵称已按第 2.6 节提前接入。

### 1.1 入口与 Google 配置

| 访问入口 | 点击登录后的行为 | 本地会话 |
|---|---|---|
| `https://www.gameidea.net` | 访问同源 Google 登录入口 | 主站 Cookie |
| `https://ke-wan-ji.yiche.workers.dev` | 整页跳转到主站登录入口 | 无 |
| `https://ke-wan-ji.onrender.com` | 整页跳转到主站登录入口 | 无 |
| `http://localhost:8788` | 开发环境同源登录 | 本地 Cookie |
| Capacitor App、未知来源 | 隐藏登录入口，不请求认证接口 | 无 |

先判断原生平台，再按 `location.origin` 精确匹配 Web 入口。两个备用站不请求 `/api/auth/me`，不保存或代理会话。用户登录后停留在主站。

[CI](../.github/workflows/ci.yml) 使用 `diff -qr` 比较 Cloudflare 和 Render 的静态资源。保持两套 Web 产物一致，不用 `import.meta.env.MODE === "render"` 生成不同的登录代码。[Render 路由](../render.yaml) 继续只代理公开读取接口。现有 mobile 构建可独立处理原生逻辑。

Worker 从受信任的部署配置读取当前环境唯一的认证 Origin，校验请求 URL 的协议、主机和端口。生产环境只处理发往主站的认证请求，本地地址仅在开发环境启用。Google 的 `redirect_uri` 由服务端固定，不接受前端传入的回调地址、转发头或任意 Host 拼接结果。整页导航和 Google 回调校验的是请求的目标地址，不要求浏览器发送 `Origin` 头。Cookie 写操作的来源检查另见第 1.5 节。

#### 已配置的 Google Cloud 项目

按 [Google OAuth 政策](https://developers.google.com/identity/protocols/oauth2/policies) 隔离开发和生产。以下为实际项目。打开控制台时选择 `tianken12345@gmail.com`，Chrome 中的账号序号可能随登录顺序变化。

| 配置 | 开发 | 生产 |
|---|---|---|
| 项目 ID 与客户端管理 | [gameidea-dev](https://console.cloud.google.com/auth/clients?project=gameidea-dev) | [gameidea-prod](https://console.cloud.google.com/auth/clients?project=gameidea-prod) |
| 项目编号 | `958225302161` | `131644205769` |
| 同意屏幕名称 | [游戏点子（开发）](https://console.cloud.google.com/auth/branding?project=gameidea-dev) | [游戏点子](https://console.cloud.google.com/auth/branding?project=gameidea-prod) |
| Web 应用客户端名称 | `gameidea-dev-web` | `gameidea-prod-web` |
| 受众与发布状态 | [External · Testing](https://console.cloud.google.com/auth/audience?project=gameidea-dev) | [External · Testing](https://console.cloud.google.com/auth/audience?project=gameidea-prod) |
| `AUTH_ORIGIN` | `http://localhost:8788` | `https://www.gameidea.net` |
| 唯一授权重定向 URI | `http://localhost:8788/api/auth/google/callback` | `https://www.gameidea.net/api/auth/google/callback` |

- 两个项目均已接受 [Google API 服务用户数据政策](https://developers.google.com/terms/api-services-user-data-policy)。公开支持邮箱、开发者联系邮箱及各项目已登记的测试用户均为 `tianken12345@gmail.com`。
- 两个应用首页均为 [游戏点子](https://www.gameidea.net/)，已授权根域 `gameidea.net`。[Search Console 网域资源](https://search.google.com/search-console?resource_id=sc-domain%3Agameidea.net) 已通过 Cloudflare DNS TXT 验证。保留根域的 Google 验证记录，维持所有权。
- 两个客户端均未配置 JavaScript 来源。授权码由 Worker 兑换。使用上表的完整 URI，不添加尾斜杠，也不使用 `127.0.0.1`、备用站或 App 的地址。
- [开发权限](https://console.cloud.google.com/auth/scopes?project=gameidea-dev)和[生产权限](https://console.cloud.google.com/auth/scopes?project=gameidea-prod)应包含 `openid`、`https://www.googleapis.com/auth/userinfo.email` 和 `https://www.googleapis.com/auth/userinfo.profile`。请求参数为 `scope=openid email profile`。用 `sub` 识别用户，仅使用已验证邮箱和头像地址显示账号，不保存 Google 姓名，不请求离线访问或刷新令牌。开发环境已实测返回头像，发布前核对生产项目的数据访问范围。
- [Google 的 Testing 规则](https://support.google.com/cloud/answer/15549945)对仅请求基础身份信息的应用有例外。测试用户列表不能限制本站登录。若以后需要限定用户，在服务端另做访问控制。

**接口核对**　按 [Google OIDC 元数据](https://accounts.google.com/.well-known/openid-configuration) 固定授权端点 `https://accounts.google.com/o/oauth2/v2/auth`、换码端点 `https://oauth2.googleapis.com/token` 和 JWKS `https://www.googleapis.com/oauth2/v3/certs`，使用 PKCE S256 和 RS256。已用两套客户端 ID 做无登录预检。使用各自的回调时，授权端点均返回 302 到 Google 登录页。交换回调后，两次请求均进入 Google OAuth 错误页。上述预检未使用用户授权码。开发环境另已完成实际换码和验签，生产验收见第 1.6 节。

#### 项目内的本地凭据

仓库根目录的 `.env` 和 `.dev.vars` 均为本地普通文件，权限 `0600`，已由 [.gitignore](../.gitignore) 排除。当前工作副本不需要 NAS 上的下载文件或外部密钥路径。下载的 Web 客户端 JSON 含客户端 ID 和密钥，不含用户的访问令牌。不要将文件、凭据值或含凭据的命令输出放进 Git、日志、静态资源、Render 或原生包。

| 用途 | 根目录 `.env` 中的配置 | 实际使用位置 |
|---|---|---|
| 本地 Worker | `DEV_AUTH_ORIGIN`、`DEV_GOOGLE_CLIENT_ID`、`DEV_GOOGLE_CLIENT_SECRET` | 已去掉 `DEV_` 前缀写入 `.dev.vars`，并保留原本地 `SAVE_API_KEY` |
| 生产 Worker | `PROD_AUTH_ORIGIN`、`PROD_GOOGLE_CLIENT_ID`、`PROD_GOOGLE_CLIENT_SECRET` | Origin 由部署配置固定。仅在获准发布时把后两项去掉 `PROD_` 前缀写入 Worker Secrets |

**本机启动**　使用 Node.js 24，在仓库根目录执行 `npm run db:local` 和 `npm run dev`，访问 [localhost:8788](http://localhost:8788/)。修改凭据后重启开发服务器。Worker 直接读取 `.dev.vars` 中的 `AUTH_ORIGIN`、`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`。不要将整份 `.env` 传入 Worker、导出到 shell 或使用 `VITE_` 前缀。轮换开发密钥时同步更新两个文件。

**新工作副本**　Git 克隆不包含密钥。通过受控渠道复制开发配置即可，无需生产密钥。仅在缺少 `.dev.vars` 且已有开发配置的情况下，可以用以下命令在根目录生成开发文件。命令不会覆盖已有文件，生成的随机写入密钥只供本地使用。

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { parseEnv } from 'node:util'
const config = parseEnv(readFileSync('.env', 'utf8'))
const fields = ['AUTH_ORIGIN', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']
if (config.DEV_AUTH_ORIGIN !== 'http://localhost:8788' ||
    !config.DEV_GOOGLE_CLIENT_ID?.startsWith('958225302161-') ||
    !config.DEV_GOOGLE_CLIENT_ID.endsWith('.apps.googleusercontent.com') ||
    !config.DEV_GOOGLE_CLIENT_SECRET ||
    fields.some(k => /[\r\n]/.test(config['DEV_' + k]))) {
  throw new Error('请检查 .env 中的开发配置')
}
const lines = fields.map(k => k + '=' + config['DEV_' + k])
lines.push('SAVE_API_KEY=' + randomBytes(32).toString('hex'))
writeFileSync('.dev.vars', lines.join('\n') + '\n', { flag: 'wx', mode: 0o600 })
JS
```

#### 开发与上线的分界

- **本地已准备**　Node.js 24.1.0、npm 11.3.0、Cloudflare CLI 1.0.0-rc.7。当前本地 D1 已应用到 `0006_session_avatar.sql`。本机模拟器的 `.cloudflare/state` 使用已有的外部数据目录，迁移和种子数据均在项目内。新环境运行 `npm ci`、`npm run db:local` 和 `npm run dev`，再在另一终端运行 `npm run seed:local` 即可重建本地目录。依赖、参数解析、Worker 绑定和迁移已在本地联调。
- **本地已实现**　[四个认证接口](../worker/auth.ts)、[Google 验签](../worker/google.ts)、[共享前端](../web/src/auth/)和自动化验收。首页链接到可匿名直达的[隐私政策](../web/public/privacy.html)和[服务条款](../web/public/terms.html)。上线时核对 `https://www.gameidea.net/privacy` 和 `https://www.gameidea.net/terms`。
- **公开上线前完成**　确认页面已部署、可访问后填写[生产品牌信息](https://console.cloud.google.com/auth/branding?project=gameidea-prod)，根据[品牌验证说明](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)和[验证中心](https://console.cloud.google.com/auth/verification?project=gameidea-prod)完成所需审核与发布。当前验证中心提示 Testing 状态无需审核，尚未通过生产品牌验证。保持开发项目为 Testing。
- **生产 Worker 和 D1 尚未改动**　按前期核对记录，主站 Worker `ke-wan-ji` 目前只绑定了 `SAVE_API_KEY` 这个 Secret。生产 D1 `15155a61-c838-4796-b0a3-dee4bca7b798` 尚待应用 `0003_trends.sql`、`0004_auth.sql`、`0005_favorites.sql` 和 `0006_session_avatar.sql`。发布前复查迁移清单、确认趋势功能的发布范围并按第 1.6 节操作。

### 1.2 D1 数据与迁移

一期新增 `migrations/0004_auth.sql`。四张表分别保存本站用户、第三方身份映射、Web 会话和未完成的 Google 授权流程。数据库时间使用 Unix 毫秒，OIDC 时间声明按秒解析。

```sql
CREATE TABLE users (
  id             TEXT PRIMARY KEY NOT NULL,  -- crypto.randomUUID()
  email          TEXT,                       -- 仅保存已验证邮箱
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE oauth_accounts (
  provider         TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,             -- 提供方签发的 sub
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);
CREATE INDEX idx_oauth_accounts_user ON oauth_accounts(user_id);

CREATE TABLE sessions (
  id_hash          TEXT PRIMARY KEY NOT NULL,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE auth_flows (
  state_hash          TEXT PRIMARY KEY NOT NULL,
  provider            TEXT NOT NULL,
  code_verifier       TEXT NOT NULL,         -- 仅用于向 Google 换码
  nonce               TEXT NOT NULL,
  redirect_uri        TEXT NOT NULL,
  return_to           TEXT NOT NULL DEFAULT '/',
  expires_at          INTEGER NOT NULL
);
CREATE INDEX idx_auth_flows_expiry ON auth_flows(expires_at);
```

- 用 `(provider, provider_user_id)` 唯一关联身份，一期只写 `('google', sub)`。用户更换邮箱不影响身份，不按相同邮箱合并账号。写入时显式列出字段名，便于二期新增列后兼容旧版 Worker。
- 会话 Token 和 state 各用 32 字节安全随机数生成，编码为 base64url，D1 只存 SHA-256 哈希。Google 的 `code_verifier` 需要原值换码，只在临时流程记录中保存。每次读取都检查有效期。
- 每日按过期索引分批清理 `auth_flows` 和 `sessions`。清理只回收空间，限流只控制请求量，过期记录即使尚未清理也不能使用。
- [公开目录定时导出](../.github/workflows/scheduled-check.yml) 排除认证数据。单独管理用户数据恢复权限，恢复后清空旧会话和未完成的流程再开放登录。上线前在隔离环境验证恢复流程。

### 1.3 Worker 配置与限流

在 [cloudflare.config.ts](../cloudflare.config.ts) 的 `worker` 配置中保留原有 DB 和 `SAVE_API_KEY`，按下表修改并同步更新 Worker 的 Env 类型。

| 配置项 | 变更 |
|---|---|
| `assets.runWorkerFirst` | 在原有列表末尾只追加 `"/api/*"`，保留全站默认 404 行为 |
| `env.GOOGLE_CLIENT_ID`、`env.GOOGLE_CLIENT_SECRET` | 分别声明为 `bindings.secret()` |
| `AUTH_ORIGIN` | 按第 1.1 节配置当前环境的认证 Origin。缺失或无效时关闭认证，公开目录继续服务 |
| Cron Trigger | 每日分批清理过期流程和会话 |
| `bindings.rateLimit()` | 声明下表两个绑定，使用独立的 namespace 和 60 秒计数周期 |

- 在 [worker/index.ts](../worker/index.ts) 的通用 GET 限制和目录缓存之前分发认证路由。认证响应统一设置 `Cache-Control: no-store`，认证跳转同时设置 `Referrer-Policy: no-referrer`。
- `/save` 只接受现有服务端写入密钥。用户会话只供 `/api/auth/*` 和 `/api/me/*` 使用。公开目录的响应不混入个人收藏状态，保持现有缓存策略。
- 保持 `worker.observability.redactQueryString: true`。认证失败只记录受控错误类别和请求标识，避免通用异常日志输出完整 URL、Cookie、请求体、授权头、提供方响应或凭据。

采用 [Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)。下表为初始值，按实际流量和误限情况调整。计数键包含操作名，共用绑定的不同操作分别计数。

| 操作 | 绑定 | 每 60 秒上限 | 计数对象 |
|---|---|---:|---|
| 普通登录 `GET /api/auth/google/start` | `AUTH_PUBLIC_LIMITER` | 30 | 客户端 IP |
| Google 回调 `GET /api/auth/google/callback` | `AUTH_CALLBACK_LIMITER` | 60 | 客户端 IP |

在写入流程、消费回调或请求 Google 前用可信客户端 IP 检查限流。共享网络可能误限，结合实际流量调整阈值。默认按数据中心近似计数，超限返回 429，不消费流程。仍须验证 state、PKCE 和会话。

### 1.4 登录接口与浏览器回跳

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/auth/google/start` | 发起 Web 登录，可携带 `return_to` |
| GET | `/api/auth/google/callback` | 接收 Google 成功或失败回调 |
| GET | `/api/auth/me` | 返回当前用户和会话截止时间 |
| POST | `/api/auth/logout` | 撤销当前会话 |

#### 发起登录

1. 校验目标 Origin、方法和限流。默认只走 Web 登录，拒绝原生交接、重新认证及自定义回调参数。未开放的认证接口返回 404。
2. `return_to` 只允许本站根路径和目录查询串。拒绝绝对地址、双斜线开头的路径、反斜杠及控制字符。按固定 Origin 解析并复核同源，移除客户端提供的全部片段，路径异常时回到 `/`。按 [game-link.ts](../web/src/lib/game-link.ts) 的规则保留游戏 ID、搜索、筛选、排序和趋势参数，删除未知参数。只把清洗后的相对地址写入流程。
3. Worker 独立生成随机的 state、Google `code_verifier` 和 nonce（各 32 字节，base64url 编码）。计算 `code_challenge = BASE64URL(SHA-256(code_verifier))`，写入 `auth_flows`，有效期 10 分钟。
4. 设置浏览器绑定 Cookie `__Host-kwj_oauth=<state>`，属性为 `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`，不设 Domain。一个浏览器同时仅保留最新一次登录，旧标签页回调失败时提示重新登录，不清除新流程的 Cookie。
5. 302 跳转到 `https://accounts.google.com/o/oauth2/v2/auth`，携带当前环境的 `client_id`、`redirect_uri`、`response_type=code`、约定的 scope、state、nonce、`code_challenge`、`code_challenge_method=S256` 和 `prompt=select_account`。

#### 处理 Google 回调

1. 无论成功、拒绝或取消，都先校验目标 Origin 和限流，要求唯一、非空的 state 与浏览器临时 Cookie 一致。依次绑定 state 哈希、本环境回调地址和当前时间，原子地取出尚未过期的流程。

   ```sql
   DELETE FROM auth_flows
   WHERE state_hash = ? AND provider = 'google'
     AND redirect_uri = ? AND expires_at > ?
   RETURNING return_to, code_verifier, nonce, redirect_uri;
   ```

2. 无效目标、state 不匹配、流程过期或已消费时返回 400，超限返回 429，流程存储不可用时返回 503。以上情况均不跳转，也不清除其他流程的 Cookie。成功消费流程后，所有结果均清除对应的临时 Cookie，只使用记录中的返回地址。
3. 单个 `error=access_denied` 且无 code 时返回授权未完成。其他提供方错误、缺少或重复 code、重复 error、同时出现 code 和 error 时返回失败，均不换码、不转发原始错误。
4. 以 `application/x-www-form-urlencoded` 向 `https://oauth2.googleapis.com/token` 发送 POST，提交 `code`、`client_id`、`client_secret`、`redirect_uri`、`grant_type=authorization_code` 和 `code_verifier`。请求失败或响应异常时不创建会话。
5. 按 [Google ID Token 验证指南](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token) 使用支持 Workers 的成熟库验签。从可信 Google 元数据获取 JWKS，按缓存头缓存，遇到未知 `kid` 时受控刷新。仅允许预期签名算法（Google 当前采用 RS256），验证失败即拒绝。逐项检查：
   - `iss` 等于 `https://accounts.google.com` 或 `accounts.google.com`。
   - `aud` 匹配本环境、本流程的客户端 ID，存在 `azp` 时核对授权方。
   - `exp` 尚未到期，`nonce` 与流程一致，`sub` 是非空字符串。
6. 按 `('google', sub)` 查找用户。首次登录用 `DB.batch()` 同时创建用户和身份映射。并发创建若发生唯一键冲突，回滚后重读映射，避免孤立用户。仅在 `email_verified` 为真时保存当前邮箱，否则将该字段置空。
7. 按第 1.5 节创建新会话并设置 Cookie。只有会话写入成功才返回登录成功。授权取消或失败时保留原有有效会话。

#### Web 认证结果

仅对已验证并消费的 Web 流程，Worker 在保存的 `return_to` 末尾追加下表中的一个固定片段，通过 302 返回。例如，用户从游戏详情页取消授权后回到 `/?game=123#auth=cancelled`。片段不携带凭据、身份信息或原始错误。

| 片段 | Worker 返回条件 | 前端行为 |
|---|---|---|
| `#auth=ok` | 普通登录已成功创建会话 | 重新请求 `/api/auth/me`，按实际会话显示用户 |
| `#auth=cancelled` | Google 返回 `access_denied` | 提示“授权未完成” |
| `#auth=failed` | Google 服务异常、换码或验签失败、回调参数异常或会话写入失败 | 提示“登录失败，请重试” |

前端在路由初始化前精确匹配 `location.hash`，一期只识别上表三个完整值。结果暂存在内存，立即调用 `history.replaceState(history.state, "", location.pathname + location.search)` 清除已识别的片段，保留路径、查询和历史状态。未知值不触发认证行为。片段只用于提示，用户身份以服务端会话为准。

```mermaid
sequenceDiagram
  participant B as 浏览器
  participant W as 主站 Worker
  participant G as Google
  B->>W: 整页访问 start，携带目录相对地址
  W->>W: 校验来源和返回地址，写入流程
  W-->>B: 设置临时 Cookie，302 到 Google
  B->>G: 选择账号并授权
  G-->>B: 302 到主站 callback
  B->>W: 携带 state 和临时 Cookie
  W->>W: 检查限流，校验绑定，原子消费流程
  alt 限流或流程无效
    W-->>B: 返回错误，不跳转
  else 已消费有效流程
    alt 授权未完成
      W->>W: 结果为 cancelled
    else 提供方报错或参数异常
      W->>W: 结果为 failed
    else 收到授权码
      W->>G: 提交授权码和 Google verifier
      G-->>W: 返回 ID Token 或错误
      W->>W: 换码、验签和创建会话全部成功才返回 ok，否则返回 failed
    end
    W-->>B: 清除临时 Cookie，302 到原页面并附加认证结果片段
    B->>B: 读取并清除片段，按结果提示用户
    opt 登录成功
      B->>W: GET /api/auth/me
    end
  end
```

### 1.5 Web 会话、退出与界面

- 一期使用固定 30 天的第一方会话，`expires_at = created_at + 30 天`。浏览器 Cookie 为 `__Host-kwj_session`，设置 `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`，不设 Domain。只接受 Cookie，按 Token 哈希查询 `sessions JOIN users` 并校验到期时间。普通查询不写入 D1。
- `GET /api/auth/me` 返回 `{ user: { id, email, name?, avatar_url? }, expires_at }`，邮箱可为空。仅在有昵称或本次登录取得头像地址时返回对应字段。匿名或会话失效时返回 `{ "user": null, "expires_at": null }`。请求故障与匿名状态分开处理。
- `POST /api/auth/logout` 要求 `Origin` 与当前环境的认证 Origin 完全一致，缺失、`null` 或不匹配时拒绝。退出时撤销当前会话，用相同 Cookie 属性和 `Max-Age=0` 清除凭据，清理前端个人缓存。其他设备保持登录。
- 在 `web/src/auth/api.ts` 封装请求，`auth/useAuth.ts` 使用 React Query 管理登录、当前用户和退出。先挂载目录，再查询会话。界面只提供登录入口、当前账号标识和退出操作。认证故障不影响目录加载和 App 热更新确认。
- 备用站点击登录时，用 `URL` 和 `searchParams.set` 把当前目录相对地址传给主站。例如从 Render 的 `/?game=123` 登录成功后回到 `https://www.gameidea.net/?game=123`。不转发来源域名。

### 1.6 一期发布与验收

实现时同步更新 [部署手册](../DEPLOY.md) 和 [D1 生产迁移说明](../CLOUDFLARE.md#生产迁移)。当前版本依赖第 2.6 节的收藏与头像迁移，核对清单止于 `0006_session_avatar.sql`。

1. 使用 Node.js 24，按 [AGENTS.md](../AGENTS.md) 在引入依赖前检查维护状态、弃用标记和运行环境要求。在 `.dev.vars` 配置开发凭据和本地 `AUTH_ORIGIN`。执行 `npm run db:local` 和 `npm run dev`。浏览器统一使用 `http://localhost:8788`，不要混用 `127.0.0.1`。用 Chrome 实测浏览器能设置和回传 Secure 的 `__Host-` Cookie。若开发环境需要 HTTPS，单独调整开发 Origin 和已登记的开发回调，不降低生产 Cookie 安全要求。
2. 运行 `npm test`、`npm run build:cloudflare`、`npm run build:render`，再执行 `diff -qr dist .cloudflare/output/v1/workers/default/assets`。有共享前端改动时验证 mobile 构建和旧包匿名浏览。
3. 核实生产备份可恢复、迁移兼容当前版本、目标 Worker 和 D1 正确。确认生产 `AUTH_ORIGIN` 为 `https://www.gameidea.net`。本机 Cloudflare CLI 使用 `cf workers secrets bulk-edit --worker ke-wan-ji --secrets @"$secret_file"`。首次配置或轮换时，将 `secret_file` 指向权限为 `0600` 的临时 JSON 文件，按当前 CLI 的格式只提交 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET` 两项生产值，保留 `SAVE_API_KEY`。不要把密钥写入命令参数或回显，用后清理临时文件。用 `cf workers secrets list --worker ke-wan-ji` 核对名称。依赖新表的代码进入 main 前执行 `npm run db:remote`。日常发布不重复上传密钥或执行迁移。
4. 推送目标提交到 main，按目标 SHA 跟踪双站 CI。前端改动通过双站验收后会自动热更新，一期保持原生入口关闭。
5. 报告目标提交、CI 链接和三站验收结果。回退时保留兼容旧版的新增表。

**本地与自动化验收**

运行 `npm test`，其中 [Worker 测试](../tests/auth.test.mjs) 用 SQLite 运行真实迁移，用临时签名密钥模拟 Google，覆盖换码、验签、限流、会话和恢复后失效。[workerd 集成测试](../tests/auth-worker.test.mjs) 在 Miniflare 中运行真实 Worker 和本地 D1，仅模拟 Google 端点，验证换码、公钥请求、拒绝重定向及会话读取。[Web 测试](../tests/auth-web.test.mjs) 核对入口、回跳和请求策略。以下勾选仅代表本地或模拟验证。Chrome 已验证临时 Cookie、详情页取消回跳、隔离测试账号登录和退出，以及模拟备用站和移动构建的请求范围。

- [x] 生产仅接受主站认证 Origin，开发和生产凭据、回调互不通用。备用站不发起 `/api/auth/me`，未知来源不启用认证。
- [x] 验证四个接口各自的方法和鉴权。原生登录及重新认证参数被拒绝，未开放的接口均不可用。未知页面保持 404。
- [x] `return_to` 拒绝 `//evil.com`、`/\evil.com`、外部绝对地址、控制字符和所有非根路径。30 位游戏 ID、搜索、筛选及趋势参数往返一致。
- [x] 成功、取消和失败回调均验证 Cookie、state、有效期与回调地址。无效流程返回 400，限流返回 429，两者均无 Location。并发回调只有一个成功消费，旧标签页不能清除新流程。
- [x] 模拟限流、存储故障和重复回调。限流不写入或消费流程，不请求 Google。未取得有效流程时不执行回跳。
- [x] 验证登录成功、取消和失败三种片段，确认换码超时、验签或会话写入失败均有提示，原会话保留。清除片段后刷新不重复提示，伪造成功片段无法登录。
- [x] PKCE 通过 RFC 7636 附录 B 向量。伪造签名、错误算法、无效签发方或受众、过期、nonce 不符、缺失 sub 均拒绝。覆盖 JWKS 轮换和获取失败。
- [x] 首次并发登录只创建一个账号。相同邮箱的不同身份不自动合并。仅保存验证过的邮箱。
- [x] 登录后刷新可识别用户，30 天到期和退出后旧 Cookie 立即失效。验证匿名响应、跨来源退出拒绝、过期清理、恢复后旧凭据失效及敏感日志脱敏。

**上线验收**

- [ ] 三站首页版本与目标 SHA 一致，`/stats`、`/ideas` 和详情正常。通过本地或隔离测试验证 `/save` 保持独立鉴权，线上日常验收只读。
- [ ] 专用测试账号在主站完成登录、刷新和退出。退出后 `/api/auth/me` 的两个字段均为 `null`。
- [ ] 从 workers.dev 的筛选页和 Render 的游戏详情页发起登录，最终留在主站对应视图。备用站不设置登录 Cookie。
- [ ] 登录被取消、服务不可用或尚未开放时，匿名浏览和试玩不受影响。一期热更新后旧 App 无登录入口。

## 2. 二期 · 账号管理与跨端使用

二期按功能分批上线。先完成 Web 重新认证和删除账号，再接入 Android 和 iOS。收藏同步与个人资料可以独立发布。沿用第 1.6 节的备份、构建、发布和三站验收流程。涉及表结构变更时单独追加迁移，下文编号以当前顺序为例，实施时以仓库下一个可用编号为准。

### 2.1 账号管理与会话扩展

**迁移 `0007_account_management.sql`**　用已有会话的创建时间作为最近登录时间，不能用升级时间给旧会话重新授予删除权限。保留原有过期时间，过期会话不能通过续期恢复。

```sql
ALTER TABLE sessions ADD COLUMN authenticated_at INTEGER;
ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;
UPDATE sessions SET authenticated_at = created_at, last_seen_at = created_at;
ALTER TABLE auth_flows ADD COLUMN reauth_session_hash TEXT
  REFERENCES sessions(id_hash) ON DELETE CASCADE;
CREATE INDEX idx_auth_flows_session ON auth_flows(reauth_session_hash);
```

旧版 Worker 在迁移与发版之间仍可能写入会话。读到新增字段为空时按 `created_at` 处理。新版创建会话时显式写入两个时间。将第 1.4 节的流程消费语句扩展为同时返回 `reauth_session_hash`，普通登录该字段为空。

**接口与限流**

| 操作 | 二期行为 |
|---|---|
| `GET /api/auth/google/start?reauth=1` | 必须有有效 Web 会话，将其哈希写入流程 |
| `GET /api/auth/google/callback` | 先按一期规则验证绑定、消费流程和验签。重新认证分支核对原会话和已有身份映射，禁止创建或切换账号 |
| `GET /api/auth/me` | 保留一期字段，新增 `reauth_until`。按本节规则计算近期认证窗口 |
| `DELETE /api/auth/account` | 只删除当前会话所属账号，按第 2.2 节核对目标用户并确认删除 |

增加 `AUTH_USER_LIMITER` 绑定，独立 namespace，周期 60 秒。发起重新认证和删除账号分别按当前会话的用户 ID 计数，各限 5 次。先鉴权再限流，超限返回 429。重新认证使用用户额度，Google 回调继续使用一期回调限流。

**会话与续期**　Web 启用滑动续期，App 策略在第 2.4 节开放原生登录后生效。

| 策略 | Web | App |
|---|---|---|
| 传输方式 | `__Host-kwj_session` Cookie | `Authorization: Bearer <token>` |
| 空闲期限 | 30 天 | 90 天 |
| 从创建起算的绝对期限 | 90 天 | 180 天 |
| 续期间隔 | 24 小时 | 24 小时 |
| 删除账号要求 | 最近 5 分钟内验证过身份 | 同 Web |

- 创建时将 `created_at`、`authenticated_at` 和 `last_seen_at` 设为当前时间。每次检查空闲和绝对期限，达到任一期限立即失效。距上次更新满 24 小时才条件更新 `last_seen_at` 和 `expires_at = min(now + 空闲期限, created_at + 绝对期限)`。普通访问不更新 `authenticated_at`。
- Web 首次签发和续期时都发送 `Set-Cookie`，保留 `HttpOnly; Secure; SameSite=Lax; Path=/`，不设 Domain。`Max-Age` 取剩余有效毫秒数除以 1000 后向下取整。App 以服务端判定为准，通过 `/api/auth/me` 同步到期时间。
- 使用 Cookie 鉴权的 POST、PUT、PATCH、DELETE 必须校验 `Origin` 与当前部署的认证 Origin 完全相等。缺失、`null` 或不匹配时拒绝。OAuth 回调使用独立的流程绑定校验。参见 [OWASP 会话管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) 和 [CSRF 防护](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)。

**二期当前用户接口**　`GET /api/auth/me` 成功时始终返回下列结构。时间均为 Unix 毫秒。

```ts
type MeResponse = {
  user: { id: string; email: string | null } | null;
  expires_at: number | null;
  reauth_until: number | null;
};
```

- 有效会话返回含本站内部 `id` 的用户资料及续期后的 `expires_at`。近期认证截止时间取 `min(authenticated_at + 5 分钟, expires_at)`。达到截止时间后 `reauth_until` 返回 `null`，仍有效的登录会话继续保留。
- 匿名或会话失效时返回 `{ "user": null, "expires_at": null, "reauth_until": null }`。前端仅用这些字段决定界面状态，删除权限始终由 Worker 重新检查。

### 2.2 重新认证与删除账号

**准备删除**　在账号面板和删除页提供删除入口。展示账号和删除范围，记录用户选中的本站内部 ID。若 `reauth_until` 为空或已到期，先重新认证。Worker 在删除时独立检查 `authenticated_at`，超过窗口返回 `403 reauth_required`。重新认证只恢复确认步骤，用户仍需再次点击删除。

**Web 重新认证**

1. 跳转前在当前标签页的 `sessionStorage` 保存 `{ action: "delete-account", userId, expiresAt }`。`userId` 来自开始操作时的 `user.id`，`expiresAt` 为发起时间加 10 分钟，与授权流程期限一致。记录不包含凭据，`return_to` 不携带删除意图或账号信息。
2. 发起 `reauth=1`。回调时核对当前 Cookie 仍匹配原会话，且已绑定的 `('google', sub)` 与会话属于同一用户。身份不匹配返回 `#auth=failed`。成功后只更新原会话的 `authenticated_at`，在第 1.4 节的三种结果之外增加第四种固定片段 `#auth=reauth-ok`。前端沿用相同的精确匹配和清除规则。
3. 仅在收到 `#auth=reauth-ok` 后检查是否恢复确认。使用本次重新请求的 `/api/auth/me` 结果，不复用缓存。意图未过期、`user.id === userId` 且 `reauth_until` 仍有效时，先消费意图，再打开确认面板。校验失败或无法读取会话时清除意图。普通登录、刷新或单独打开删除页均不自动恢复确认。
4. 取消、失败、换号、退出或会话失效时清除意图并关闭旧确认面板。用户离开授权页未返回时，下次进入应用检查并丢弃过期或无匹配回调的记录。若存储不可用或无法确认当前账号，用户须从账号面板重新发起。

**最终确认与执行**

- 最近验证时间指 Worker 完成提供方身份校验的时间。`prompt=select_account` 仅表示选择账号，不能证明用户刚刚输入了密码。取消、换号、原会话已失效时中止删除。
- 确认面板显示目标账号并固定其内部 ID。用户明确点击确认后才发送 `DELETE /api/auth/account`，请求头 `X-Expected-User-Id` 使用面板展示时的 ID，不随后台查询或其他标签页换号而改变。OAuth 回调永远不执行删除。
- 按 [OWASP 交易授权建议](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html) 在执行时再次校验。Worker 只从有效会话确定删除对象，请求头仅用于比对。缺少目标 ID 返回 400，目标与会话用户不符返回 `409 account_changed`。客户端清除旧意图、关闭面板并刷新用户信息，禁止自动重试。用同一条条件删除语句核对会话归属、有效期和 5 分钟认证窗口，未命中时不删除任何数据。

**无法登录时的人工申请**

- 在 `/delete-account` 公开支持邮箱、申请步骤、首次回复时限和核验通过后的处理时限。建议首次回复在 3 个工作日内，核验通过后 7 个工作日内处理。上线前由负责人员确认可执行的时限并公布。
- 通过已验证邮箱的往来确认及可独立核对的历史记录核实账号归属。邮箱地址相同不足以确认身份。不得索取 Google 或 Apple 密码、验证码、会话 Token 或恢复密钥。证据不足时暂停删除，告知申请人补充核验的方式。
- 授权人员核实目标账号后按下述范围删除并通知申请人。仅记录申请编号、处理时间、操作人和结果，限制访问并按公布的保留期限清理。避免将身份材料和完整邮件复制到日志。

删除用户时通过外键级联清理身份映射、全部会话和重新认证记录。收藏等个人数据随对应功能加入删除范围。清除当前设备凭据，其他设备的旧会话立即失效。已启用 App 时一并清理启动票据和交接短码，Apple 撤销流程见第 2.5 节。恢复备份时核对恢复点之后的删除记录，在重新开放认证前再次清理已删除账号。

### 2.3 删除页与双站路由

- 在 [TanStack Router 路由树](../web/src/main.tsx) 中将目录和 `/delete-account` 设为两个页面，目录查询参数校验仅用于 `/`。主站直接打开或刷新删除页均应加载应用，显示删除说明、登录后删除入口及人工申请方式。即使用户未登录或认证接口不可用，也能查看人工申请方式。
- 扩展第 1.4 节的 `return_to` 白名单。将 `/delete-account` 和 `/delete-account/` 统一为 `/delete-account`，移除所有查询参数和客户端片段。从此页发起的流程通过校验后，Worker 在该路径末尾追加相应的固定结果片段再跳转。直接访问页面不发起删除。

在 [cloudflare.config.ts](../cloudflare.config.ts) 的 `assets.runWorkerFirst` 追加 `"/delete-account"` 和 `"/delete-account/"`，在 `worker.env` 增加 `ASSETS: bindings.assets()`，Worker 的 Env 类型增加 `ASSETS: Fetcher`。使用 [ASSETS 绑定](https://developers.cloudflare.com/workers/static-assets/binding/) 读取首页。

Worker 在通用 GET 限制和目录缓存之前精确匹配 `/delete-account` 与 `/delete-account/`。两种路径均只接受 GET 和 HEAD，其他方法返回 405。页面可匿名访问，不依赖 Google 凭据或 D1 会话。保持全站原有的 404 行为，不开启 SPA 兜底。

| 入口 | 服务端处理 |
|---|---|
| 主站、开发环境的 localhost | 用 `env.ASSETS.fetch(new URL("/", request.url), { method: request.method })` 内部读取首页，正常返回 200，浏览器地址保留删除页路径 |
| `ke-wan-ji.yiche.workers.dev` | Worker 直接返回 302，设置 `Cache-Control: no-store`，固定跳到 `https://www.gameidea.net/delete-account` |
| `ke-wan-ji.onrender.com` | Render 静态站直接返回 301，目标同上 |

按 [Cloudflare 默认 HTML 路由规则](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/)，直接请求 `/index.html` 可能收到指向 `/` 的 307。内部读取时直接请求 `/`，避免把该重定向传给浏览器。两个备用站均无需先加载 JavaScript。

在 [render.yaml](../render.yaml) 中仅给静态站 `ke-wan-ji` 的 `routes` 追加下列 [Render 重定向规则](https://render.com/docs/redirects-rewrites)，让直接访问在加载前端脚本前就到达主站。站内链接也直接指向主站删除页。保留现有公开接口代理，不修改旧 Python 服务。

```yaml
- type: redirect
  source: /delete-account
  destination: https://www.gameidea.net/delete-account
- type: redirect
  source: /delete-account/
  destination: https://www.gameidea.net/delete-account
```

Render 的 Redirect 使用 301。[HTTP 缓存规则](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.2) 允许客户端在没有显式缓存期限时缓存该响应。将来若改为 Render 独立提供删除页，撤销规则后部分浏览器仍可能跳往主站。切换时保留主站入口，用已有缓存和全新浏览器会话分别验证。

**发布**　仅在本批实施时修改 `render.yaml`。按 [部署手册](../DEPLOY.md#4-配置变更与故障处理) 手动同步 Render Blueprint，核对变更仅涉及静态站 `ke-wan-ji` 的预期路由，保留旧服务。必要时重发最新 main，报告同步和直达验收结果。

### 2.4 App 登录与会话交接

Android 和 iOS 分别按平台核对 Google 客户端类型、Android 包名和签名证书、iOS Bundle ID 及允许的受众。为各平台配置相应的客户端。下文的 App 时序描述由 Worker 完成 Google Web 授权、App 只兑换本站短码的方案。上线前验证这种方式与各平台的配置和政策相符，若需原生 SDK，先补充原生凭据验证和受众测试。Google 回调和本站返回 App 的深链接是两条独立路径。

**迁移 `0008_app_auth.sql`**　旧会话和未完成的流程默认属于 Web。每次发起和消费流程都要求 Web 的 challenge 为空，App 的 challenge 非空。

```sql
ALTER TABLE sessions ADD COLUMN client TEXT NOT NULL DEFAULT 'web'
  CHECK (client IN ('web', 'app'));
ALTER TABLE auth_flows ADD COLUMN platform TEXT NOT NULL DEFAULT 'web'
  CHECK (platform IN ('web', 'app'));
ALTER TABLE auth_flows ADD COLUMN app_challenge TEXT
  CHECK ((platform = 'app') = (app_challenge IS NOT NULL));

CREATE TABLE auth_tickets (
  ticket_hash     TEXT PRIMARY KEY NOT NULL,
  session_hash    TEXT NOT NULL REFERENCES sessions(id_hash) ON DELETE CASCADE,
  app_challenge   TEXT NOT NULL,
  expires_at      INTEGER NOT NULL
);
CREATE INDEX idx_auth_tickets_expiry ON auth_tickets(expires_at);
CREATE INDEX idx_auth_tickets_session ON auth_tickets(session_hash);

CREATE TABLE auth_handoffs (
  code_hash           TEXT PRIMARY KEY NOT NULL,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_challenge       TEXT NOT NULL,
  reauth_session_hash TEXT REFERENCES sessions(id_hash) ON DELETE CASCADE,
  expires_at          INTEGER NOT NULL,
  used_at             INTEGER
);
CREATE INDEX idx_auth_handoffs_expiry ON auth_handoffs(expires_at);
CREATE INDEX idx_auth_handoffs_user ON auth_handoffs(user_id);
CREATE INDEX idx_auth_handoffs_session ON auth_handoffs(reauth_session_hash);
```

启动票据和短码分别使用 32 字节安全随机数生成，D1 仅存哈希，60 秒过期。每日清理和恢复后失效范围都要覆盖新增两表。扩展第 1.4 节的 `DELETE … RETURNING`，在第 2.1 节已有字段上再返回 `platform` 和 `app_challenge`。对已部署的一期客户端继续默认走 Web 流程。

**系统浏览器登录**

1. App 使用独立的 verifier，计算 `app_challenge = BASE64URL(SHA-256(verifier))`。通过系统浏览器打开主站 `/api/auth/google/start?platform=app&app_challenge=…`。校验 challenge 为 43 字符的无填充 base64url，解码为 32 字节。Web 拒绝该参数，App 不接受自定义返回目标。
2. Worker 复用一期的浏览器 Cookie、Google PKCE、回调验证和身份映射。Google 授权页不在 Capacitor WebView 中打开。App 成功时签发一次性短码，连同用户、challenge 和可选的重新认证会话引用写入 `auth_handoffs`，不给系统浏览器签发本站登录 Cookie。
3. 只允许已验证的流程跳转到 `net.gameidea.app://auth/callback?code=<短码>`。取消或失败时同一路径仅携带 `error=cancelled` 或 `error=failed`，不兑换短码。无效流程仍按一期规则直接拒绝。

```mermaid
sequenceDiagram
  participant A as App
  participant S as 系统浏览器
  participant W as 主站 Worker
  participant G as Google
  A->>A: 注册监听，安全保存 verifier，计算 challenge
  A->>S: 打开主站 start，携带 app_challenge
  S->>W: GET start
  W-->>S: 设置临时 Cookie，302 到 Google
  S->>G: 授权
  G-->>S: 302 到主站 callback
  S->>W: 携带 state 和临时 Cookie
  W->>W: 校验绑定，原子消费流程
  W->>G: 换取 ID Token
  G-->>W: 返回 ID Token
  W->>W: 验签、核对声明、关联用户、创建短码
  W-->>S: 清除临时 Cookie，302 到固定深链接
  S-->>A: appUrlOpen 或冷启动 URL
  A->>A: 校验回调并去重，尝试关闭浏览器
  A->>W: POST /api/auth/token，提交短码和 App verifier
  W->>W: 校验 challenge 并原子消费短码
  W-->>A: 返回本站会话和用户
  A->>A: 安全保存 Token，清理临时数据
```

**短码兑换**

复用 `AUTH_PUBLIC_LIMITER`，为兑换操作单独分键，每个客户端 IP 每 60 秒最多 30 次，超限不消费短码。

App 向 `POST /api/auth/token` 提交 `{ code, verifier }`。Worker 校验输入格式，计算 `challenge = BASE64URL(SHA-256(verifier))`。按 [D1 参数绑定规则](https://developers.cloudflare.com/d1/worker-api/prepared-statements/) 依次绑定 `now`、`SHA-256(code)`、`challenge` 和同一个 `now`。

```sql
UPDATE auth_handoffs SET used_at = ?
WHERE code_hash = ? AND app_challenge = ?
  AND used_at IS NULL AND expires_at > ?
RETURNING user_id, reauth_session_hash;
```

错误 verifier 不消耗短码。过期、重放、校验错误或没有匹配行统一返回 400。仅成功更新的请求可以继续。

- 普通登录创建 `client=app` 的会话，返回 `{ token, expires_at, user }`。Token 只在响应体返回一次。
- 重新认证还需要原 App Bearer 会话，核对会话哈希和用户后才更新认证时间，返回 `{ reauthenticated: true }`。此分支不签发新会话。

**App 重新认证**

由已鉴权的 `POST /api/auth/reauth` 接收新的 `app_challenge`，签发 60 秒有效的一次性启动票据。服务端仅存票据哈希、原会话引用、challenge 和过期时间。系统浏览器凭票据启动流程，Worker 原子消费票据并绑定原会话。完成短码兑换后才更新认证时间。App 核对原用户 ID 后回到删除确认步骤。会话 Token 不进入 URL。启动票据按第 2.1 节的重新认证额度计数，Web 和 App 共用同一用户的限额。系统浏览器启动时从票据读取 challenge，不允许 URL 参数覆盖，也不重复扣减用户额度。

**鉴权与跨域**

- 计算 Token 哈希并查询 `sessions JOIN users`。Cookie 只匹配 `web`，Bearer 只匹配 `app`。同时携带两种会话凭据时拒绝，错误 Bearer 不回退到 Cookie。受保护操作缺少有效会话返回 401。
- App 退出时撤销当前会话并清除设备中的 Token。会话失效、退出或换号时停止在途的个人数据请求，清除对应缓存。

若 App 使用 WebView fetch 调用主站认证接口，设置 `credentials: "omit"`，只携带需要的 Bearer 头。允许的 Origin 限于已启用的原生平台（Android `https://localhost`、iOS `capacitor://localhost`）。生产环境不放行本地开发服务器。

按路由响应 OPTIONS，校验 Origin、方法和请求头。仅回显允许的 Origin，设置 `Vary: Origin`，允许必要的 GET、POST、DELETE 及 `Authorization, Content-Type`。删除接口的预检额外允许 `X-Expected-User-Id`。不开启 `Access-Control-Allow-Credentials`。CORS 不代替服务端鉴权。现有 [公开目录原生请求](../web/src/platform/catalog.ts) 保持独立。

### 2.5 原生工程与上架

#### App 回调与存储

1. 在 [startMobile](../web/src/platform/mobile.ts) 初始化阶段先注册 `App.addListener("appUrlOpen")`，再读取 `App.getLaunchUrl()`。两者共用一个处理函数，支持冷启动和重复事件。
2. 每次登录生成新的 32 字节随机 verifier，编码为 base64url。先将 verifier、流程用途和过期时间写入安全存储，再调用 `Browser.open()`。只允许一个待完成的流程。
3. 严格匹配 `net.gameidea.app://auth/callback` 的 scheme、host、路径，拒绝额外端口、用户信息、重复参数、未知目标和没有待处理流程的回调。按流程去重。尝试 `Browser.close()`，即使窗口已关闭也继续兑换。
4. 处理授权取消、主动关闭浏览器、进程被杀和超时。协调 `browserFinished` 与深链接事件，避免在回调尚未处理时删掉 verifier。流程结束后清理临时数据。深链接和日志中都不得包含会话 Token。
5. iOS 使用 Keychain，Android 使用 Keystore 保护存储密钥。不要把 Token 或 verifier 放入 localStorage 或未加密的 Preferences。按 [AGENTS.md](../AGENTS.md) 在新增或升级 npm 包前核对维护状态、弃用标记、Node.js 24 和 Capacitor 9 兼容性。

#### 原生配置

- iOS 在 [Info.plist](../ios/App/App/Info.plist) 的 `CFBundleURLTypes` 注册 `net.gameidea.app`。
- Android 在 [AndroidManifest.xml](../android/app/src/main/AndroidManifest.xml) 给 MainActivity 增加以下过滤器。

```xml
<intent-filter>
  <action android:name="android.intent.action.VIEW" />
  <category android:name="android.intent.category.DEFAULT" />
  <category android:name="android.intent.category.BROWSABLE" />
  <data android:scheme="net.gameidea.app" android:host="auth" android:path="/callback" />
</intent-filter>
```

自定义 scheme 可能被其他 App 注册。第二层 PKCE 防止只拿到短码的应用兑换会话，不能保证系统一定打开正确的应用。后续优先采用域名验证的 [Universal Links 和 Android App Links](https://www.rfc-editor.org/rfc/rfc8252.html#section-7.2)，只关联 App 交接路径，Google 回调仍由 Worker 处理。

**原生变更需要新安装包。** 按 [MOBILE.md](../MOBILE.md) 同步递增 `mobile.json` 的 `native`、Android `versionName`、iOS `MARKETING_VERSION` 和原生构建号。Capgo 热更新仅分发兼容的前端资源。旧版本、缺少插件或尚未开放的平台隐藏登录入口，也不请求认证接口。

#### 商店与 Apple 登录

- **Android**　按 [Google Play 账号删除要求](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en) 提供应用内删除路径和独立的网页申请入口。主站提供 `/delete-account`（第 2.3 节），标明应用名称、操作步骤、数据范围和保留期限，并提供无法登录时的人工申请渠道。卸载 App 后仍可通过网页完成申请。在 Play Console 的数据安全表单填写链接。
- **iOS**　[App Review Guidelines 4.8 和 5.1.1(v)](https://developer.apple.com/app-store/review/guidelines/) 要求适用第三方登录规则的应用提供符合隐私条件的等价登录选项，并在支持创建账号时提供应用内删除。本项目选用 Sign in with Apple，和 iOS Google 登录同时开放。保留匿名浏览。
- **Apple 身份验证**　优先使用 iOS 原生登录。Worker 校验 Apple 签名、签发方、受众、过期时间和 nonce，使用授权码换取令牌。若以后启用 Apple Web 登录，单独配置 Services ID 和回调。跨站 `form_post` 不会携带 Lax Cookie，需单独设计短时浏览器绑定、一次性 state 和回调测试。
- **Apple 撤销**　接入时单独迁移，按身份关联加密保存撤销所需的刷新令牌，密钥放 Worker Secret。删除前调用 Apple `/auth/revoke`，完成后清除凭据。撤销失败或缺少可用凭据时仍处理本站删除请求，按 [Apple TN3194](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple) 处理重试或指引用户手动撤销。不得把 Apple 令牌写入日志或公开备份。

先在 Android 验证登录和网页删除路径。iOS 上线时同时提供 Google 和 Apple 登录。实现时同步更新 [MOBILE.md](../MOBILE.md)，按原生兼容版本开放入口。

### 2.6 收藏与个人资料

**当前 Web 实现**　[0005_favorites.sql](../migrations/0005_favorites.sql) 通过用户 ID 和游戏编号关联收藏，账号删除时级联清理。公开目录不返回个人状态。未登录时右上角显示方形 Google 登录按钮，登录后显示圆形 Google 头像。悬停显示昵称、已验证邮箱或“已登录”。点击头像进入 `/?view=me`，可查看收藏、设置昵称和退出。

- [0006_session_avatar.sql](../migrations/0006_session_avatar.sql) 为会话新增可空的 `avatar_url`。Worker 只取验签通过的 ID Token 中的 `picture`，仅接受 Google 头像域名的 HTTPS 地址。退出或清理会话时一并删除。浏览器请求图片时不发送来源信息。旧会话、没有头像或图片加载失败时显示默认图标，重新登录后更新头像。
- 访客点击收藏会提交表单到 `POST /api/me/favorites/<游戏编号>/login`。主站只接受主站和两个指定备用站的表单来源，本地只接受开发来源。首页使用 `strict-origin`，以便浏览器提交可验证的 Origin，不传路径与搜索词。Worker 通过 303 跳转 Google，继续使用 `no-referrer`。待收藏编号仅存于本次授权流程。成功时一批写入会话和收藏，取消、失败或重复回调不添加收藏。
- 登录后通过 `GET /api/me/favorites` 获取编号列表，附带 `?offset=0` 等偏移量时按收藏时间倒序返回每页最多 12 款游戏。使用 `PUT` 或 `DELETE /api/me/favorites/<游戏编号>` 添加或移除，重复操作不会产生重复记录。
- `PUT /api/me/name` 接收可清空的昵称，最长 30 个 UTF-16 代码单元。设置后 `/api/auth/me` 的用户对象包含可选的 `name`。昵称不改变 Google 身份映射。个人数据按用户隔离缓存，写操作要求同源和匹配的 `X-Expected-User-Id`，避免旧标签页误改已切换的账号。

**后续计划**
- 设备管理、主动绑定多个身份和已验证的 HTTPS 深链接按需安排。任何新增身份都不得仅凭相同邮箱自动绑定。

### 2.7 二期验收

在一期回归测试基础上，按实际启用的功能验收。接口和会话测试以二期新增的字段、路径及期限为准。

- [ ] 迁移前创建的账号和会话仍可使用，原登录时间未被重置。过期会话、注销记录和已删除账号在升级或恢复后不能重新生效。
- [ ] 模拟 24 小时续期、Web Cookie 同步、空闲与绝对到期。普通续期不能刷新 5 分钟身份验证窗口。
- [ ] `/api/auth/me` 在匿名及失效时三个字段均为 `null`，登录后返回毫秒时间，认证窗口到期但会话有效时仅 `reauth_until` 变为 `null`。
- [ ] 从 `/delete-account` 发起普通登录、取消或重新认证后均返回该页。只有同账号重新认证成功、意图和认证窗口均有效时才恢复确认。刷新、重复回跳、缺失意图或存储不可用时不自动打开。
- [ ] A 取消后登录 B 不恢复 A 的删除确认。A 打开确认面板后另一标签页切换到 B，旧面板提交返回 409，两个账号都保留。缺少目标 ID 返回 400。App 删除预检允许 `X-Expected-User-Id`。
- [ ] 重新认证换号、取消、退出后回调均不能删除账号。验证外键级联、全部设备下线、定时清理及恢复后的会话失效。
- [ ] `/delete-account?x=1#test` 只保留 `/delete-account`。重新认证成功时只发送 `#auth=reauth-ok`，取消和失败使用原有片段并清除删除意图。删除和重新认证限额分别生效，超限不执行删除。
- [ ] 主站与本地的两种删除页路径均支持 GET 和 HEAD，返回 200 且无跳转。未知页面与 `/delete-account/other` 仍返回 404，`/api/*` 和目录接口不返回首页 HTML。
- [ ] 主站直接打开或刷新 `/delete-account` 和 `/delete-account/` 均停留在删除页。禁用自动跟随重定向，确认两种路径在 workers.dev 返回 302 和 `Cache-Control: no-store`，在 Render 返回 301，Location 均为 `https://www.gameidea.net/delete-account`。
- [ ] 验证删除页登录往返、未登录时支持邮箱和处理时限可见，并用模拟申请确认核验不足时暂停删除。
- [ ] 用专用测试账号验证主站登录、刷新、退出、重新认证和删除。删除后各设备 `/api/auth/me` 的三个字段均为 `null`。不使用真实用户账号做删除测试。
- [ ] Cookie 和 Bearer 不混用。验证短码过期、错误 verifier 后正确兑换、并发兑换、重放、重新认证票据与原会话绑定及 CORS 预检。
- [ ] Android、iOS 分别实测正常返回、主动取消、进程被杀后冷启动、重复回调、浏览器关闭失败、凭据持久化、退出和删除。
- [ ] Android 卸载后仍可从网页申请删除。iOS 验证 Apple 隐藏邮箱、撤销成功及失败处理。
- [ ] 收藏可跨设备同步，切换账号看不到前一用户的数据。缺少名称或头像时仍能登录、退出和删除账号。
