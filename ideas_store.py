"""
Incremental saver for game ideas JSON.
Supports local file or GitHub-backed persistence (recommended for Render free tier).

Environment variables for GitHub mode:
  STORE_BACKEND=github
  GITHUB_TOKEN=ghp_... (repo scope or fine-grained with contents write)
  GITHUB_OWNER=tvgh
  GITHUB_REPO=game-ideas-store
  GITHUB_PATH=ideas.json
  GITHUB_BRANCH=main
"""

import json
import os
import base64
from datetime import datetime, timezone
from typing import Dict, List, Any, Optional
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
STORE_BACKEND = os.environ.get("STORE_BACKEND", "local").lower()  # local | github
DEFAULT_STORE_PATH = Path(os.environ.get("STORE_PATH", Path(__file__).parent / "ideas.json"))

GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")
GITHUB_OWNER = os.environ.get("GITHUB_OWNER", "tvgh")
GITHUB_REPO = os.environ.get("GITHUB_REPO", "game-ideas-store")
GITHUB_PATH = os.environ.get("GITHUB_PATH", "ideas.json")
GITHUB_BRANCH = os.environ.get("GITHUB_BRANCH", "main")

# In-memory cache (survives for the lifetime of the process)
_cache: Optional[Dict[str, Any]] = None

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _empty_store() -> Dict[str, Any]:
    return {
        "ideas": [],
        "last_generated_at": None,
        "last_updated": None,
        "total_count": 0
    }

def _github_request(method: str, path: str, data: Optional[dict] = None) -> dict:
    url = f"https://api.github.com/repos/{GITHUB_OWNER}/{GITHUB_REPO}{path}"
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {GITHUB_TOKEN}",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "game-ideas-store"
    }
    body = json.dumps(data).encode() if data is not None else None
    req = Request(url, data=body, headers=headers, method=method)
    try:
        with urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode())
    except HTTPError as e:
        err_body = e.read().decode(errors="replace")
        raise RuntimeError(f"GitHub API {method} {path} failed ({e.code}): {err_body}") from e
    except URLError as e:
        raise RuntimeError(f"GitHub network error: {e}") from e

def _github_load() -> Dict[str, Any]:
    if not GITHUB_TOKEN:
        raise RuntimeError("GITHUB_TOKEN is required for STORE_BACKEND=github")
    try:
        info = _github_request("GET", f"/contents/{GITHUB_PATH}?ref={GITHUB_BRANCH}")
        content_b64 = info.get("content", "")
        content = base64.b64decode(content_b64).decode("utf-8")
        data = json.loads(content)
        data.setdefault("ideas", [])
        data.setdefault("last_generated_at", None)
        data.setdefault("last_updated", None)
        data["total_count"] = len(data["ideas"])
        data["_github_sha"] = info.get("sha")  # keep for update
        return data
    except RuntimeError as e:
        if "404" in str(e):
            return _empty_store()
        raise

def _github_save(data: Dict[str, Any]) -> None:
    if not GITHUB_TOKEN:
        raise RuntimeError("GITHUB_TOKEN is required for STORE_BACKEND=github")
    # Strip internal fields before saving
    to_save = {k: v for k, v in data.items() if not k.startswith("_")}
    to_save["total_count"] = len(to_save.get("ideas", []))
    to_save["last_updated"] = datetime.now(timezone.utc).isoformat()
    content = json.dumps(to_save, ensure_ascii=False, indent=2)
    payload = {
        "message": f"Update ideas.json ({to_save['total_count']} ideas) at {to_save['last_updated']}",
        "content": base64.b64encode(content.encode("utf-8")).decode(),
        "branch": GITHUB_BRANCH
    }
    sha = data.get("_github_sha")
    if sha:
        payload["sha"] = sha
    result = _github_request("PUT", f"/contents/{GITHUB_PATH}", payload)
    # Update sha for next save
    if "content" in result and "sha" in result["content"]:
        data["_github_sha"] = result["content"]["sha"]

# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------
def load_store(path: Path = DEFAULT_STORE_PATH, refresh: bool = False) -> Dict[str, Any]:
    global _cache
    if _cache is not None and not refresh:
        return _cache

    if STORE_BACKEND == "github":
        store = _github_load()
    else:
        if not path.exists():
            store = _empty_store()
        else:
            with open(path, "r", encoding="utf-8") as f:
                store = json.load(f)
            store.setdefault("ideas", [])
            store.setdefault("last_generated_at", None)
            store.setdefault("last_updated", None)
            store["total_count"] = len(store["ideas"])

    _cache = store
    return store

def save_store(data: Dict[str, Any], path: Path = DEFAULT_STORE_PATH) -> None:
    global _cache
    data["total_count"] = len(data.get("ideas", []))
    data["last_updated"] = datetime.now(timezone.utc).isoformat()

    if STORE_BACKEND == "github":
        _github_save(data)
    else:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

    _cache = data

def save_incremental(new_data: Dict[str, Any], path: Path = DEFAULT_STORE_PATH) -> Dict[str, Any]:
    """
    Incrementally save new ideas into the store.
    Deduplicates by postid. Adds _window and _generated_at metadata.
    """
    if not isinstance(new_data, dict) or "ideas" not in new_data:
        raise ValueError("Invalid payload: must contain 'ideas' list")

    new_ideas: List[Dict] = new_data.get("ideas", [])
    if not isinstance(new_ideas, list):
        raise ValueError("'ideas' must be a list")

    store = load_store(path)
    existing_ids = {idea.get("postid") for idea in store["ideas"] if idea.get("postid") is not None}

    added = []
    skipped = 0
    for idea in new_ideas:
        postid = idea.get("postid")
        if postid is None:
            skipped += 1
            continue
        if postid in existing_ids:
            skipped += 1
            continue
        idea_with_meta = idea.copy()
        idea_with_meta["_window"] = new_data.get("window")
        idea_with_meta["_generated_at"] = new_data.get("generated_at")
        store["ideas"].append(idea_with_meta)
        existing_ids.add(postid)
        added.append(postid)

    # Sort newest first
    store["ideas"].sort(key=lambda i: i.get("posted_at") or "", reverse=True)

    if new_data.get("generated_at"):
        store["last_generated_at"] = new_data["generated_at"]

    save_store(store, path)

    return {
        "status": "ok",
        "backend": STORE_BACKEND,
        "added": len(added),
        "skipped": skipped,
        "total": store["total_count"],
        "added_postids": added,
        "last_updated": store["last_updated"],
        "store_path": str(path) if STORE_BACKEND != "github" else f"github:{GITHUB_OWNER}/{GITHUB_REPO}/{GITHUB_PATH}"
    }

if __name__ == "__main__":
    print("Backend:", STORE_BACKEND)
    print(load_store())
