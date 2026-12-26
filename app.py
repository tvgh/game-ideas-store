"""
Service interface for incrementally saving game ideas JSON to local file.
Run with: uvicorn app:app --reload --host 0.0.0.0 --port 8000
"""

from fastapi import FastAPI, HTTPException, Body
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any
import uvicorn

from ideas_store import save_incremental, load_store, DEFAULT_STORE_PATH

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
    who: str
    llm: str
    models: List[str]
    tools: List[str]
    platform: str
    source_lang: str
    evidence: str
    highlight: str
    hype_note: Optional[str] = None
    post_url: str
    play_url: Optional[str] = None
    media_url: Optional[str] = None
    repo_url: Optional[str] = None
    posted_at: str
    # extra fields allowed
    class Config:
        extra = "allow"

class Payload(BaseModel):
    generated_at: Optional[str] = None
    window: Optional[str] = None
    ideas: List[Dict[str, Any]] = Field(..., description="List of idea objects")

@app.post("/save", summary="Incrementally save ideas JSON")
async def save_ideas(payload: Dict[str, Any] = Body(...)):
    """
    Accepts the full JSON from the scheduled task and merges unique ideas
    (by postid) into the local ideas.json file.
    """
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
async def get_ideas(limit: int = 50, offset: int = 0):
    store = load_store(refresh=True)
    ideas = store["ideas"][offset:offset + limit]
    return {
        "total": store["total_count"],
        "offset": offset,
        "limit": limit,
        "ideas": ideas
    }

@app.get("/")
async def root():
    return {
        "service": "Game Ideas Incremental Store",
        "endpoints": {
            "POST /save": "Submit new batch JSON to merge",
            "GET /stats": "View store statistics",
            "GET /ideas": "List stored ideas (paginated)"
        },
        "store_file": str(DEFAULT_STORE_PATH)
    }

if __name__ == "__main__":
    import os
    port = int(os.environ.get("PORT", 8000))
    uvicorn.run(app, host="0.0.0.0", port=port)
