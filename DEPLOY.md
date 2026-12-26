# 部署到 Render 免费实例 + 持久化存储

## 为什么需要特殊处理
Render 免费 Web Service 的文件系统是临时的：
- 服务休眠 / 重启 / 重新部署后，本地文件会丢失。

推荐使用 **GitHub 作为持久化后端**（免费、永久、已有仓库）。数据会自动提交到仓库的 `ideas.json`。

## 部署步骤

1. 打开 https://render.com 并用 GitHub 登录
2. New + → Web Service → 选择仓库 `tvgh/game-ideas-store`
3. 配置：
   - Build Command: `pip install -r requirements.txt`
   - Start Command: `uvicorn app:app --host 0.0.0.0 --port $PORT`
   - Instance Type: Free
4. **Environment Variables**（必须设置才能持久化）：

   | Key              | Value                          |
   |------------------|--------------------------------|
   | STORE_BACKEND    | github                         |
   | GITHUB_TOKEN     | ghp_...（见下方生成方式）      |
   | GITHUB_OWNER     | tvgh                           |
   | GITHUB_REPO      | game-ideas-store               |
   | GITHUB_PATH      | ideas.json                     |
   | GITHUB_BRANCH    | main                           |

5. Create Web Service

## 生成 GitHub Token
1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens
2. Generate new token
3. Repository access: 仅选择 `game-ideas-store`
4. Permissions: Contents → Read and write
5. 复制 token 填入 Render 的 `GITHUB_TOKEN`

（也可使用经典 Personal access token，勾选 `repo` 权限）

## 测试
```bash
curl https://你的域名.onrender.com/stats

curl -X POST https://你的域名.onrender.com/save \
  -H "Content-Type: application/json" \
  -d @sample.json
```

保存成功后，刷新仓库的 `ideas.json` 即可看到更新（每次保存会自动产生一次 commit）。

## 其他说明
- 默认 `STORE_BACKEND=local`（仅适合本地或付费持久磁盘）
- 进程内有内存缓存，重启后从 GitHub 重新加载
- 如需改用 Supabase / Neon 等数据库，可扩展 `ideas_store.py`
