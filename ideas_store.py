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
from typing import Dict, List, Any, Optional, Set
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

CONTENTS_INLINE_LIMIT = 1_048_576  # GitHub Contents API default body limit
SHARD_MAX_BYTES = 50 * 1024 * 1024
GITHUB_MAX_BYTES = 100 * 1024 * 1024
GITHUB_TIMEOUT_SECONDS = 120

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

def _now() -> str:
    return datetime.now(timezone.utc).isoformat()

def _is_not_found(error: Exception) -> bool:
    return "failed (404)" in str(error)

def _shard_path(index: int) -> str:
    if index <= 1:
        return GITHUB_PATH
    path = Path(GITHUB_PATH)
    suffix = path.suffix or ".json"
    return f"{path.stem}-{index:04d}{suffix}"

def _shard_index(path: str) -> int:
    if path == GITHUB_PATH:
        return 1
    stem = Path(GITHUB_PATH).stem
    name = Path(path).stem
    prefix = f"{stem}-"
    if not name.startswith(prefix):
        raise RuntimeError(f"Unexpected shard path: {path}")
    return int(name[len(prefix):])

def _postids(ideas: List[Dict[str, Any]]) -> Set[Any]:
    return {idea.get("postid") for idea in ideas if idea.get("postid") is not None}

def _newer(current: Optional[str], candidate: Optional[str]) -> Optional[str]:
    if not candidate:
        return current
    if not current or candidate > current:
        return candidate
    return current

def _serialize_shard(
    ideas: List[Dict[str, Any]],
    last_generated_at: Optional[str],
    last_updated: Optional[str],
) -> str:
    payload = {
        "ideas": ideas,
        "last_generated_at": last_generated_at,
        "last_updated": last_updated,
        "total_count": len(ideas),
    }
    return json.dumps(payload, ensure_ascii=False, indent=2)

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
        with urlopen(req, timeout=GITHUB_TIMEOUT_SECONDS) as resp:
            return json.loads(resp.read().decode())
    except HTTPError as e:
        err_body = e.read().decode(errors="replace")
        raise RuntimeError(f"GitHub API {method} {path} failed ({e.code}): {err_body}") from e
    except URLError as e:
        raise RuntimeError(f"GitHub network error: {e}") from e

def _decode_github_bytes(info: Dict[str, Any], source: str) -> bytes:
    encoding = info.get("encoding")
    content = info.get("content") or ""
    if encoding != "base64" or not str(content).strip():
        raise RuntimeError(f"GitHub {source} content missing")
    return base64.b64decode(content)

def _github_file_bytes(info: Dict[str, Any]) -> bytes:
    size = int(info.get("size") or 0)
    sha = info.get("sha")
    encoding = info.get("encoding")
    content = info.get("content") or ""
    needs_blob = size > CONTENTS_INLINE_LIMIT or encoding == "none" or not str(content).strip()
    if size > GITHUB_MAX_BYTES:
        raise RuntimeError(f"GitHub file exceeds {GITHUB_MAX_BYTES} bytes")
    if needs_blob:
        if not sha:
            raise RuntimeError("GitHub file sha missing for blob read")
        blob = _github_request("GET", f"/git/blobs/{sha}")
        return _decode_github_bytes(blob, "blob")
    return _decode_github_bytes(info, "contents")

def _read_shard(path: str) -> Optional[Dict[str, Any]]:
    try:
        info = _github_request("GET", f"/contents/{path}?ref={GITHUB_BRANCH}")
    except RuntimeError as e:
        if _is_not_found(e):
            return None
        raise
    raw = _github_file_bytes(info)
    data = json.loads(raw.decode("utf-8"))
    data.setdefault("ideas", [])
    data.setdefault("last_generated_at", None)
    data.setdefault("last_updated", None)
    data["total_count"] = len(data["ideas"])
    data["_github_sha"] = info.get("sha")
    data["_github_size"] = int(info.get("size") or len(raw))
    data["_path"] = path
    return data

def _discover_shards() -> List[Dict[str, Any]]:
    shards: List[Dict[str, Any]] = []
    index = 1
    while True:
        shard = _read_shard(_shard_path(index))
        if shard is None:
            break
        shards.append(shard)
        index += 1
    return shards

def _merge_shards(shards: List[Dict[str, Any]]) -> Dict[str, Any]:
    store = _empty_store()
    seen: Set[Any] = set()
    for shard in shards:
        store["last_generated_at"] = _newer(store.get("last_generated_at"), shard.get("last_generated_at"))
        store["last_updated"] = _newer(store.get("last_updated"), shard.get("last_updated"))
        for idea in shard.get("ideas", []):
            postid = idea.get("postid")
            if postid is not None and postid in seen:
                continue
            store["ideas"].append(idea)
            if postid is not None:
                seen.add(postid)
    store["ideas"].sort(key=lambda item: item.get("posted_at") or "", reverse=True)
    store["total_count"] = len(store["ideas"])
    return store

