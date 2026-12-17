import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from analytics import RequestAnalyticsMiddleware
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


api = FastAPI(
    title="KitaWatch Playback Proxy",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

api.include_router(playback_router)


@api.get("/")
async def root():
    return {"service": "KitaWatch Playback Proxy", "status": "online"}


@api.get("/health")
async def health():
    # Liveness only. Render can restart an unhealthy process without requiring
    # playback secrets to be configured during the initial deployment.
    return {"status": "healthy"}


@api.get("/ready")
async def readiness():
    from gateway import _secret_is_configured, _allowed_hosts

    ready = _secret_is_configured() and bool(_allowed_hosts())
    return {
        "status": "ready" if ready else "configuration_required",
        "playback_enabled": ready,
    }


# Wrap the complete ASGI application so CORS headers are also present on
# framework-generated error responses, not only successful route responses.
app = CORSMiddleware(
    app=api,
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


class RedactPlaybackPathMiddleware:
    """Redact signed bearer tokens from Uvicorn access-log paths.

    The router has already matched and handled the original path by the time
    response.start is sent. Redacting the ASGI scope at that point prevents
    the server access logger from recording the signed token.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_redacted_path(message):
            if message.get("type") == "http.response.start":
                path = scope.get("path", "")
                if path.startswith("/playback/") and path != "/playback/status":
                    scope["path"] = "/playback/[redacted]"
            await send(message)

        await self.app(scope, receive, send_with_redacted_path)


# The analytics middleware records only a route category, never the raw path.
# Keep path redaction in place for Uvicorn's own access logs as well.
app = RequestAnalyticsMiddleware(RedactPlaybackPathMiddleware(app))
