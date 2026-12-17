from fastapi.testclient import TestClient

from main import app


def test_health_is_available_without_playback_secrets():
    response = TestClient(app).get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "healthy"}


def test_readiness_reports_missing_configuration_without_exposing_secrets(monkeypatch):
    monkeypatch.delenv("PLAYBACK_SIGNING_SECRET", raising=False)
    monkeypatch.delenv("PLAYBACK_ALLOWED_HOSTS", raising=False)
    response = TestClient(app).get("/ready")
    assert response.status_code == 200
    assert response.json() == {
        "status": "configuration_required",
        "playback_enabled": False,
    }


def test_proxy_status_does_not_expose_hostnames_or_secret(monkeypatch):
    monkeypatch.setenv("PLAYBACK_SIGNING_SECRET", "x" * 40)
    monkeypatch.setenv("PLAYBACK_ALLOWED_HOSTS", "cdn.example")
    response = TestClient(app).get("/playback/status")
    assert response.status_code == 200
    assert response.json()["enabled"] is True
    assert "cdn.example" not in response.text
    assert "x" * 40 not in response.text


def test_cloudflare_pages_origin_receives_cors_header():
    response = TestClient(app).get(
        "/health",
        headers={"Origin": "https://kitawatch.foxynoxy.de"},
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "https://kitawatch.foxynoxy.de"


def test_cloudflare_pages_origin_receives_cors_header_on_gateway_errors(monkeypatch):
    monkeypatch.setenv("PLAYBACK_SIGNING_SECRET", "x" * 40)
    monkeypatch.setenv("PLAYBACK_ALLOWED_HOSTS", "cdn.example")

    response = TestClient(app).get(
        "/playback/not-a-valid-token",
        headers={"Origin": "https://kitawatch.foxynoxy.de"},
    )

    assert response.status_code == 403
    assert response.headers["access-control-allow-origin"] == "https://kitawatch.foxynoxy.de"
    assert response.headers["x-kitawatch-playback-error"] == "token-invalid"
    assert "X-KitaWatch-Playback-Error" in response.headers["access-control-expose-headers"]


def test_playback_head_falls_back_to_one_byte_get_when_upstream_rejects_head(monkeypatch):
    import httpx
    from unittest.mock import AsyncMock

    import gateway

    upstream_client = type(
        "FakeClient",
        (),
        {"aclose": AsyncMock()},
    )()
    monkeypatch.setattr(
        gateway.httpx,
        "AsyncClient",
        lambda **_kwargs: upstream_client,
    )
    monkeypatch.setattr(
        gateway,
        "_read_token",
        lambda _token: {
            "url": "https://cdn.example/video.mp4",
            "referer": None,
            "kind": "media",
        },
    )

    head_response = httpx.Response(
        403,
        request=httpx.Request("HEAD", "https://cdn.example/video.mp4"),
    )
    range_response = httpx.Response(
        206,
        headers={
            "content-type": "video/mp4",
            "content-range": "bytes 0-0/100",
            "content-length": "1",
        },
        request=httpx.Request("GET", "https://cdn.example/video.mp4"),
    )
    open_upstream = AsyncMock(side_effect=[head_response, range_response])
    monkeypatch.setattr(gateway, "_open_with_validated_redirects", open_upstream)

    response = TestClient(app).head("/playback/test-token")

    assert response.status_code == 206
    assert response.headers["content-type"] == "video/mp4"
    assert open_upstream.await_count == 2
    assert open_upstream.await_args_list[0].kwargs["method"] == "HEAD"
    retry_call = open_upstream.await_args_list[1]
    assert retry_call.kwargs["method"] == "GET"
    retry_args = retry_call.args
    assert retry_args is not None
    assert retry_args[2]["Range"] == "bytes=0-0"


def test_upstream_http_errors_are_distinguishable_from_token_errors(monkeypatch):
    import httpx
    from unittest.mock import AsyncMock
    import gateway

    monkeypatch.setattr(
        gateway,
        "_read_token",
        lambda _token: {
            "url": "https://cdn.example/master.m3u8",
            "referer": None,
            "kind": "hls",
        },
    )
    monkeypatch.setattr(
        gateway,
        "_open_with_validated_redirects",
        AsyncMock(return_value=httpx.Response(
            403,
            request=httpx.Request("GET", "https://cdn.example/master.m3u8"),
        )),
    )

    response = TestClient(app).get("/playback/test-token")

    assert response.status_code == 403
    assert response.headers["x-kitawatch-playback-error"] == "upstream-http"
    assert response.headers["x-kitawatch-upstream-status"] == "403"


def test_referer_origin_is_forwarded_to_upstream(monkeypatch):
    import httpx
    from unittest.mock import AsyncMock
    import gateway

    monkeypatch.setattr(
        gateway,
        "_read_token",
        lambda _token: {
            "url": "https://cdn.example/master.m3u8",
            "referer": "https://provider.example/watch/episode-1",
            "kind": "hls",
        },
    )
    open_upstream = AsyncMock(return_value=httpx.Response(
        200,
        content=b"#EXTM3U\n#EXT-X-ENDLIST\n",
        headers={"content-type": "application/vnd.apple.mpegurl"},
        request=httpx.Request("GET", "https://cdn.example/master.m3u8"),
    ))
    monkeypatch.setattr(gateway, "_open_with_validated_redirects", open_upstream)

    response = TestClient(app).get("/playback/test-token")

    assert response.status_code == 200
    call = open_upstream.await_args
    assert call is not None
    call_args = call.args
    assert call_args is not None
    forwarded_headers = call_args[2]
    assert forwarded_headers["Referer"] == "https://provider.example/watch/episode-1"
    assert forwarded_headers["Origin"] == "https://provider.example"


def test_unallowlisted_host_has_specific_error_code(monkeypatch):
    import gateway

    monkeypatch.setenv("PLAYBACK_ALLOWED_HOSTS", "allowed.example")

    try:
        gateway._validate_url_shape("https://other.example/master.m3u8")
    except gateway.GatewayError as error:
        response = gateway._token_http_error(error)
    else:
        raise AssertionError("Expected host allowlist validation to fail")

    assert response.status_code == 403
    assert response.headers["X-KitaWatch-Playback-Error"] == "host-not-allowlisted"


def test_dns_resolution_failure_has_specific_error_code(monkeypatch):
    import socket
    import gateway

    def fail_resolution(*_args, **_kwargs):
        raise socket.gaierror("test DNS failure")

    monkeypatch.setattr(gateway.socket, "getaddrinfo", fail_resolution)

    try:
        gateway._public_dns_check("cdn.example")
    except gateway.GatewayError as error:
        response = gateway._token_http_error(error)
    else:
        raise AssertionError("Expected DNS validation to fail")

    assert response.status_code == 403
    assert response.headers["X-KitaWatch-Playback-Error"] == "dns-resolution-failed"


def test_non_public_dns_answer_has_specific_error_code(monkeypatch):
    import gateway

    monkeypatch.setattr(
        gateway.socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [
            (None, None, None, None, ("127.0.0.1", 443))
        ],
    )

    try:
        gateway._public_dns_check("cdn.example")
    except gateway.GatewayError as error:
        response = gateway._token_http_error(error)
    else:
        raise AssertionError("Expected non-public DNS answer to be rejected")

    assert response.status_code == 403
    assert response.headers["X-KitaWatch-Playback-Error"] == "dns-address-rejected"


def test_redirect_rejection_has_specific_error_code():
    import gateway

    response = gateway._token_http_error(
        gateway.GatewayError("Upstream redirect limit exceeded.", "redirect-rejected")
    )

    assert response.status_code == 403
    assert response.headers["X-KitaWatch-Playback-Error"] == "redirect-rejected"


def test_signed_playback_path_is_redacted_after_routing_before_response_send():
    import asyncio
    from main import RedactPlaybackPathMiddleware

    observed = {}

    async def inner(scope, receive, send):
        observed["route_path"] = scope["path"]
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    async def run():
        scope = {
            "type": "http",
            "method": "GET",
            "path": "/playback/secret.signed-token",
            "headers": [],
        }

        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(_message):
            observed["path_at_send"] = scope["path"]

        await RedactPlaybackPathMiddleware(inner)(scope, receive, send)
        observed["path_after"] = scope["path"]

    asyncio.run(run())

    assert observed["route_path"] == "/playback/secret.signed-token"
    assert observed["path_at_send"] == "/playback/[redacted]"
    assert observed["path_after"] == "/playback/[redacted]"


def test_redirect_target_validation_has_distinct_error_code(monkeypatch):
    import asyncio
    import httpx
    import gateway
    from unittest.mock import AsyncMock

    class FakeClient:
        def __init__(self):
            self.send = AsyncMock(return_value=httpx.Response(
                302,
                headers={"location": "https://redirect.example/next"},
                request=httpx.Request("GET", "https://cdn.example/start.m3u8"),
            ))

        def build_request(self, method, url, headers):
            return httpx.Request(method, url, headers=headers)

    calls = 0

    async def validate_destination(url):
        nonlocal calls
        calls += 1
        if calls == 1:
            return url
        raise gateway.GatewayError(
            "Upstream host is not allowlisted.",
            "host-not-allowlisted",
        )

    monkeypatch.setattr(gateway, "_validate_destination", validate_destination)

    async def run():
        try:
            await gateway._open_with_validated_redirects(
                FakeClient(),
                "https://cdn.example/start.m3u8",
                {},
            )
        except gateway.GatewayError as error:
            return gateway._token_http_error(error)
        raise AssertionError("Expected redirect target validation to fail")

    response = asyncio.run(run())

    assert response.status_code == 403
    assert response.headers["X-KitaWatch-Playback-Error"] == "redirect-destination-rejected"
