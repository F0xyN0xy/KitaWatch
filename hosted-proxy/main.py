import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from gateway import router as playback_router


def _allowed_origins() -> list[str]:
    defaults = [
        "https://kitawatch.free.nf",
        "https://kitawatch.foxynoxy.de",
        "http://localhost:1420",
        "http://127.0.0.1:1420",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
    ]
    extra = [
        value.strip().rstrip("/")
        for value in os.getenv("KITAWATCH_WEB_ORIGINS", "").split(",")
        if value.strip()
    ]
    # Exact origins only. Wildcards and credentialed CORS are deliberately not used.
    return list(dict.fromkeys(defaults + extra))


app = FastAPI(
    title="KitaWatch Playback Proxy",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    allow_credentials=False,
    allow_methods=["GET", "HEAD"],
    allow_headers=["Accept", "Range", "If-Range", "Origin"],
    expose_headers=[
        "Accept-Ranges",
        "Content-Length",
        "Content-Range",
        "ETag",
        "Last-Modified",
        "X-KitaWatch-Playback-Error",
        "X-KitaWatch-Upstream-Status",
    ],
)

app.include_router(playback_router)


@app.get("/")
async def root():
    return {"service": "KitaWatch Playback Proxy", "status": "online"}


@app.get("/health")
async def health():
    # Liveness only. Render can restart an unhealthy process without requiring
    # playback secrets to be configured during the initial deployment.
    return {"status": "healthy"}


@app.get("/ready")
async def readiness():
    from gateway import _secret_is_configured, _allowed_hosts

    ready = _secret_is_configured() and bool(_allowed_hosts())
    return {
        "status": "ready" if ready else "configuration_required",
        "playback_enabled": ready,
    }
