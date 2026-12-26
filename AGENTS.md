# 可玩集项目指引

## 发布

- 收到生产部署任务时，先读 [DEPLOY.md](DEPLOY.md)。默认目标是 `tvgh/game-ideas-store` 的 `main`，同时发布 Cloudflare Worker 和 Render 静态站 `ke-wan-ji`。两个入口共用 Cloudflare D1。
- 有新代码时推送目标提交到 `main`，已有目标提交时检查对应的 CI，按需手动触发一次。推送文档也会发布。仅做本地修改或验证时无需触发部署。
- 以 [.github/workflows/ci.yml](.github/workflows/ci.yml) 为准。检查目标 SHA 的运行结果，并验证主域名、Worker 域名和 Render 首页版本及读取接口。报告提交、运行链接和验收结果。
- `npm run deploy` 只更新 Cloudflare。日常双平台发布无需手动部署、执行远程迁移、上传写入密钥或重建服务。涉及迁移或 `render.yaml` 变更时，遵循部署文档中的额外步骤。
- 保留旧 Render 服务 `game-ideas-store` 给旧调用方。不要把它的 `ideas.json` 当作生产 D1，也不要向 Render 静态站发送写入密钥。

## 开发

- 使用 Node.js 24 和 npm。新增或升级 npm 包前，先检查目标版本的维护状态、弃用标记和运行环境要求。Python 包管理使用 `uv`。
- 本地运行、D1 备份和恢复见 [CLOUDFLARE.md](CLOUDFLARE.md)。不得将令牌、部署钩子 URL、密钥文件内容写进仓库、构建产物或日志。
