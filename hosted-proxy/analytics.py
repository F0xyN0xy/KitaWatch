"""Privacy-conscious request telemetry for the KitaWatch gateway.

Only first-party gateway metadata is recorded. Never persist request paths,
query strings, signed playback tokens, upstream URLs, referers, IP addresses,
cookies, authorization headers, or response bodies.
"""
from __future__ import annotations

import asyncio
import os
import time
import uuid
from urllib.parse import urlsplit

import httpx

_SUPABASE_TIMEOUT = httpx.Timeout(2.5, connect=1.0)


def _client_type(origin: str) -> str:
    if not origin:
        return "unknown"
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return "unknown"

    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    if scheme == "tauri" or host in {"tauri.localhost", "localhost", "127.0.0.1"}:
        return "desktop"
    if host in {"kitawatch.foxynoxy.de", "kitawatch.free.nf"}:
        return "web"
    return "unknown"


def _event_endpoint(path: str) -> str:
    if path.startswith("/playback/") and path != "/playback/status":
        return "playback"
    if path in {"/", "/health", "/ready"}:
        return path.strip("/") or "root"
    return "other"


def _analytics_config() -> tuple[str, str] | None:
    base_url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not base_url or not service_key:
        return None
    try:
        parsed = urlsplit(base_url)
    except ValueError:
        return None
    if parsed.scheme != "https" or not parsed.netloc:
        return None
    return base_url, service_key


async def _write_event(event: dict) -> None:
    config = _analytics_config()
    if config is None:
        return
    base_url, service_key = config
    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
        "Prefer": "return=minimal",
    }
    try:
        async with httpx.AsyncClient(timeout=_SUPABASE_TIMEOUT) as client:
            response = await client.post(
                f"{base_url}/rest/v1/playback_gateway_events",
                headers=headers,
                json=event,
            )
            response.raise_for_status()
    except Exception:
        # Analytics must never break playback. Avoid logging request data or keys.
        return


class RequestAnalyticsMiddleware:
    """Record every completed HTTP request using metadata only."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        started = time.perf_counter()
        status_code = 500
        error_code = None
        upstream_status = None
        headers = {
            key.lower(): value
            for key, value in scope.get("headers", [])
        }
        origin = headers.get(b"origin", b"").decode("latin-1", errors="ignore")
        path = scope.get("path", "")
        endpoint = _event_endpoint(path)
        request_id = str(uuid.uuid4())

        async def capture_response(message):
            nonlocal status_code, error_code, upstream_status
            if message.get("type") == "http.response.start":
                status_code = int(message.get("status", 500))
                response_headers = {
                    key.lower(): value
                    for key, value in message.get("headers", [])
                }
                raw_error = response_headers.get(b"x-kitawatch-playback-error", b"")
                error_code = raw_error.decode("latin-1", errors="ignore")[:80] or None
                raw_upstream = response_headers.get(b"x-kitawatch-upstream-status", b"")
                try:
                    upstream_status = int(raw_upstream) if raw_upstream else None
                except ValueError:
                    upstream_status = None
            await send(message)

        try:
            await self.app(scope, receive, capture_response)
        finally:
            duration_ms = max(0, round((time.perf_counter() - started) * 1000))
            event = {
                "request_id": request_id,
                "method": str(scope.get("method", "GET"))[:10],
                "endpoint": endpoint,
                "client_type": _client_type(origin),
                "http_status": status_code,
                "upstream_status": upstream_status,
                "error_code": error_code,
                "duration_ms": duration_ms,
            }
            # Fire-and-forget: analytics outages must not affect playback latency.
            asyncio.create_task(_write_event(event))
