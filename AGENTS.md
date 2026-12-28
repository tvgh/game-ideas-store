# 游戏点子项目指引

## 发布

- 收到生产部署任务时，先读 [DEPLOY.md](DEPLOY.md)。默认目标是 `tvgh/game-ideas-store` 的 `main`，同时发布 Cloudflare Worker 和 Render 静态站 `ke-wan-ji`。两个入口共用 Cloudflare D1。
- 有新代码时推送目标提交到 `main`，已有目标提交时检查对应的 CI，按需手动触发一次。仅修改文档和旧版 JSON 数据时跳过构建，不要补触发。仅做本地修改或验证时无需触发部署。
- 以 [.github/workflows/ci.yml](.github/workflows/ci.yml) 为准。检查目标 SHA 的运行结果，并验证主域名、Worker 域名和 Render 首页版本及读取接口。报告提交、运行链接和验收结果。
- `npm run deploy` 只更新 Cloudflare。日常双平台发布无需手动部署、执行远程迁移、上传写入密钥或重建服务。涉及迁移或 `render.yaml` 变更时，遵循部署文档中的额外步骤。
- 保留旧 Render 服务 `game-ideas-store` 给旧调用方。不要把它的 `ideas.json` 当作生产 D1，也不要向 Render 静态站发送写入密钥。
- 仅改动 `**/*.md`、`docs/**`、根目录 `ideas.json` 或 `ideas-*.json` 时跳过 CI。前端改动在双站验证后自动热更新，后端改动只发布网站。临时原生打包用手动工作流，仅在明确要求正式版本发布时创建版本标签，见 [MOBILE.md](MOBILE.md)。

## 查导入日志

- 用户说“查导入日志”或提出类似请求时，直接在仓库根目录运行 `npm run logs:imports`，默认查最近 24 小时，无需再次确认。用户指定时长时按要求查询，例如 `npm run logs:imports -- 48` 查最近 48 小时，脚本支持 1 至 168 个整小时。
- [查询脚本](scripts/import-logs.mjs) 复用本机 `cf` 的登录状态，通过 `cf o11y telemetry query` 只读查询线上 Worker `ke-wan-ji` 的 `save_batch` 事件。无需打开网站、使用写入密钥或触发部署。
- 报告查询范围，按北京时间倒序列出每批时间、提交条数、成功新增条数和重复忽略条数，并汇总批次和各项条数。结果被截断时注明合计仅覆盖返回的批次。区分“未查到日志”和“查询失败”，不要将缺少日志解读为没有导入。

## 开发

- 使用 Node.js 24 和 npm。新增或升级 npm 包前，先检查目标版本的维护状态、弃用标记和运行环境要求。Python 包管理使用 `uv`。
- 本地运行、D1 备份和恢复见 [CLOUDFLARE.md](CLOUDFLARE.md)。不得将令牌、部署钩子 URL、密钥文件内容写进仓库、构建产物或日志。
