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
    assert retry_call.args[2]["Range"] == "bytes=0-0"
