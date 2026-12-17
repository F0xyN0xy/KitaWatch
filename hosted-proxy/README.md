# KitaWatch Playback Proxy

A dedicated hosted relay for KitaWatch playback. It is intentionally not a general-purpose URL proxy.

## Architecture

- Kuhi API discovers a provider stream and signs a short-lived HMAC token.
- Kuhi API returns an absolute `gatewayUrl` when `PLAYBACK_GATEWAY_BASE_URL` is configured.
- This service validates the signature, expiry, HTTPS destination, hostname allowlist, DNS answers, and every redirect.
- HLS playlists are rewritten so child playlists, segments, keys, maps, and renditions continue through the relay.
- Media bodies are streamed; Range and If-Range are forwarded for seeking.
- Subtitle URLs use the same signed relay.

The signing secret must be identical in this service and Kuhi API. Never expose it to the frontend or commit it.

## Environment

| Variable | Required | Description |
| --- | ---: | --- |
| `PLAYBACK_SIGNING_SECRET` | Yes | Random secret, at least 32 characters; identical in Kuhi API |
| `PLAYBACK_ALLOWED_HOSTS` | Yes | Comma-separated, verified provider/CDN hostnames only |
| `KITAWATCH_WEB_ORIGINS` | No | Additional exact website origins, comma-separated; the legacy and Cloudflare Pages domains are built in |

Do not populate the allowlist with guessed domains. Include only verified HTTPS hosts used by supported streams, nested HLS resources, subtitles, and redirects.

Current playback logs include `fetch1.nexabloom.top` and
`hc6kp.mysubsplay.com`. If these hosts remain in provider results, append
`nexabloom.top` and `mysubsplay.com` to `PLAYBACK_ALLOWED_HOSTS` on **both**
the Kuhi API and this Render service. Preserve existing entries. This is a
hosting-dashboard change; editing this README does not update deployed
environment variables.

The current playback logs include CDN hosts under `nexabloom.top` and subtitle hosts under `mysubsplay.com`. If these are still present in provider results, append both root domains to `PLAYBACK_ALLOWED_HOSTS` on **both** the Kuhi API and this Render service, preserving all existing entries. This is a hosting-dashboard change; editing this README does not update deployed environment variables.

## Playback diagnostics and access-log safety

The `X-KitaWatch-Playback-Error` response header uses stable diagnostic codes:

| Code | Meaning |
| --- | --- |
| `token-invalid` | Token signature or payload is invalid |
| `invalid-destination` | URL scheme, port, or URL structure is not permitted |
| `referer-invalid` | Referer URL is not permitted |
| `token-expired` | Token has expired (HTTP 410) |
| `host-not-allowlisted` | Upstream hostname is not on the configured allowlist |
| `dns-resolution-failed` | Upstream hostname could not be resolved |
| `dns-address-rejected` | DNS returned an invalid or non-public address |
| `redirect-rejected` | Redirect limit was exceeded |
| `redirect-destination-rejected` | A redirect target failed host, URL, or DNS validation |
| `upstream-http` | The upstream server returned an HTTP error; see `X-KitaWatch-Upstream-Status` |
| `gateway-not-configured` | Signing configuration is missing or too short |

The ASGI application redacts signed playback tokens from Uvicorn access-log
paths after route matching and before the response is sent. Do not copy or
share full signed playback URLs from browser or hosting logs; treat them as
temporary bearer credentials.

## Endpoints

- `GET /` service identity
- `GET /health` liveness check
- `GET /ready` readiness/configuration check
- `GET /playback/status` safe configuration status
- `GET|HEAD /playback/{token}` signed playback resource

There is deliberately no public endpoint that accepts an arbitrary upstream URL or mints tokens.

## Local development

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:PLAYBACK_SIGNING_SECRET = "use-a-random-local-secret-of-at-least-32-characters"
$env:PLAYBACK_ALLOWED_HOSTS = "verified.example"
uvicorn main:app --reload --port 8002
```

## Render

- Root directory: `hosted-proxy`
- Build: `pip install -r requirements.txt`
- Start: `uvicorn main:app --host 0.0.0.0 --port $PORT`
- Health check: `/health`

Use a Frankfurt region for the initial European deployment. A free instance is suitable for a smoke test only; it may spin down and is not a production streaming reliability target.

## Security limitation

The gateway checks DNS answers before connecting, but the HTTP client's connection does not pin the validated DNS answer. Keep the hostname allowlist narrow and use platform-level outbound restrictions where available. Treat this as a constrained relay, not a generic proxy.
