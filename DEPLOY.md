# 一键部署到公网（推荐 Render 免费版）

## 步骤

1. 打开 https://render.com 并登录（可用 GitHub 登录）
2. 点击 **New +** → **Web Service**
3. 选择 **Connect a repository** → 找到并选择 `tvgh/game-ideas-store`
4. 配置：
   - **Name**: game-ideas-store（或任意）
   - **Region**: 任意
   - **Branch**: main
   - **Runtime**: Python 3
   - **Build Command**: `pip install -r requirements.txt`
   - **Start Command**: `uvicorn app:app --host 0.0.0.0 --port $PORT`
   - **Instance Type**: Free
5. 点击 **Create Web Service**

几分钟后会得到一个 `https://xxxx.onrender.com` 的公网地址。

## 测试

```bash
# 查看状态
curl https://你的域名.onrender.com/stats

# 提交新数据（用 sample.json）
curl -X POST https://你的域名.onrender.com/save \
  -H "Content-Type: application/json" \
  -d @sample.json
```

## 注意事项

- **免费版会休眠**：15 分钟无请求后休眠，第一次请求需等待 30-60 秒唤醒。
- **数据持久化**：免费版文件系统是临时的，服务重启/休眠后 `ideas.json` 会丢失。
  - 如需持久化：升级到付费实例并挂载 Persistent Disk，或把存储改为外部数据库 / Google Drive / GitHub 提交。
- CORS 已全开，可直接从前端调用。

仓库地址：https://github.com/tvgh/game-ideas-store
