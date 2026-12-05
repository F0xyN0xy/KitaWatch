import asyncio
import ipaddress
import os
import re
import socket
from urllib.parse import quote, urlencode, urljoin, urlsplit

from curl_cffi.requests import AsyncSession
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

app = FastAPI()

# Only the KitaWatch desktop origins may use this local relay from a browser.
# CORS alone is not authorization, so the middleware below also rejects
# browser requests carrying an untrusted Origin before any upstream fetch.
ALLOWED_APP_ORIGINS = {
    "http://localhost:1420",
    "http://127.0.0.1:1420",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
}
app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(ALLOWED_APP_ORIGINS),
    allow_methods=["GET", "HEAD"],
    allow_headers=["*"],
    allow_credentials=False,
)


@app.middleware("http")
async def reject_untrusted_browser_origins(request, call_next):
    origin = request.headers.get("origin")
    if origin and origin not in ALLOWED_APP_ORIGINS:
        return JSONResponse({"error": "origin not allowed"}, status_code=403)
    return await call_next(request)

# The generic /cors, /fetch and /kwik routes require this explicit host list.
# HLS routes accept rotating public CDNs but are restricted to public HTTPS
# destinations and trusted desktop origins.
DEFAULT_ALLOWLIST = {
    # metadata / community APIs
    "anikage.cc",
    "kwik.si",
    "animepahe.ru",
    "anilist.co",
    "api.aniskip.com",
    "graphql.anilist.co",
    "ltn.hitomi.la",
    "nyaa.si",
    # providers
    "1anime.app",
    "anify.tv",       # Anify public API (api.anify.tv)
    # Provider CDNs (m3u8/subtitle hosts the watch endpoints return; these are
    # referer-locked and CORS-locked, so they only play through us)
    "vid-cdn.xyz",      # anizone (seiryuu.vid-cdn.xyz)
    "bcdn2.se",         # senshi / kickasscdn (s-95.bcdn2.se)
    "bcdn1.se",         # senshi mirrors (s-90.bcdn1.se)
    "animeapps.top",    # anidbapp (playeng.animeapps.top)
    "bakayaro.live",    # anikage (og.bakayaro.live)
    "flixcloud.cc",     # anikage / anikoto mirrors (fetch*.flixcloud.cc)
    "nexabloom.top",    # megaplay family (fetch.nexabloom.top)
    "tyrionx.top",      # megaplay nested segment hosts (tx-*.tyrionx.top)
    "krussdomi.com",    # krussdomi (hls.krussdomi.com)
    "roburnt10.store",  # echovideo (st3.roburnt10.store)
    "r66nv9ed.com",     # gn1r5n / anikage servers (edge*.r66nv9ed.com)
    "mkissa.to",        # mkissa mirror
    "animedunya.in",    # animedunya provider
}

# Optional operator override: comma-separated extra hosts.

ALLOWLIST = DEFAULT_ALLOWLIST | {
    h.strip().lower() for h in os.environ.get("PROXY_ALLOWLIST", "").split(",") if h.strip()
}

# Browser impersonation target (TLS/JA3/HTTP2 fingerprint). Plain clients get
# Cloudflare-403'd by nyaa/animepahe and half the provider CDNs.
# Impersonation profile tried in order — older profiles get flagged by
# Cloudflare over time (chrome124 started 403ing animepahe in Sep 2026),
# so we fall back through the newest profiles the installed curl_cffi has.
BROWSER_PROFILES = ["chrome131", "chrome124", "chrome120"]
BROWSER = BROWSER_PROFILES[0]


def _validate_public_https_url(url: str) -> str:
    """Reject malformed, non-HTTPS, and non-public upstream destinations.

    DNS is checked before each request and redirect. The HTTP client resolves
    the hostname separately, so hosting/network egress rules remain the final
    defence against DNS rebinding.
    """
    try:
        parsed = urlsplit(url)
        host = parsed.hostname
        port = parsed.port
    except ValueError as error:
        raise ValueError("invalid upstream URL") from error

    if (
        parsed.scheme.lower() != "https"
        or not host
        or parsed.username is not None
        or parsed.password is not None
        or port not in (None, 443)
    ):
        raise ValueError("only public HTTPS upstream URLs are allowed")

    try:
        literal = ipaddress.ip_address(host.split("%", 1)[0])
        addresses = [literal]
    except ValueError:
        try:
            records = socket.getaddrinfo(host, port or 443, type=socket.SOCK_STREAM)
        except OSError as error:
            raise ValueError("upstream host could not be resolved") from error
        addresses = [
            ipaddress.ip_address(record[4][0].split("%", 1)[0])
            for record in records
        ]

    if not addresses or any(not address.is_global for address in addresses):
        raise ValueError("upstream host resolves to a non-public address")
    return url


