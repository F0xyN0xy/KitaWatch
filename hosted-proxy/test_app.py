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
