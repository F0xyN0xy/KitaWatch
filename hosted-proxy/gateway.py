"""Signed, allowlisted playback relay for HLS, media segments, and subtitles.

The client never supplies an upstream URL to this router. Every upstream
request is authorized by a short-lived HMAC token minted from a provider result.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import os
import re
import socket
import time
from typing import AsyncIterator
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response, StreamingResponse

router = APIRouter(tags=["playback-gateway"])

TOKEN_TTL_SECONDS = 60 * 60
MAX_TOKEN_TTL_SECONDS = 60 * 60 * 6
MAX_PLAYLIST_BYTES = 2 * 1024 * 1024
MAX_REDIRECTS = 3
UPSTREAM_TIMEOUT = httpx.Timeout(25.0, connect=7.0, read=20.0)
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)
_UPSTREAM_LIMIT = asyncio.Semaphore(32)
_URI_ATTRIBUTE = re.compile(r'(?P<prefix>\bURI\s*=\s*)(?P<quote>")(?P<uri>.*?)(?P=quote)', re.IGNORECASE)


class GatewayError(ValueError):
    """A playback request failed a specific gateway validation stage."""

    def __init__(self, message: str, code: str = "gateway-policy") -> None:
        super().__init__(message)
        self.code = code


def _allowed_hosts() -> tuple[str, ...]:
    raw = os.getenv("PLAYBACK_ALLOWED_HOSTS", "")
    return tuple(
        host.strip().lower().lstrip(".").rstrip(".")
        for host in raw.split(",")
        if host.strip()
    )


def _secret() -> bytes:
    value = os.getenv("PLAYBACK_SIGNING_SECRET", "")
    if len(value) < 32:
        raise GatewayError("Playback signing is not configured.", "gateway-not-configured")
    return value.encode("utf-8")


def _validate_url_shape(url: str) -> str:
    if not isinstance(url, str) or len(url) > 8192:
        raise GatewayError("Invalid upstream URL.", "invalid-destination")
    try:
        parsed = urlsplit(url)
    except ValueError as error:
        raise GatewayError("Invalid upstream URL.", "invalid-destination") from error
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise GatewayError("Only HTTPS upstream URLs are allowed.", "invalid-destination")
    if parsed.username is not None or parsed.password is not None:
        raise GatewayError("URL credentials are not allowed.", "invalid-destination")
    try:
        port = parsed.port
    except ValueError as error:
        raise GatewayError("Invalid upstream port.", "invalid-destination") from error
    if port not in (None, 443):
        raise GatewayError("Only the standard HTTPS port is allowed.", "invalid-destination")
    try:
        host = parsed.hostname.encode("idna").decode("ascii").lower().rstrip(".")
    except UnicodeError as error:
        raise GatewayError("Invalid upstream hostname.", "invalid-destination") from error
    if not any(host == allowed or host.endswith("." + allowed) for allowed in _allowed_hosts()):
        raise GatewayError("Upstream host is not allowlisted.", "host-not-allowlisted")
    return urlunsplit(("https", host, parsed.path or "/", parsed.query, ""))


def _normalize_referer(referer: str) -> str:
    if not isinstance(referer, str) or len(referer) > 2048:
        raise GatewayError("Invalid playback referer.", "referer-invalid")
    try:
        parsed = urlsplit(referer)
    except ValueError as error:
        raise GatewayError("Invalid playback referer.", "referer-invalid") from error
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise GatewayError("Only HTTPS playback referers are allowed.", "referer-invalid")
    if parsed.username is not None or parsed.password is not None:
        raise GatewayError("Referer credentials are not allowed.", "referer-invalid")
    try:
        if parsed.port not in (None, 443):
            raise GatewayError("Invalid playback referer port.", "referer-invalid")
    except ValueError as error:
        raise GatewayError("Invalid playback referer port.", "referer-invalid") from error
    try:
        host = parsed.hostname.encode("idna").decode("ascii").lower().rstrip(".")
    except UnicodeError as error:
        raise GatewayError("Invalid playback referer hostname.", "referer-invalid") from error
    return urlunsplit(("https", host, parsed.path or "/", parsed.query, ""))


def _make_token(url: str, referer: str | None = None, kind: str = "resource") -> str:
    normalized = _validate_url_shape(url)
    safe_referer = None
    if referer:
        try:
            safe_referer = _normalize_referer(referer)
        except GatewayError:
            # An invalid/HTTP referer is omitted rather than making an otherwise
            # valid HTTPS media source unusable.
            safe_referer = None
    if kind not in {"hls", "media", "subtitle", "resource"}:
        raise GatewayError("Unsupported playback resource type.")
    payload = {
        "v": 1,
        "url": normalized,
        "referer": safe_referer,
        "kind": kind,
        "exp": int(time.time()) + TOKEN_TTL_SECONDS,
    }
    encoded = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    ).rstrip(b"=")
    signature = hmac.new(_secret(), encoded, hashlib.sha256).digest()
    return encoded.decode("ascii") + "." + base64.urlsafe_b64encode(signature).rstrip(b"=").decode("ascii")


def _read_token(token: str) -> dict:
    try:
        if not isinstance(token, str) or len(token) > 16000:
            raise GatewayError("Invalid playback token.", "token-invalid")
        encoded_text, signature_text = token.split(".", 1)
        encoded = encoded_text.encode("ascii")
        supplied = base64.urlsafe_b64decode(signature_text + "=" * (-len(signature_text) % 4))
        expected = hmac.new(_secret(), encoded, hashlib.sha256).digest()
        if not hmac.compare_digest(supplied, expected):
            raise GatewayError("Invalid playback token.", "token-invalid")
        payload = json.loads(base64.urlsafe_b64decode(encoded + b"=" * (-len(encoded) % 4)))
        if not isinstance(payload, dict) or payload.get("v") != 1:
            raise GatewayError("Invalid playback token.", "token-invalid")
        expiry = payload.get("exp")
        if not isinstance(expiry, int) or expiry < int(time.time()):
            raise GatewayError("Playback token expired.", "token-expired")
        if expiry > int(time.time()) + MAX_TOKEN_TTL_SECONDS:
            raise GatewayError("Invalid playback token expiry.", "token-invalid")
        token_url = payload.get("url")
        if not isinstance(token_url, str):
            raise GatewayError("Invalid playback token URL.", "token-invalid")
        payload["url"] = _validate_url_shape(token_url)
        token_referer = payload.get("referer")
        if token_referer is not None:
            if not isinstance(token_referer, str):
                raise GatewayError("Invalid playback token referer.", "token-invalid")
            payload["referer"] = _normalize_referer(token_referer)
        if payload.get("kind") not in {"hls", "media", "subtitle", "resource"}:
            raise GatewayError("Invalid playback token.", "token-invalid")
        return payload
    except GatewayError:
        raise
    except Exception as error:
        raise GatewayError("Invalid playback token.", "token-invalid") from error


def _public_dns_check(host: str) -> None:
    """Reject private/reserved DNS answers before making an upstream request.

    Host allowlisting is mandatory as a second boundary. This check is not a
    DNS pin: deployments requiring protection against a compromised allowlisted
    DNS zone should enforce outbound network policy at the hosting layer too.
    """
    try:
        answers = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError as error:
        raise GatewayError("Upstream host could not be resolved.", "dns-resolution-failed") from error
    if not answers:
        raise GatewayError("Upstream host has no addresses.", "dns-resolution-failed")
    for answer in answers:
        sockaddr = answer[4]
        ip_text = sockaddr[0]
        if not isinstance(ip_text, str):
            raise GatewayError("Upstream DNS returned an invalid address.", "dns-address-rejected")
        try:
            address = ipaddress.ip_address(ip_text.split("%", 1)[0])
        except ValueError as error:
            raise GatewayError(
                "Upstream DNS returned an invalid address.",
                "dns-address-rejected",
            ) from error
        if not address.is_global:
            raise GatewayError("Upstream host resolves to a non-public address.", "dns-address-rejected")


async def _validate_destination(url: str) -> str:
    normalized = _validate_url_shape(url)
    host = urlsplit(normalized).hostname
    assert host is not None
    await asyncio.to_thread(_public_dns_check, host)
    return normalized


def _proxy_url(token: str) -> str:
    """Build a relative URL for the in-process gateway or an absolute hosted URL."""
    base_url = os.getenv("PLAYBACK_GATEWAY_BASE_URL", "").strip().rstrip("/")
    if not base_url:
        return "/playback/" + token
    try:
        parsed = urlsplit(base_url)
    except ValueError as error:
        raise GatewayError("Invalid playback gateway base URL.") from error
    if (
        parsed.scheme.lower() != "https"
        or not parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in {"", "/"}
        or parsed.query
        or parsed.fragment
    ):
        raise GatewayError("Playback gateway base URL must be an HTTPS origin.")
    return base_url + "/playback/" + token


def attach_gateway_urls(result: dict) -> dict:
    """Add signed relay URLs without changing legacy source fields during migration."""
    configured = _secret_is_configured() and bool(_allowed_hosts())
    available = 0
    if configured:
        for stream in result.get("streams", []):
            if not isinstance(stream, dict):
                continue
            if stream.get("type") == "embed":
                stream["gatewayStatus"] = "unsupported_embed"
                continue
            try:
                stream_url = stream.get("url")
                if not isinstance(stream_url, str):
                    stream["gatewayStatus"] = "unavailable"
                    continue
                stream_referer = stream.get("referer")
                if not isinstance(stream_referer, str):
                    stream_referer = None
                kind = "hls" if stream.get("type") == "hls" else "media"
                token = _make_token(stream_url, stream_referer, kind)
                stream["gatewayUrl"] = _proxy_url(token)
                available += 1
            except GatewayError:
                stream["gatewayStatus"] = "unavailable"
            for track in stream.get("subtitles", []):
                if not isinstance(track, dict):
                    continue
                try:
                    track_url = track.get("url")
                    if not isinstance(track_url, str):
                        raise GatewayError("Subtitle URL is missing.")
                    track_referer = track.get("referer")
                    if not isinstance(track_referer, str):
                        track_referer = None
                    track["gatewayUrl"] = _proxy_url(
                        _make_token(track_url, track_referer, "subtitle")
                    )
                except GatewayError:
                    track["gatewayStatus"] = "unavailable"
        for subtitle in result.get("subtitles", []):
            if not isinstance(subtitle, dict):
                continue
            try:
                subtitle_url = subtitle.get("url")
                if not isinstance(subtitle_url, str):
                    raise GatewayError("Subtitle URL is missing.")
                subtitle_referer = subtitle.get("referer")
                if not isinstance(subtitle_referer, str):
                    subtitle_referer = None
                token = _make_token(subtitle_url, subtitle_referer, "subtitle")
                subtitle["gatewayUrl"] = _proxy_url(token)
            except GatewayError:
                subtitle["gatewayStatus"] = "unavailable"
    result["playbackGateway"] = {
        "enabled": configured,
        "availableStreams": available,
    }
    return result


def _rewrite_uri(uri: str, base_url: str, referer: str | None) -> str:
    value = uri.strip()
    if not value or value.lower().startswith(("data:", "skd:", "urn:")):
        return uri
    absolute = urljoin(base_url, value)
    child_token = _make_token(absolute, referer, "resource")
    return _proxy_url(child_token)


def rewrite_hls_playlist(text: str, base_url: str, referer: str | None = None) -> str:
    """Rewrite URI lines and URI= attributes (keys, maps, renditions, I-frames)."""
    output: list[str] = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            output.append(line)
            continue
        if stripped.startswith("#"):
            def replace_attribute(match: re.Match) -> str:
                rewritten = _rewrite_uri(match.group("uri"), base_url, referer)
                return match.group("prefix") + match.group("quote") + rewritten + match.group("quote")
            output.append(_URI_ATTRIBUTE.sub(replace_attribute, line))
        else:
            leading = line[:len(line) - len(line.lstrip())]
            trailing = line[len(line.rstrip()):]
            output.append(leading + _rewrite_uri(stripped, base_url, referer) + trailing)
    return "\n".join(output) + ("\n" if text.endswith("\n") else "")


def _token_http_error(error: GatewayError) -> HTTPException:
    """Return a safe, machine-readable reason without exposing URLs or tokens."""
    status = 503 if error.code == "gateway-not-configured" else 403
    if error.code == "token-expired":
        status = 410
    return HTTPException(
        status_code=status,
        detail=str(error),
        headers={"X-KitaWatch-Playback-Error": error.code},
    )


def _safe_response_headers(headers: httpx.Headers) -> dict[str, str]:
    allowed = (
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "etag",
        "last-modified",
        "cache-control",
    )
    return {name: headers[name] for name in allowed if name in headers}


async def _open_with_validated_redirects(
    client: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
    method: str = "GET",
) -> httpx.Response:
    current = url
    for hop in range(MAX_REDIRECTS + 1):
        try:
            current = await _validate_destination(current)
        except GatewayError as error:
            if hop > 0:
                raise GatewayError(
                    "Upstream redirect destination was rejected.",
                    "redirect-destination-rejected",
                ) from error
            raise
        request = client.build_request(method, current, headers=headers)
        response = await client.send(request, stream=True)
        if response.status_code not in {301, 302, 303, 307, 308}:
            return response
        location = response.headers.get("location")
        await response.aclose()
        if not location or hop >= MAX_REDIRECTS:
            raise GatewayError("Upstream redirect limit exceeded.", "redirect-rejected")
        current = urljoin(current, location)
    raise GatewayError("Upstream redirect limit exceeded.", "redirect-rejected")


async def _read_limited(response: httpx.Response, limit: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    async for chunk in response.aiter_bytes():
        total += len(chunk)
        if total > limit:
            raise GatewayError("Upstream playlist exceeds the size limit.")
        chunks.append(chunk)
    return b"".join(chunks)


@router.get("/playback/status")
async def playback_gateway_status():
    configured = len(_secret_safe_hosts()) > 0 and _secret_is_configured()
    return {
        "enabled": configured,
        "allowlistedHostCount": len(_secret_safe_hosts()),
        "tokenTtlSeconds": TOKEN_TTL_SECONDS,
        "maxConcurrentRequests": 32,
    }


def _secret_safe_hosts() -> tuple[str, ...]:
    return _allowed_hosts()


def _secret_is_configured() -> bool:
    return len(os.getenv("PLAYBACK_SIGNING_SECRET", "")) >= 32


@router.api_route("/playback/{token}", methods=["GET", "HEAD"])
async def playback_resource(token: str, request: Request):
    try:
        payload = _read_token(token)
    except GatewayError as error:
        raise _token_http_error(error) from error

    url = payload["url"]
    referer = payload.get("referer")
    request_headers = {
        "User-Agent": USER_AGENT,
        "Accept": request.headers.get("accept", "*/*")[:256],
        "Accept-Encoding": "identity",
    }
    if referer:
        request_headers["Referer"] = referer
        referer_origin = urlsplit(referer)
        request_headers["Origin"] = f"{referer_origin.scheme}://{referer_origin.netloc}"
    for name in ("range", "if-range"):
        if name in request.headers:
            request_headers[name.title()] = request.headers[name]

    client = httpx.AsyncClient(
        timeout=UPSTREAM_TIMEOUT,
        follow_redirects=False,
        trust_env=False,
    )
    acquired = False
    try:
        await asyncio.wait_for(_UPSTREAM_LIMIT.acquire(), timeout=2.0)
        acquired = True
        method = "HEAD" if request.method == "HEAD" else "GET"
        response = await _open_with_validated_redirects(
            client, url, request_headers, method=method
        )
        # Some media hosts reject HEAD even when their GET endpoint is valid.
        # Retry only that metadata probe with a one-byte range request; this
        # keeps the response body out of the client and does not relax URL,
        # token, redirect, or host validation.
        if method == "HEAD" and response.status_code in {403, 405, 501}:
            await response.aclose()
            probe_headers = {**request_headers, "Range": "bytes=0-0"}
            response = await _open_with_validated_redirects(
                client, url, probe_headers, method="GET"
            )
        if response.status_code >= 400:
            status = response.status_code
            await response.aclose()
            await client.aclose()
            _UPSTREAM_LIMIT.release()
            acquired = False
            raise HTTPException(
                status_code=status,
                detail="Upstream playback request failed.",
                headers={
                    "X-KitaWatch-Playback-Error": "upstream-http",
                    "X-KitaWatch-Upstream-Status": str(status),
                },
            )

        headers = _safe_response_headers(response.headers)
        if method == "HEAD":
            status = response.status_code
            await response.aclose()
            await client.aclose()
            _UPSTREAM_LIMIT.release()
            acquired = False
            return Response(status_code=status, headers=headers)

        content_type = response.headers.get("content-type", "").lower()
        is_playlist = (
            payload.get("kind") == "hls"
            or urlsplit(str(response.url)).path.lower().endswith(".m3u8")
            or "mpegurl" in content_type
            or "vnd.apple.mpegurl" in content_type
        )
        if is_playlist:
            body = await _read_limited(response, MAX_PLAYLIST_BYTES)
            text = body.decode("utf-8-sig", errors="replace")
            rewritten = rewrite_hls_playlist(text, str(response.url), referer)
            headers.pop("content-length", None)
            headers["content-type"] = "application/vnd.apple.mpegurl; charset=utf-8"
            status = response.status_code
            await response.aclose()
            await client.aclose()
            _UPSTREAM_LIMIT.release()
            acquired = False
            return Response(content=rewritten, status_code=status, headers=headers)

        async def stream_body() -> AsyncIterator[bytes]:
            try:
                async for chunk in response.aiter_raw():
                    yield chunk
            finally:
                await response.aclose()
                await client.aclose()
                _UPSTREAM_LIMIT.release()

        acquired = False  # The streaming generator now owns the semaphore.
        return StreamingResponse(
            stream_body(),
            status_code=response.status_code,
            headers=headers,
            media_type=None,
        )
    except asyncio.CancelledError:
        await client.aclose()
        raise
    except GatewayError as error:
        await client.aclose()
        raise _token_http_error(error) from error
    except HTTPException:
        await client.aclose()
        raise
    except asyncio.TimeoutError:
        await client.aclose()
        raise HTTPException(status_code=503, detail="Playback gateway is busy.")
    except (httpx.TimeoutException, httpx.RequestError):
        await client.aclose()
        raise HTTPException(status_code=502, detail="Upstream playback request failed.")
    except Exception:
        await client.aclose()
        raise HTTPException(status_code=502, detail="Playback gateway failed.")
    finally:
        if acquired:
            _UPSTREAM_LIMIT.release()