def host_allowed(url: str) -> bool:
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or "").lower().rstrip(".")
        port = parsed.port
    except ValueError:
        return False
    if (
        parsed.scheme.lower() != "https"
        or not host
        or parsed.username is not None
        or parsed.password is not None
        or port not in (None, 443)
    ):
        return False
    return host in ALLOWLIST or any(host.endswith("." + a) for a in ALLOWLIST)


def _headers(referer: str | None) -> dict[str, str]:
    h = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        )
    }
    if referer:
        h["Referer"] = referer
    return h


async def _get(
    url: str,
    referer: str | None,
    timeout: float,
    *,
    require_allowlist: bool = False,
):
    """Fetch a public HTTPS URL, validating every redirect destination."""
    current = url
    redirect_codes = {301, 302, 303, 307, 308}

    for hop in range(6):
        await asyncio.to_thread(_validate_public_https_url, current)
        if require_allowlist and not host_allowed(current):
            raise ValueError("redirect host is not allowlisted")
        last_err: Exception | None = None
        response = None

        for profile in BROWSER_PROFILES:
            try:
                async with AsyncSession(impersonate=profile, timeout=timeout) as client:
                    response = await client.get(
                        current,
                        headers=_headers(referer),
                        allow_redirects=False,
                    )
                break
            except Exception as error:
                last_err = error
                message = str(error).lower()
                if "impersonate" not in message and "profile" not in message:
                    raise

        if response is None:
            raise last_err or RuntimeError("no impersonation profile available")

        if response.status_code not in redirect_codes:
            return response

        location = response.headers.get("location")
        if not location:
            return response
        if hop >= 5:
            raise ValueError("upstream redirect limit exceeded")

        current = urljoin(current, location)

    raise ValueError("upstream redirect limit exceeded")


@app.get("/cors")
@app.head("/cors")
async def cors(u: str = Query(...), ref: str | None = None, request: object = None):
    """Generic CORS-safe fetch: returns the body, streams binary."""
    if not host_allowed(u):
        return JSONResponse({"error": "host not allowed"}, status_code=403)
    try:
        r = await _get(u, ref, 30.0, require_allowlist=True)
    except Exception as e:
        print(f"[proxy error] {type(e).__name__}")
        return JSONResponse(
            {
                "error": "Proxy request failed",
            },
            status_code=502,
        )
    return Response(
        content=r.content,
        status_code=r.status_code,
        media_type=r.headers.get("content-type", "application/octet-stream"),
        headers={
            "Cache-Control": "no-cache",
        },
    )


@app.get("/proxy_m3u8")
async def proxy_m3u8(url: str = Query(...), referer: str | None = None):
    """Fetch an m3u8 playlist, rewrite segment URLs through /proxy_segment.

    No host allowlist here (see note above DEFAULT_ALLOWLIST): CDNs rotate
    nested hosts faster than any list can track.
    """
    try:
        r = await _get(url, referer, 30.0)
    except Exception as e:
        print(f"[proxy error] {type(e).__name__}")
        return JSONResponse({"error": "proxy request failed"}, status_code=502)
    if r.status_code != 200:
        return Response(
            content=r.content,
            status_code=r.status_code,
            media_type=r.headers.get("content-type", "text/plain"),
        )
    out = _rewrite_playlist(r.text, url, referer)
    return Response(
        content=out,
        media_type="application/vnd.apple.mpegurl",
        headers={
            "Cache-Control": "no-cache",
        },
    )


def _rewrite_playlist(text: str, playlist_url: str, referer: str | None) -> str:
    """Rewrite every resource line of an m3u8 through /proxy_segment.

    urljoin resolves absolute, protocol-relative (//host/…), root-relative
    (/…) and plain relative lines correctly. Quote the embedded URL so '&'
    in signed segment URLs (krussdomi ?t=…&s=…&e=…) survives the trip
    through our own query string instead of being parsed as our params.
    """

    def proxy_url(resource: str) -> str:
        target = urljoin(playlist_url, resource)
        return (
            f"/proxy_segment?url={quote(target, safe=':/')}"
            f"&referer={quote(referer or '', safe=':/')}"
        )

    def fix(line: str) -> str:
        line = line.strip()
        if not line:
            return line

        if line.startswith("#"):
            # HLS stores some resources inside tag attributes rather than on
            # their own lines. In particular, EXT-X-KEY (decryption keys),
            # EXT-X-MEDIA (alternate audio playlists), and EXT-X-MAP can use
            # relative URIs. If these are left untouched, the browser resolves
            # them against localhost:8001 and hits nonexistent /keys or /audio
            # routes instead of going through the upstream proxy.
            def rewrite_uri(match: re.Match[str]) -> str:
                resource = match.group(1)
                if resource.lower().startswith("data:"):
                    return match.group(0)
                return f'URI="{proxy_url(resource)}"'

            return re.sub(r'URI="([^"]+)"', rewrite_uri, line)

        return proxy_url(line)

    return "\n".join(fix(l) for l in text.splitlines())


