"""
Incremental saver for game ideas JSON.
Merges new ideas into a local JSON file, deduplicating by postid.
"""

import json
import os
from datetime import datetime, timezone
from typing import Dict, List, Any, Optional
from pathlib import Path

DEFAULT_STORE_PATH = Path(os.environ.get("STORE_PATH", Path(__file__).parent / "ideas.json"))

def load_store(path: Path = DEFAULT_STORE_PATH) -> Dict[str, Any]:
    if not path.exists():
        return {
            "ideas": [],
            "last_generated_at": None,
            "last_updated": None,
            "total_count": 0
        }
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    # Ensure structure
    data.setdefault("ideas", [])
    data.setdefault("last_generated_at", None)
    data.setdefault("last_updated", None)
    data["total_count"] = len(data["ideas"])
    return data

def save_store(data: Dict[str, Any], path: Path = DEFAULT_STORE_PATH) -> None:
    data["total_count"] = len(data["ideas"])
    data["last_updated"] = datetime.now(timezone.utc).isoformat()
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

def save_incremental(new_data: Dict[str, Any], path: Path = DEFAULT_STORE_PATH) -> Dict[str, Any]:
    """
    Incrementally save new ideas into the store.
    
    Args:
        new_data: The JSON payload from the scheduled task, with keys
                  "generated_at", "window", "ideas" (list of idea dicts).
        path: Path to the local JSON file.
    
    Returns:
        Summary dict with counts.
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
        # Add source metadata
        idea_with_meta = idea.copy()
        idea_with_meta["_window"] = new_data.get("window")
        idea_with_meta["_generated_at"] = new_data.get("generated_at")
        store["ideas"].append(idea_with_meta)
        existing_ids.add(postid)
        added.append(postid)
    
    # Sort ideas by posted_at descending (newest first)
    def sort_key(idea):
        posted = idea.get("posted_at") or ""
        return posted
    
    store["ideas"].sort(key=sort_key, reverse=True)
    
    if new_data.get("generated_at"):
        store["last_generated_at"] = new_data["generated_at"]
    
    save_store(store, path)
    
    return {
        "status": "ok",
        "added": len(added),
        "skipped": skipped,
        "total": store["total_count"],
        "added_postids": added,
        "last_updated": store["last_updated"],
        "store_path": str(path)
    }

if __name__ == "__main__":
    # Quick test with sample
    sample = {
        "generated_at": "2026-12-26T01:12:00Z",
        "window": "过去约16小时",
        "ideas": []  # empty for demo
    }
    print(save_incremental(sample))
