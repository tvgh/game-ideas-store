import base64
import json
import unittest
from typing import Any, Dict, Optional
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

import ideas_store


CONTENTS_INLINE_LIMIT = 1_048_576


def idea(postid: int, posted_at: str = "2026-01-01T00:00:00Z") -> Dict[str, Any]:
    return {"postid": postid, "title": f"idea-{postid}", "posted_at": posted_at}


def store_payload(ideas, last_updated="2026-01-01T00:00:00+00:00") -> Dict[str, Any]:
    return {
        "ideas": ideas,
        "last_generated_at": None,
        "last_updated": last_updated,
        "total_count": len(ideas),
    }


class FakeGitHub:
    def __init__(self) -> None:
        self.files: Dict[str, Dict[str, Any]] = {}
        self.calls = []
        self._sha = 0

    def put_file(self, path: str, payload: Dict[str, Any], size: Optional[int] = None) -> None:
        raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        self._sha += 1
        self.files[path] = {
            "raw": raw,
            "sha": f"sha-{self._sha}",
            "size": size if size is not None else len(raw),
        }

    def __call__(self, method: str, path: str, data: Optional[dict] = None) -> dict:
        self.calls.append((method, path, data))
        parsed = urlparse(path)
        route = parsed.path

        if method == "GET" and route.startswith("/contents/"):
            file_path = route[len("/contents/") :]
            query = parse_qs(parsed.query)
            if query.get("ref") != [ideas_store.GITHUB_BRANCH]:
                raise RuntimeError(f"GitHub API {method} {path} failed (404): missing ref")
            record = self.files.get(file_path)
            if record is None:
                raise RuntimeError(f"GitHub API {method} {path} failed (404): Not Found")
            if record["size"] > CONTENTS_INLINE_LIMIT:
                return {
                    "sha": record["sha"],
                    "size": record["size"],
                    "encoding": "none",
                    "content": "",
                }
            return {
                "sha": record["sha"],
                "size": record["size"],
                "encoding": "base64",
                "content": base64.b64encode(record["raw"]).decode("ascii"),
            }

        if method == "GET" and route.startswith("/git/blobs/"):
            sha = route[len("/git/blobs/") :]
            for record in self.files.values():
                if record["sha"] == sha:
                    return {
                        "sha": sha,
                        "size": record["size"],
                        "encoding": "base64",
                        "content": base64.b64encode(record["raw"]).decode("ascii"),
                    }
            raise RuntimeError(f"GitHub API {method} {path} failed (404): Not Found")

        if method == "PUT" and route.startswith("/contents/"):
            file_path = route[len("/contents/") :]
            raw = base64.b64decode(data["content"])
            existing = self.files.get(file_path)
            if existing and data.get("sha") != existing["sha"]:
                raise RuntimeError(f"GitHub API {method} {path} failed (409): sha mismatch")
            if existing is None and data.get("sha"):
                raise RuntimeError(f"GitHub API {method} {path} failed (422): sha provided for new file")
            self._sha += 1
            sha = f"sha-{self._sha}"
            self.files[file_path] = {"raw": raw, "sha": sha, "size": len(raw)}
            return {"content": {"sha": sha, "path": file_path}}

        raise RuntimeError(f"unexpected GitHub call {method} {path}")

    def put_paths(self):
        return [urlparse(path).path[len("/contents/") :] for method, path, _ in self.calls if method == "PUT"]

    def blob_gets(self):
        return [path for method, path, _ in self.calls if method == "GET" and path.startswith("/git/blobs/")]


