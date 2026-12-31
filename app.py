"""
Service interface for incrementally saving game ideas JSON to local file.
Run with: uvicorn app:app --reload --host 0.0.0.0 --port 8000
"""

from fastapi import FastAPI, HTTPException, Body, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from typing import Annotated, List, Optional, Dict, Any
from pathlib import Path
from urllib.parse import urlparse
import urllib.error
import urllib.request
import uvicorn

from ideas_store import save_incremental, load_store, DEFAULT_STORE_PATH

GALLERY_PATH = Path(__file__).resolve().parent / "static" / "gallery.html"
MEDIA_HOSTS = {"video.twimg.com", "pbs.twimg.com"}

app = FastAPI(
    title="Game Ideas Incremental Store",
    description="POST the scheduled task JSON to /save to incrementally merge ideas into ideas.json",
    version="1.0.0"
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class Idea(BaseModel):
    postid: int
    title: str
    game_type: Optional[str] = None
    who: str
    llm: str
    models: List[str]
    tools: List[str]
    platform: str
    source_lang: Optional[str] = None
    evidence: Optional[str] = None
    highlight: str
    hype_note: Optional[str] = None
    post_url: str
    play_url: Optional[str] = None
    media_url: Optional[str] = None
    repo_url: Optional[str] = None
    prompt: Optional[str] = ""
    posted_at: str
    class Config:
        extra = "allow"

class Payload(BaseModel):
    generated_at: Optional[str] = None
    window: Optional[str] = None
    ideas: List[Dict[str, Any]] = Field(..., description="List of idea objects")

def gallery_html() -> HTMLResponse:
    return HTMLResponse(GALLERY_PATH.read_text(encoding="utf-8"))

@app.get("/", response_class=HTMLResponse, include_in_schema=False)
@app.get("/web", response_class=HTMLResponse, include_in_schema=False)
@app.get("/web/", response_class=HTMLResponse, include_in_schema=False)
async def gallery_page():
    return gallery_html()

@app.get("/api/media", include_in_schema=False)
async def proxy_media(u: str, request: Request):
    parsed = urlparse(u)
    if parsed.scheme != "https" or parsed.hostname not in MEDIA_HOSTS:
        raise HTTPException(status_code=400, detail="host not allowed")
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "*/*",
        "Referer": "https://x.com/",
    }
    range_header = request.headers.get("range")
    if range_header:
        headers["Range"] = range_header
    req = urllib.request.Request(u, headers=headers)
    try:
        upstream = urllib.request.urlopen(req, timeout=30)
    except urllib.error.HTTPError as exc:
        upstream = exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"media fetch failed: {exc}") from exc

    out = {}
    for name in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
        value = upstream.headers.get(name)
        if value:
            out[name] = value
    out["Cache-Control"] = "public, max-age=86400"

    def chunks():
        try:
            while True:
                block = upstream.read(64 * 1024)
                if not block:
                    break
                yield block
        finally:
            upstream.close()

    status = getattr(upstream, "status", None) or getattr(upstream, "code", 200)
    return StreamingResponse(chunks(), status_code=status, headers=out)

@app.post("/save", summary="Incrementally save ideas JSON")
async def save_ideas(payload: Dict[str, Any] = Body(...)):
    try:
        result = save_incremental(payload)
        return JSONResponse(content=result)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Save failed: {e}")

@app.get("/stats", summary="Get current store stats")
async def get_stats():
    store = load_store(refresh=True)
    return {
        "total_ideas": store["total_count"],
        "last_generated_at": store.get("last_generated_at"),
        "last_updated": store.get("last_updated"),
        "store_path": str(DEFAULT_STORE_PATH)
    }

@app.get("/ideas", summary="Get all stored ideas")
async def get_ideas(
    limit: int = 50, offset: int = 0, game_type: Annotated[Optional[List[str]], Query()] = None
):
    store = load_store(refresh=True)
    ideas = store["ideas"]
    types = {value.strip().lower() for value in game_type or [] if value.strip()}
    if types:
        ideas = [
            idea for idea in ideas
            if isinstance(idea.get("game_type"), str) and idea["game_type"].strip().lower() in types
        ]
    return {
        "total": store["total_count"],
        "offset": offset,
        "limit": limit,
        "ideas": ideas[offset:offset + limit]
    }

if __name__ == "__main__":
    import os
    port = int(os.environ.get("PORT", 8000))
    uvicorn.run(app, host="0.0.0.0", port=port)
