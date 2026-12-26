# Game Ideas Incremental Store

## 一键部署到公网

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/tvgh/game-ideas-store)

点击上面按钮，登录/注册 Render 后确认即可。部署完成后在 Environment 中添加：

- `GITHUB_TOKEN` = 你的 GitHub Fine-grained Token（Contents: Read and write）

详见 [DEPLOY.md](DEPLOY.md)。

服务接口，用于把定时任务产出的 JSON 增量保存到本地 `ideas.json` 文件。

## 功能

- POST `/save`：接收定时任务的完整 JSON，按 `postid` 去重后增量写入本地文件。
- 新 idea 会附带 `_window` 和 `_generated_at` 元数据。
- ideas 按 `posted_at` 降序排列（最新在前）。
- GET `/stats`：查看当前存储统计。
- GET `/ideas`：分页获取已保存的 ideas。

## 本地运行

```bash
pip install -r requirements.txt
uvicorn app:app --reload --host 0.0.0.0 --port 8000
```

## 调用示例

```bash
curl -X POST http://localhost:8000/save \
  -H "Content-Type: application/json" \
  -d @sample.json
```

或者直接用 Python：

```python
from ideas_store import save_incremental
import json

with open("sample.json") as f:
    data = json.load(f)

result = save_incremental(data)
print(result)
```

## 文件说明

- `ideas.json`：持久化存储文件（自动创建）
- `ideas_store.py`：核心增量保存逻辑（可独立使用）
- `app.py`：FastAPI 服务接口
- `sample.json`：示例数据

存储路径默认为当前目录下的 `ideas.json`。

## Render 免费实例持久化（推荐）

设置环境变量：

```
STORE_BACKEND=github
GITHUB_TOKEN=ghp_...
GITHUB_OWNER=tvgh
GITHUB_REPO=game-ideas-store
```

数据会写入仓库的 `ideas.json`，重启/休眠不丢失。详见 [DEPLOY.md](DEPLOY.md)。

## 展示页

[web/](web/) 是「可玩集」前端源码：读取 `GET /ideas`，在卡片里播放 `media_url`，并用模型、工具、平台、语言做筛选。