@app.get("/proxy_segment")
async def proxy_segment(url: str = Query(...), referer: str | None = None):
    """Stream a video segment through us (avoids CDN referer checks).

    Providers chain playlists across hosts (master -> variant -> segments,
    e.g. fetch.nexabloom.top -> tx-05.tyrionx.top). A nested m3u8 variant
    fetched here would otherwise hand hls.js absolute segment URLs that it
    then loads DIRECTLY — and gets referer-403'd. So when the response is a
    playlist, rewrite its segment lines through /proxy_segment as well.

    No host allowlist (see note above DEFAULT_ALLOWLIST).
    """
    try:
        r = await _get(url, referer, 60.0)
    except Exception as e:
        print(f"[proxy error] {type(e).__name__}")
        return JSONResponse({"error": "proxy request failed"}, status_code=502)

    ctype = r.headers.get("content-type", "")
    looks_like_playlist = (
        "mpegurl" in ctype.lower()
        or url.split("?")[0].endswith(".m3u8")
        or r.content[:8].startswith(b"#EXTM3U")
    )
    if looks_like_playlist and r.status_code == 200:
        out = _rewrite_playlist(r.text, url, referer)
        return Response(
            content=out,
            media_type="application/vnd.apple.mpegurl",
            headers={"Cache-Control": "no-cache"},
        )

    return Response(
        content=r.content,
        status_code=r.status_code,
        media_type=r.headers.get("content-type", "application/octet-stream"),
        headers={
            "Cache-Control": "no-cache",
        },
    )


@app.get("/fetch")
async def fetch_url(u: str = Query(...), ref: str | None = None):
    """Passthrough with CORS headers (HTML pages, magnets, etc.)."""
    if not host_allowed(u):
        return JSONResponse({"error": "host not allowed"}, status_code=403)
    try:
        r = await _get(u, ref, 30.0, require_allowlist=True)
    except Exception as e:
        print(f"[proxy error] {type(e).__name__}")
        return JSONResponse({"error": "proxy request failed"}, status_code=502)
    return Response(
        content=r.content,
        status_code=r.status_code,
        media_type=r.headers.get("content-type", "application/octet-stream"),
    )


# animepahe website-API relay. The app's /ap?m=search|release|links calls are
# the animepahe site's own JSON API shape (animepahe.com/api?m=...); the old
# api.animepahe.ru was just a relay mirror of it and is gone. The site is
# Cloudflare-fronted, but our curl_cffi chrome impersonation passes it.
# Official mirrors rotate (.pw/.com/.org) — override via ANIMEPAHE_SITES.
ANIMEPAHE_SITES = [
    s.strip().rstrip("/")
    for s in os.environ.get(
        "ANIMEPAHE_SITES",
        "https://animepahe.com,https://animepahe.org,https://animepahe.pw",
    ).split(",")
    if s.strip()
]


@app.get("/ap")
async def animepahe(
    m: str = Query(...),
    q: str = Query(default=""),
    id: str | None = None,
    sort: str | None = None,
    page: int | None = None,
    p: str | None = None,
):
    """animepahe /api passthrough — forwards every param the app sends
    (m, q, id, sort, page, p) and rotates the official mirrors."""
    params: dict = {"m": m, "q": q}
    if id is not None:
        params["id"] = id
    if sort is not None:
        params["sort"] = sort
    if page is not None:
        params["page"] = page
    if p is not None:
        params["p"] = p
    qs = urlencode(params)
    last_err = "no animepahe mirror responded"
    for base in ANIMEPAHE_SITES:
        try:
            r = await _get(f"{base}/api?{qs}", f"{base}/", 30.0)
        except Exception as e:
            last_err = "animepahe mirror failed"
            print(f"[proxy animepahe error] {type(e).__name__}")
            continue
        # Cloudflare may challenge one mirror but not another — rotate on
        # challenge-ish statuses instead of giving up after the first.
        if r.status_code in (403, 429, 503):
            last_err = f"{base} -> HTTP {r.status_code}"
            continue
        return Response(
            content=r.content,
            status_code=r.status_code,
            media_type="application/json",
        )
    return JSONResponse({"error": last_err}, status_code=502)


@app.get("/kwik")
async def kwik(u: str = Query(...)):
    """kwik link extraction passthrough."""
    if not host_allowed(u):
        return JSONResponse({"error": "host not allowed"}, status_code=403)
    try:
        r = await _get(u, "https://kwik.si/", 30.0, require_allowlist=True)
    except Exception as e:
        print(f"[proxy error] {type(e).__name__}")
        return JSONResponse({"error": "proxy request failed"}, status_code=502)
    return Response(
        content=r.content,
        status_code=r.status_code,
        media_type=r.headers.get("content-type", "text/html"),
    )