class IdeasStoreGitHubTests(unittest.TestCase):
    def setUp(self) -> None:
        self.github = FakeGitHub()
        self.patches = [
            patch.object(ideas_store, "GITHUB_TOKEN", "test-token"),
            patch.object(ideas_store, "STORE_BACKEND", "github"),
            patch.object(ideas_store, "_github_request", self.github),
            patch.object(ideas_store, "_cache", None),
        ]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)

    def test_small_file_reads_contents_without_blob(self) -> None:
        self.github.put_file("ideas.json", store_payload([idea(1)]))

        store = ideas_store._github_load()

        self.assertEqual([item["postid"] for item in store["ideas"]], [1])
        self.assertEqual(store["_github_sha"], self.github.files["ideas.json"]["sha"])
        self.assertEqual(self.github.blob_gets(), [])

    def test_large_file_reads_git_blob(self) -> None:
        payload = store_payload([idea(7), idea(3)])
        self.github.put_file("ideas.json", payload, size=CONTENTS_INLINE_LIMIT + 1)

        store = ideas_store._github_load()

        self.assertEqual(sorted(item["postid"] for item in store["ideas"]), [3, 7])
        self.assertEqual(store["_github_sha"], self.github.files["ideas.json"]["sha"])
        self.assertEqual(self.github.blob_gets(), [f"/git/blobs/{self.github.files['ideas.json']['sha']}"])

    def test_missing_first_shard_returns_empty_store(self) -> None:
        store = ideas_store._github_load()

        self.assertEqual(store["ideas"], [])
        self.assertEqual(store["total_count"], 0)

    def test_blob_without_content_raises(self) -> None:
        self.github.put_file("ideas.json", store_payload([idea(1)]), size=CONTENTS_INLINE_LIMIT + 1)

        def broken(method: str, path: str, data: Optional[dict] = None) -> dict:
            result = self.github(method, path, data)
            if method == "GET" and path.startswith("/git/blobs/"):
                return {"sha": result["sha"], "size": result["size"], "encoding": "none", "content": ""}
            return result

        with patch.object(ideas_store, "_github_request", broken):
            with self.assertRaises(RuntimeError):
                ideas_store._github_load()

    def test_loads_and_deduplicates_multiple_shards(self) -> None:
        self.github.put_file("ideas.json", store_payload([idea(1), idea(2)]))
        self.github.put_file("ideas-0002.json", store_payload([idea(2), idea(3)]))

        store = ideas_store._github_load()

        self.assertEqual(sorted(item["postid"] for item in store["ideas"]), [1, 2, 3])
        self.assertEqual(store["total_count"], 3)

    def test_save_updates_active_shard_when_under_limit(self) -> None:
        self.github.put_file("ideas.json", store_payload([idea(1)]))
        store = ideas_store._github_load()
        store["ideas"].append(idea(2, "2026-01-02T00:00:00Z"))

        ideas_store._github_save(store)

        saved = json.loads(self.github.files["ideas.json"]["raw"])
        self.assertEqual(sorted(item["postid"] for item in saved["ideas"]), [1, 2])
        self.assertNotIn("ideas-0002.json", self.github.files)
        self.assertEqual(self.github.put_paths(), ["ideas.json"])

    def test_save_rotates_to_new_shard_when_limit_exceeded(self) -> None:
        self.github.put_file("ideas.json", store_payload([idea(1)]))
        store = ideas_store._github_load()
        store["ideas"].append(idea(2, "2026-01-02T00:00:00Z"))
        original = self.github.files["ideas.json"]["raw"]

        with patch.object(ideas_store, "SHARD_MAX_BYTES", 250):
            ideas_store._github_save(store)

        self.assertEqual(self.github.files["ideas.json"]["raw"], original)
        self.assertIn("ideas-0002.json", self.github.files)
        rotated = json.loads(self.github.files["ideas-0002.json"]["raw"])
        self.assertEqual([item["postid"] for item in rotated["ideas"]], [2])
        self.assertEqual(self.github.put_paths(), ["ideas-0002.json"])

    def test_commit_message_includes_path_and_skip_ci(self) -> None:
        self.github.put_file("ideas.json", store_payload([idea(1)]))
        store = ideas_store._github_load()
        store["ideas"].append(idea(2))

        ideas_store._github_save(store)

        put = next(call for call in self.github.calls if call[0] == "PUT")
        self.assertIn("ideas.json", put[2]["message"])
        self.assertIn("[skip ci]", put[2]["message"])

    def test_incremental_save_preserves_game_type_and_legacy_entries(self) -> None:
        self.github.put_file("ideas.json", store_payload([idea(1)]))
        ideas_store.save_incremental({"ideas": [{**idea(2), "game_type": "模拟"}]})

        saved = {item["postid"]: item for item in ideas_store._github_load()["ideas"]}
        self.assertNotIn("game_type", saved[1])
        self.assertEqual(saved[2]["game_type"], "模拟")

    def test_incremental_save_deduplicates_across_shards(self) -> None:
        self.github.put_file("ideas.json", store_payload([idea(1)]))
        self.github.put_file("ideas-0002.json", store_payload([idea(2)]))

        result = ideas_store.save_incremental(
            {"generated_at": "2026-01-03T00:00:00Z", "ideas": [idea(2), idea(3, "2026-01-03T00:00:00Z")]}
        )

        self.assertEqual(result["added"], 1)
        self.assertEqual(result["skipped"], 1)
        self.assertEqual(result["total"], 3)
        saved = json.loads(self.github.files["ideas-0002.json"]["raw"])
        self.assertEqual(sorted(item["postid"] for item in saved["ideas"]), [2, 3])
        first = json.loads(self.github.files["ideas.json"]["raw"])
        self.assertEqual([item["postid"] for item in first["ideas"]], [1])


if __name__ == "__main__":
    unittest.main()