def _attach_shard_state(store: Dict[str, Any], shards: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not shards:
        store["_active_path"] = _shard_path(1)
        store["_github_sha"] = None
        store["_frozen_ids"] = set()
        store["_active_ids"] = set()
        return store

    last = shards[-1]
    last_size = int(last.get("_github_size") or 0)
    if last_size > SHARD_MAX_BYTES:
        store["_active_path"] = _shard_path(_shard_index(last["_path"]) + 1)
        store["_github_sha"] = None
        store["_frozen_ids"] = _postids(store["ideas"])
        store["_active_ids"] = set()
        return store

    frozen_ids: Set[Any] = set()
    for shard in shards[:-1]:
        frozen_ids.update(_postids(shard.get("ideas", [])))
    store["_active_path"] = last["_path"]
    store["_github_sha"] = last.get("_github_sha")
    store["_frozen_ids"] = frozen_ids
    store["_active_ids"] = _postids(last.get("ideas", []))
    return store

def _github_load() -> Dict[str, Any]:
    if not GITHUB_TOKEN:
        raise RuntimeError("GITHUB_TOKEN is required for STORE_BACKEND=github")
    shards = _discover_shards()
    store = _merge_shards(shards)
    return _attach_shard_state(store, shards)

def _active_ideas(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    frozen_ids = data.get("_frozen_ids") or set()
    return [
        idea for idea in data.get("ideas", [])
        if idea.get("postid") is None or idea.get("postid") not in frozen_ids
    ]

def _new_ideas(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    frozen_ids = data.get("_frozen_ids") or set()
    active_ids = data.get("_active_ids") or set()
    known = set(frozen_ids) | set(active_ids)
    return [
        idea for idea in data.get("ideas", [])
        if idea.get("postid") is not None and idea.get("postid") not in known
    ]

def _put_shard(path: str, content: str, sha: Optional[str], total_count: int, last_updated: str) -> str:
    raw = content.encode("utf-8")
    if len(raw) > GITHUB_MAX_BYTES:
        raise RuntimeError(f"{path} exceeds GitHub's {GITHUB_MAX_BYTES} byte file limit")
    payload = {
        "message": f"Update {path} ({total_count} ideas) at {last_updated} [skip ci]",
        "content": base64.b64encode(raw).decode(),
        "branch": GITHUB_BRANCH
    }
    if sha:
        payload["sha"] = sha
    result = _github_request("PUT", f"/contents/{path}", payload)
    if "content" in result and "sha" in result["content"]:
        return result["content"]["sha"]
    return sha or ""

def _github_save(data: Dict[str, Any]) -> None:
    if not GITHUB_TOKEN:
        raise RuntimeError("GITHUB_TOKEN is required for STORE_BACKEND=github")

    last_updated = data.get("last_updated") or _now()
    last_generated_at = data.get("last_generated_at")
    total_count = len(data.get("ideas", []))
    active_path = data.get("_active_path") or GITHUB_PATH
    active_sha = data.get("_github_sha")
    active_ideas = _active_ideas(data)
    content = _serialize_shard(active_ideas, last_generated_at, last_updated)
    content_size = len(content.encode("utf-8"))

    if content_size <= SHARD_MAX_BYTES or not active_sha:
        if not active_sha and not active_ideas:
            return
        new_sha = _put_shard(active_path, content, active_sha, total_count, last_updated)
        data["_active_path"] = active_path
        data["_github_sha"] = new_sha
        data["_active_ids"] = _postids(active_ideas)
        return

    new_ideas = _new_ideas(data)
    if not new_ideas:
        new_sha = _put_shard(active_path, content, active_sha, total_count, last_updated)
        data["_github_sha"] = new_sha
        return

    next_path = _shard_path(_shard_index(active_path) + 1)
    next_content = _serialize_shard(new_ideas, last_generated_at, last_updated)
    new_sha = _put_shard(next_path, next_content, None, total_count, last_updated)
    frozen_ids = set(data.get("_frozen_ids") or set())
    frozen_ids.update(data.get("_active_ids") or set())
    data["_frozen_ids"] = frozen_ids
    data["_active_path"] = next_path
    data["_github_sha"] = new_sha
    data["_active_ids"] = _postids(new_ideas)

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
    data["last_updated"] = _now()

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

    active_path = store.get("_active_path", GITHUB_PATH)
    return {
        "status": "ok",
        "backend": STORE_BACKEND,
        "added": len(added),
        "skipped": skipped,
        "total": store["total_count"],
        "added_postids": added,
        "last_updated": store["last_updated"],
        "store_path": str(path) if STORE_BACKEND != "github" else f"github:{GITHUB_OWNER}/{GITHUB_REPO}/{active_path}"
    }

if __name__ == "__main__":
    print("Backend:", STORE_BACKEND)
    print(load_store())
