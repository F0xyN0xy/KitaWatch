//! Native, loopback-only HLS playback proxy.
//!
//! The native service handles HLS playback and the legacy /cors, /fetch, /ap
//! and /kwik proxy routes. Python remains a temporary upstream compatibility
//! fallback while browser-fingerprint parity is validated. It binds to
//! 127.0.0.1:8002 so the local browser build can share it.

use bytes::Bytes;
use http_body_util::Full;
use hyper::body::Incoming;
use hyper::header::{
    ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN,
    ACCESS_CONTROL_EXPOSE_HEADERS, CONTENT_TYPE, ORIGIN, RANGE, VARY,
};
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use reqwest::header::{ACCEPT_RANGES, CONTENT_RANGE, LOCATION, REFERER};
use reqwest::Method as UpstreamMethod;
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use url::{form_urlencoded, Url};

const ALLOWED_ORIGINS: &[&str] = &[
    "http://localhost:1420",
    "http://127.0.0.1:1420",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
];
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

pub struct NativeProxyServer {
    base_url: String,
    shutdown: Option<oneshot::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl NativeProxyServer {
    pub fn start() -> Result<Self, String> {
        // Stable port lets the local Vite browser (localhost:1420) share the
        // native proxy while the desktop app is running. Python compatibility
        // remains on 8001 during this migration.
        let listener = std::net::TcpListener::bind(("127.0.0.1", 8002))
            .map_err(|error| format!("could not bind native playback proxy on 127.0.0.1:8002: {error}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|error| format!("could not configure native playback proxy: {error}"))?;
        let address = listener
            .local_addr()
            .map_err(|error| format!("could not read native playback proxy address: {error}"))?;

        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|error| format!("could not create native playback runtime: {error}"))?;
        let (shutdown_tx, shutdown_rx) = oneshot::channel();

        let thread = std::thread::Builder::new()
            .name("kitawatch-native-proxy".to_string())
            .spawn(move || {
                runtime.block_on(async move {
                    let listener = match TcpListener::from_std(listener) {
                        Ok(listener) => listener,
                        Err(error) => {
                            eprintln!("[kitawatch][native-proxy] listener setup failed: {error}");
                            return;
                        }
                    };
                    serve(listener, shutdown_rx).await;
                });
            })
            .map_err(|error| format!("could not start native playback thread: {error}"))?;

        let base_url = format!("http://{address}");
        eprintln!("[kitawatch][native-proxy] listening on {base_url}");

        Ok(Self {
            base_url,
            shutdown: Some(shutdown_tx),
            thread: Some(thread),
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn stop(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for NativeProxyServer {
    fn drop(&mut self) {
        self.stop();
    }
}

async fn serve(listener: TcpListener, mut shutdown: oneshot::Receiver<()>) {
    loop {
        tokio::select! {
            _ = &mut shutdown => break,
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, _peer)) => {
                        tokio::spawn(async move {
                            let io = TokioIo::new(stream);
                            let service = service_fn(handle_request);
                            if let Err(error) = hyper::server::conn::http1::Builder::new()
                                .serve_connection(io, service)
                                .await
                            {
                                eprintln!("[kitawatch][native-proxy] connection ended: {error}");
                            }
                        });
                    }
                    Err(error) => {
                        eprintln!("[kitawatch][native-proxy] accept failed: {error}");
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                }
            }
        }
    }
}

type ProxyResponse = Response<Full<Bytes>>;

async fn handle_request(request: Request<Incoming>) -> Result<ProxyResponse, Infallible> {
    let origin = request
        .headers()
        .get(ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);

    if origin
        .as_deref()
        .is_some_and(|value| !ALLOWED_ORIGINS.contains(&value))
    {
        return Ok(response(
            StatusCode::FORBIDDEN,
            Bytes::from_static(b"origin not allowed"),
            "text/plain; charset=utf-8",
            None,
        ));
    }

    if request.method() == Method::OPTIONS {
        return Ok(cors_response(
            StatusCode::NO_CONTENT,
            Bytes::new(),
            "text/plain",
            origin.as_deref(),
        ));
    }

    if request.method() != Method::GET && request.method() != Method::HEAD {
        return Ok(cors_response(
            StatusCode::METHOD_NOT_ALLOWED,
            Bytes::from_static(b"method not allowed"),
            "text/plain; charset=utf-8",
            origin.as_deref(),
        ));
    }

    let path = request.uri().path();
    let request_method = if request.method() == Method::HEAD {
        UpstreamMethod::HEAD
    } else {
        UpstreamMethod::GET
    };
    if path == "/health" {
        return Ok(cors_response(
            StatusCode::OK,
            Bytes::from_static(br#"{"status":"ok","service":"native-playback-proxy"}"#),
            "application/json",
            origin.as_deref(),
        ));
    }

    if matches!(path, "/cors" | "/fetch" | "/ap" | "/kwik") {
        return Ok(handle_legacy_route(
            path,
            request.uri().query().unwrap_or_default(),
            request_method,
            origin.as_deref(),
        )
        .await);
    }

    if path != "/proxy_m3u8" && path != "/proxy_segment" {
        return Ok(cors_response(
            StatusCode::NOT_FOUND,
            Bytes::from_static(b"not found"),
            "text/plain; charset=utf-8",
            origin.as_deref(),
        ));
    }

    let mut upstream_url = None;
    let mut referer = None;
    for (key, value) in form_urlencoded::parse(request.uri().query().unwrap_or_default().as_bytes())
    {
        match key.as_ref() {
            "url" => upstream_url = Some(value.into_owned()),
            "referer" => referer = Some(value.into_owned()),
            _ => {}
        }
    }

    let Some(upstream_url) = upstream_url else {
        return Ok(cors_response(
            StatusCode::BAD_REQUEST,
            Bytes::from_static(b"missing url parameter"),
            "text/plain; charset=utf-8",
            origin.as_deref(),
        ));
    };

    let range = request
        .headers()
        .get(RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let is_playlist_route = path == "/proxy_m3u8";

    match fetch_upstream(
        &upstream_url,
        referer.as_deref(),
        range.as_deref(),
        if is_playlist_route { 30 } else { 60 },
        request_method,
        false,
    )
    .await
    {
        Ok(upstream) => {
            let content_type = upstream
                .headers()
                .get(CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_string();
            let status = upstream.status();
            if matches!(status.as_u16(), 403 | 429 | 503) && range.is_none() {
                if let Ok(fallback) = fetch_python_fallback(
                    path,
                    &upstream_url,
                    referer.as_deref(),
                    origin.as_deref(),
                )
                .await
                {
                    return Ok(fallback);
                }
            }
            let final_url = upstream.url().clone();
            let content_range = upstream.headers().get(CONTENT_RANGE).cloned();
            let accept_ranges = upstream.headers().get(ACCEPT_RANGES).cloned();
            let bytes = match upstream.bytes().await {
                Ok(bytes) => bytes,
                Err(error) => {
                    eprintln!("[kitawatch][native-proxy] upstream body read failed: {error}");
                    return Ok(cors_response(
                        StatusCode::BAD_GATEWAY,
                        Bytes::from_static(b"upstream response failed"),
                        "text/plain; charset=utf-8",
                        origin.as_deref(),
                    ));
                }
            };

            let looks_like_playlist = content_type.to_ascii_lowercase().contains("mpegurl")
                || final_url.path().to_ascii_lowercase().ends_with(".m3u8")
                || bytes.starts_with(b"#EXTM3U");

            if status == reqwest::StatusCode::OK && looks_like_playlist {
                match std::str::from_utf8(&bytes)
                    .map_err(|_| "playlist is not valid UTF-8".to_string())
                    .and_then(|playlist| {
                        rewrite_hls_playlist(playlist, final_url.as_str(), referer.as_deref())
                    }) {
                    Ok(rewritten) => Ok(cors_response(
                        StatusCode::OK,
                        Bytes::from(rewritten),
                        "application/vnd.apple.mpegurl",
                        origin.as_deref(),
                    )),
                    Err(error) => {
                        eprintln!("[kitawatch][native-proxy] playlist rewrite rejected: {error}");
                        Ok(cors_response(
                            StatusCode::BAD_GATEWAY,
                            Bytes::from_static(b"playlist rewrite failed"),
                            "text/plain; charset=utf-8",
                            origin.as_deref(),
                        ))
                    }
                }
            } else {
                let mut result = cors_response(
                    StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
                    bytes,
                    &content_type,
                    origin.as_deref(),
                );
                // Preserve byte-range metadata so hls.js can seek and resume.
                // The body is buffered (as in the current Python implementation),
                // but Range requests and 206/416 statuses are passed through.
                if let Some(value) = content_range {
                    if let Ok(value) = hyper::header::HeaderValue::from_bytes(value.as_bytes()) {
                        result
                            .headers_mut()
                            .insert(hyper::header::CONTENT_RANGE, value);
                    }
                }
                if let Some(value) = accept_ranges {
                    if let Ok(value) = hyper::header::HeaderValue::from_bytes(value.as_bytes()) {
                        result
                            .headers_mut()
                            .insert(hyper::header::ACCEPT_RANGES, value);
                    }
                }
                Ok(result)
            }
        }
        Err(error) => {
            eprintln!("[kitawatch][native-proxy] upstream request rejected/failed: {error}");
            let rejected_url = error.contains("only public HTTPS")
                || error.contains("non-public")
                || error.contains("invalid upstream URL");
            if !rejected_url && range.is_none() {
                if let Ok(fallback) = fetch_python_fallback(
                    path,
                    &upstream_url,
                    referer.as_deref(),
                    origin.as_deref(),
                )
                .await
                {
                    return Ok(fallback);
                }
            }
            let status = if rejected_url {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::BAD_GATEWAY
            };
            Ok(cors_response(
                status,
                Bytes::from_static(b"upstream request failed"),
                "text/plain; charset=utf-8",
                origin.as_deref(),
            ))
        }
    }
}

fn response(
    status: StatusCode,
    body: impl Into<Bytes>,
    content_type: &str,
    origin: Option<&str>,
) -> ProxyResponse {
    cors_response(status, body.into(), content_type, origin)
}

fn cors_response(
    status: StatusCode,
    body: Bytes,
    content_type: &str,
    origin: Option<&str>,
) -> ProxyResponse {
    let mut builder = Response::builder()
        .status(status)
        .header(CONTENT_TYPE, content_type)
        .header(VARY, "Origin")
        .header(ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(ACCESS_CONTROL_ALLOW_HEADERS, "Range, Accept, Content-Type")
        .header(
            ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Length, Content-Range, Accept-Ranges",
        )
        .header("Cache-Control", "no-cache");

    if let Some(origin) = origin.filter(|value| ALLOWED_ORIGINS.contains(value)) {
        builder = builder.header(ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }

    builder
        .body(Full::new(body))
        .unwrap_or_else(|_| Response::new(Full::new(Bytes::new())))
}

const GENERIC_ALLOWLIST: &[&str] = &[
    "anikage.cc",
    "kwik.si",
    "animepahe.ru",
    "animepahe.com",
    "animepahe.org",
    "animepahe.pw",
    "anilist.co",
    "api.aniskip.com",
    "graphql.anilist.co",
    "ltn.hitomi.la",
    "nyaa.si",
    "1anime.app",
    "anify.tv",
    "vid-cdn.xyz",
    "bcdn2.se",
    "bcdn1.se",
    "animeapps.top",
    "bakayaro.live",
    "flixcloud.cc",
    "nexabloom.top",
    "tyrionx.top",
    "krussdomi.com",
    "roburnt10.store",
    "r66nv9ed.com",
    "mkissa.to",
    "animedunya.in",
];

fn is_allowlisted_url(url: &Url) -> bool {
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port_or_known_default() != Some(443)
    {
        return false;
    }
    let Some(host) = url
        .host_str()
        .map(|value| value.trim_end_matches('.').to_ascii_lowercase())
    else {
        return false;
    };
    GENERIC_ALLOWLIST
        .iter()
        .any(|allowed| host == *allowed || host.ends_with(&format!(".{allowed}")))
}

fn query_value(query: &str, wanted: &str) -> Option<String> {
    form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| key == wanted)
        .map(|(_, value)| value.into_owned())
}

async fn python_route_fallback(
    path: &str,
    query: &str,
    method: UpstreamMethod,
    origin: Option<&str>,
) -> Result<ProxyResponse, String> {
    eprintln!("[kitawatch][native-proxy] using Python compatibility fallback for {path}");
    let local_url = format!("http://127.0.0.1:8001{path}?{query}");
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(65))
        .build()
        .map_err(|error| format!("could not create Python fallback client: {error}"))?;
    let upstream = client
        .request(method.clone(), local_url)
        .send()
        .await
        .map_err(|error| format!("Python fallback unavailable: {error}"))?;
    let status =
        StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = upstream
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let body = if method == UpstreamMethod::HEAD {
        Bytes::new()
    } else {
        upstream
            .bytes()
            .await
            .map_err(|error| format!("Python fallback body failed: {error}"))?
    };
    Ok(cors_response(status, body, &content_type, origin))
}

async fn passthrough_route(
    path: &str,
    upstream_url: &str,
    referer: Option<&str>,
    query: &str,
    method: UpstreamMethod,
    origin: Option<&str>,
) -> ProxyResponse {
    match fetch_upstream(upstream_url, referer, None, 30, method.clone(), true).await {
        Ok(upstream) => {
            let status = upstream.status();
            if matches!(status.as_u16(), 403 | 429 | 503) {
                if let Ok(fallback) =
                    python_route_fallback(path, query, method.clone(), origin).await
                {
                    return fallback;
                }
            }
            let content_type = upstream
                .headers()
                .get(CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_string();
            let body = if method == UpstreamMethod::HEAD {
                Bytes::new()
            } else {
                match upstream.bytes().await {
                    Ok(bytes) => bytes,
                    Err(error) => {
                        eprintln!("[kitawatch][native-proxy] response body failed: {error}");
                        return cors_response(
                            StatusCode::BAD_GATEWAY,
                            Bytes::new(),
                            "text/plain; charset=utf-8",
                            origin,
                        );
                    }
                }
            };
            cors_response(
                StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
                body,
                &content_type,
                origin,
            )
        }
        Err(error) => {
            eprintln!("[kitawatch][native-proxy] {path} native request failed: {error}");
            if !error.contains("not allowlisted")
                && !error.contains("non-public")
                && !error.contains("only public HTTPS")
                && !error.contains("invalid upstream URL")
            {
                if let Ok(fallback) = python_route_fallback(path, query, method, origin).await {
                    return fallback;
                }
            }
            let status = if error.contains("allowlisted")
                || error.contains("non-public")
                || error.contains("only public HTTPS")
                || error.contains("invalid upstream URL")
            {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::BAD_GATEWAY
            };
            cors_response(
                status,
                Bytes::from_static(b"upstream request failed"),
                "text/plain; charset=utf-8",
                origin,
            )
        }
    }
}

async fn handle_legacy_route(
    path: &str,
    query: &str,
    method: UpstreamMethod,
    origin: Option<&str>,
) -> ProxyResponse {
    match path {
        "/cors" | "/fetch" => {
            let Some(url) = query_value(query, "u") else {
                return cors_response(
                    StatusCode::BAD_REQUEST,
                    Bytes::from_static(b"missing u parameter"),
                    "text/plain; charset=utf-8",
                    origin,
                );
            };
            let referer = query_value(query, "ref");
            let Ok(parsed) = validate_upstream_url(&url) else {
                return cors_response(
                    StatusCode::FORBIDDEN,
                    Bytes::from_static(b"invalid upstream URL"),
                    "text/plain; charset=utf-8",
                    origin,
                );
            };
            if !is_allowlisted_url(&parsed) {
                return cors_response(
                    StatusCode::FORBIDDEN,
                    Bytes::from_static(b"host not allowed"),
                    "text/plain; charset=utf-8",
                    origin,
                );
            }
            passthrough_route(path, &url, referer.as_deref(), query, method, origin).await
        }
        "/kwik" => {
            let Some(url) = query_value(query, "u") else {
                return cors_response(
                    StatusCode::BAD_REQUEST,
                    Bytes::from_static(b"missing u parameter"),
                    "text/plain; charset=utf-8",
                    origin,
                );
            };
            let Ok(parsed) = validate_upstream_url(&url) else {
                return cors_response(
                    StatusCode::FORBIDDEN,
                    Bytes::from_static(b"invalid upstream URL"),
                    "text/plain; charset=utf-8",
                    origin,
                );
            };
            if !is_allowlisted_url(&parsed) {
                return cors_response(
                    StatusCode::FORBIDDEN,
                    Bytes::from_static(b"host not allowed"),
                    "text/plain; charset=utf-8",
                    origin,
                );
            }
            passthrough_route(path, &url, Some("https://kwik.si/"), query, method, origin).await
        }
        "/ap" => {
            let keys = ["m", "q", "id", "sort", "page", "p"];
            let params: Vec<(&str, String)> = keys
                .iter()
                .filter_map(|key| query_value(query, key).map(|value| (*key, value)))
                .collect();
            if !params.iter().any(|(key, _)| *key == "m") {
                return cors_response(
                    StatusCode::BAD_REQUEST,
                    Bytes::from_static(b"missing m parameter"),
                    "text/plain; charset=utf-8",
                    origin,
                );
            }
            let sites = std::env::var("ANIMEPAHE_SITES").unwrap_or_else(|_| {
                "https://animepahe.com,https://animepahe.org,https://animepahe.pw".to_string()
            });
            for base in sites
                .split(',')
                .map(str::trim)
                .filter(|site| !site.is_empty())
            {
                let base = base.trim_end_matches('/');
                let Ok(mut target) = Url::parse(base) else {
                    continue;
                };
                if !is_allowlisted_url(&target) {
                    continue;
                }
                let encoded = {
                    let mut serializer = form_urlencoded::Serializer::new(String::new());
                    for (key, value) in &params {
                        serializer.append_pair(key, value);
                    }
                    serializer.finish()
                };
                target.set_path("/api");
                target.set_query(Some(&encoded));
                let target_string = target.to_string();
                let referer = format!("{base}/");
                match fetch_upstream(
                    &target_string,
                    Some(&referer),
                    None,
                    30,
                    UpstreamMethod::GET,
                    true,
                )
                .await
                {
                    Ok(response) if !matches!(response.status().as_u16(), 403 | 429 | 503) => {
                        let status = StatusCode::from_u16(response.status().as_u16())
                            .unwrap_or(StatusCode::BAD_GATEWAY);
                        let body = match response.bytes().await {
                            Ok(bytes) => bytes,
                            Err(_) => {
                                return cors_response(
                                    StatusCode::BAD_GATEWAY,
                                    Bytes::new(),
                                    "application/json",
                                    origin,
                                )
                            }
                        };
                        return cors_response(status, body, "application/json", origin);
                    }
                    _ => continue,
                }
            }
            match python_route_fallback("/ap", query, UpstreamMethod::GET, origin).await {
                Ok(response) => response,
                Err(_) => cors_response(
                    StatusCode::BAD_GATEWAY,
                    Bytes::from_static(b"animepahe mirrors unavailable"),
                    "application/json",
                    origin,
                ),
            }
        }
        _ => cors_response(
            StatusCode::NOT_FOUND,
            Bytes::from_static(b"not found"),
            "text/plain; charset=utf-8",
            origin,
        ),
    }
}

async fn fetch_python_fallback(
    path: &str,
    upstream_url: &str,
    referer: Option<&str>,
    origin: Option<&str>,
) -> Result<ProxyResponse, String> {
    eprintln!("[kitawatch][native-proxy] using Python compatibility fallback for {path}");
    // curl_cffi in the existing Python sidecar provides browser TLS
    // impersonation for hosts that reject the native Rust TLS fingerprint.
    // Keep this fallback for non-Range requests until provider parity is proven.
    // Keep the non-Send form serializer in a short scope so it is
    // dropped before this async function reaches its first await.
    let query_string = {
        let mut query = form_urlencoded::Serializer::new(String::new());
        query.append_pair("url", upstream_url);
        query.append_pair("referer", referer.unwrap_or_default());
        query.finish()
    };
    let route = if path == "/proxy_m3u8" {
        "/proxy_m3u8"
    } else {
        "/proxy_segment"
    };
    let local_url = format!("http://127.0.0.1:8001{route}?{query_string}");
    let client = python_fallback_client()?;
    let upstream = client
        .get(local_url)
        .timeout(Duration::from_secs(65))
        .send()
        .await
        .map_err(|error| format!("Python fallback unavailable: {error}"))?;
    let status =
        StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = upstream
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let body = upstream
        .bytes()
        .await
        .map_err(|error| format!("Python fallback body failed: {error}"))?;
    Ok(cors_response(status, body, &content_type, origin))
}

// Keep HTTP connection pools alive across HLS segment requests. A pool is
// keyed by the exact public DNS answer set used for its pinned resolver, so
// connection reuse never skips the per-request public-address validation.
fn upstream_client(host: &str, addresses: &[SocketAddr]) -> Result<reqwest::Client, String> {
    static CLIENTS: OnceLock<Mutex<HashMap<String, reqwest::Client>>> = OnceLock::new();

    let mut address_key = addresses.iter().map(ToString::to_string).collect::<Vec<_>>();
    address_key.sort_unstable();
    address_key.dedup();
    let cache_key = format!("{}|{}", host.to_ascii_lowercase(), address_key.join(","));
    let clients = CLIENTS.get_or_init(|| Mutex::new(HashMap::new()));

    if let Ok(cache) = clients.lock() {
        if let Some(client) = cache.get(&cache_key) {
            return Ok(client.clone());
        }
    }

    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .https_only(true)
        .no_proxy()
        .user_agent(USER_AGENT);
    if host.parse::<IpAddr>().is_err() {
        builder = builder.resolve_to_addrs(host, addresses);
    }
    let client = builder
        .build()
        .map_err(|error| format!("could not create upstream client: {error}"))?;

    if let Ok(mut cache) = clients.lock() {
        if cache.len() >= 64 {
            cache.clear();
        }
        if let Some(existing) = cache.get(&cache_key) {
            return Ok(existing.clone());
        }
        cache.insert(cache_key, client.clone());
    }

    Ok(client)
}

fn python_fallback_client() -> Result<reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .build()
                .map_err(|error| format!("could not create Python fallback client: {error}"))
        })
        .clone()
}

async fn fetch_upstream(
    raw_url: &str,
    referer: Option<&str>,
    range: Option<&str>,
    timeout_seconds: u64,
    method: UpstreamMethod,
    require_allowlist: bool,
) -> Result<reqwest::Response, String> {
    let mut current = validate_upstream_url(raw_url)?;
    for hop in 0..6 {
        if require_allowlist && !is_allowlisted_url(&current) {
            return Err("upstream host is not allowlisted".to_string());
        }
        let addresses = resolve_public_addresses(&current).await?;
        let host = current
            .host_str()
            .ok_or_else(|| "only public HTTPS upstream URLs are allowed".to_string())?;
        let client = upstream_client(host, &addresses)?;
        let mut request = client
            .request(method.clone(), current.clone())
            .timeout(Duration::from_secs(timeout_seconds));
        if let Some(referer) = referer.filter(|value| !value.is_empty()) {
            request = request.header(REFERER, referer);
        }
        if let Some(range) = range {
            request = request.header(RANGE, range);
        }

        let response = request
            .send()
            .await
            .map_err(|error| format!("upstream request failed: {error}"))?;

        if !matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            return Ok(response);
        }

        let Some(location) = response
            .headers()
            .get(LOCATION)
            .and_then(|value| value.to_str().ok())
        else {
            return Ok(response);
        };
        if hop == 5 {
            return Err("upstream redirect limit exceeded".to_string());
        }
        current = current
            .join(location)
            .map_err(|_| "invalid upstream redirect URL".to_string())?;
        validate_upstream_url(current.as_str())?;
        if require_allowlist && !is_allowlisted_url(&current) {
            return Err("redirect host is not allowlisted".to_string());
        }
    }

    Err("upstream redirect limit exceeded".to_string())
}

async fn resolve_public_addresses(url: &Url) -> Result<Vec<SocketAddr>, String> {
    let host = url
        .host_str()
        .ok_or_else(|| "only public HTTPS upstream URLs are allowed".to_string())?;

    let unbracketed_host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = unbracketed_host.parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err("upstream host resolves to a non-public address".to_string());
        }
        return Ok(vec![SocketAddr::new(ip, 443)]);
    }

    let addresses = tokio::net::lookup_host((host, 443))
        .await
        .map_err(|_| "upstream host could not be resolved".to_string())?
        .collect::<Vec<_>>();

    if addresses.is_empty() || addresses.iter().any(|address| !is_public_ip(address.ip())) {
        return Err("upstream host resolves to a non-public address".to_string());
    }

    Ok(addresses)
}

/// Validate URL syntax and reject non-HTTPS, userinfo, nonstandard ports,
/// and private literal IPs. Hostname DNS validation is performed per request
/// immediately before connecting and the resolved addresses are pinned.
pub fn validate_upstream_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "invalid upstream URL".to_string())?;
    let authority = raw
        .split_once("://")
        .map(|(_, rest)| rest.split(['/', '?', '#']).next().unwrap_or_default())
        .unwrap_or_default();

    if url.scheme() != "https"
        || url.host_str().is_none()
        || authority.contains('@')
        || url.port_or_known_default() != Some(443)
    {
        return Err("only public HTTPS upstream URLs are allowed".to_string());
    }

    if let Some(host) = url.host_str() {
        let host = host.trim_start_matches('[').trim_end_matches(']');
        if let Ok(ip) = host.parse::<IpAddr>() {
            if !is_public_ip(ip) {
                return Err("upstream host resolves to a non-public address".to_string());
            }
        }
    }

    Ok(url)
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_public_ipv4(ip),
        IpAddr::V6(ip) => is_public_ipv6(ip),
    }
}

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();

    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (a == 100 && (64..=127).contains(&b))
        || a == 0
        || (a == 192 && b == 0 && c == 0)
        || (a == 192 && b == 0 && c == 2)
        || (a == 192 && b == 88 && c == 99)
        || (a == 198 && (b == 18 || b == 19))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113)
        || a >= 240)
}

fn is_public_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_public_ipv4(mapped);
    }

    let segments = ip.segments();
    let global_unicast = (segments[0] & 0xe000) == 0x2000;
    let documentation = segments[0] == 0x2001 && segments[1] == 0x0db8;
    let special_purpose = segments[0] == 0x2001 && segments[1] <= 0x01ff;
    let six_to_four = segments[0] == 0x2002;
    let documentation_3fff = segments[0] == 0x3fff && (segments[1] & 0xf000) == 0;

    global_unicast
        && !documentation
        && !special_purpose
        && !six_to_four
        && !documentation_3fff
        && !ip.is_loopback()
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && (segments[0] & 0xfe00) != 0xfc00
        && (segments[0] & 0xffc0) != 0xfe80
}

fn local_resource_url(base: &Url, resource: &str, referer: Option<&str>) -> Result<String, String> {
    if resource.trim().to_ascii_lowercase().starts_with("data:") {
        return Ok(resource.to_string());
    }

    let target = base
        .join(resource)
        .map_err(|_| "invalid HLS resource URL".to_string())?;
    if target.scheme() != "https" {
        return Err("only HTTPS HLS resources can be proxied".to_string());
    }

    let mut query = form_urlencoded::Serializer::new(String::new());
    query.append_pair("url", target.as_str());
    query.append_pair("referer", referer.unwrap_or_default());
    Ok(format!("/proxy_segment?{}", query.finish()))
}

/// Rewrite HLS media lines and URI attributes through /proxy_segment.
pub fn rewrite_hls_playlist(
    playlist: &str,
    playlist_url: &str,
    referer: Option<&str>,
) -> Result<String, String> {
    let base = validate_upstream_url(playlist_url)
        .map_err(|_| "only public HTTPS playlists can be proxied".to_string())?;

    let mut rewritten = Vec::new();
    for original_line in playlist.lines() {
        let line = original_line.trim();
        if line.is_empty() {
            rewritten.push(String::new());
        } else if line.starts_with('#') {
            rewritten.push(rewrite_uri_attributes(line, &base, referer)?);
        } else {
            rewritten.push(local_resource_url(&base, line, referer)?);
        }
    }

    Ok(rewritten.join("\n"))
}

fn rewrite_uri_attributes(line: &str, base: &Url, referer: Option<&str>) -> Result<String, String> {
    let mut output = String::with_capacity(line.len() + 64);
    let mut rest = line;

    while let Some(start) = rest.find("URI=\"") {
        let value_start = start + 5;
        let value = &rest[value_start..];
        let Some(value_end) = value.find('"') else {
            output.push_str(rest);
            return Ok(output);
        };

        output.push_str(&rest[..value_start]);
        let resource = &value[..value_end];
        if resource.trim().to_ascii_lowercase().starts_with("data:") {
            output.push_str(resource);
        } else {
            output.push_str(&local_resource_url(base, resource, referer)?);
        }
        output.push('"');
        rest = &value[value_end + 1..];
    }

    output.push_str(rest);
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generic_allowlist_accepts_known_provider_hosts_and_subdomains() {
        for value in [
            "https://api.anify.tv/anime/1",
            "https://og.bakayaro.live/stream/abc",
            "https://animepahe.com/api",
            "https://nyaa.si/?page=rss",
        ] {
            let parsed = validate_upstream_url(value).unwrap();
            assert!(is_allowlisted_url(&parsed), "did not allow {value}");
        }
    }

    #[test]
    fn generic_allowlist_rejects_lookalike_and_unlisted_hosts() {
        for value in [
            "https://notanify.tv/anime/1",
            "https://anify.tv.attacker.example/anime/1",
            "https://unlisted.example/media.m3u8",
            "http://nyaa.si/",
        ] {
            let parsed = validate_upstream_url(value);
            assert!(
                parsed.as_ref().is_err() || !is_allowlisted_url(parsed.as_ref().unwrap()),
                "allowed {value}"
            );
        }
    }

    #[test]
    fn query_value_decodes_encoded_parameters() {
        assert_eq!(
            query_value("m=search&q=blue%20lock&id=abc", "q").as_deref(),
            Some("blue lock")
        );
        assert_eq!(query_value("m=search", "missing"), None);
    }

    #[test]
    fn accepts_public_https_hostname() {
        assert!(validate_upstream_url("https://cdn.example.com/master.m3u8").is_ok());
    }

    #[test]
    fn rejects_non_https_credentials_and_nonstandard_ports() {
        for value in [
            "http://cdn.example.com/master.m3u8",
            "https://user:pass@cdn.example.com/master.m3u8",
            "https://@cdn.example.com/master.m3u8",
            "https://cdn.example.com:8443/master.m3u8",
        ] {
            assert!(validate_upstream_url(value).is_err(), "accepted {value}");
        }
    }

    #[test]
    fn rejects_private_and_loopback_ip_literals() {
        for value in [
            "https://127.0.0.1/admin",
            "https://10.0.0.8/admin",
            "https://192.168.1.10/admin",
            "https://[::1]/admin",
            "https://[fc00::1]/admin",
            "https://[fe80::1]/admin",
            "https://[::ffff:127.0.0.1]/admin",
        ] {
            assert!(validate_upstream_url(value).is_err(), "accepted {value}");
        }
    }

    #[test]
    fn resolves_relative_root_relative_and_protocol_relative_resources() {
        let playlist = concat!(
            "#EXTM3U\n",
            "segment.ts\n",
            "/audio/track.m3u8\n",
            "//cdn.example.net/video/720.m3u8\n",
            "https://media.example.org/absolute.ts"
        );
        let result = rewrite_hls_playlist(
            playlist,
            "https://origin.example.com/path/master.m3u8",
            Some("https://origin.example.com/"),
        )
        .unwrap();

        assert!(result.contains("url=https%3A%2F%2Forigin.example.com%2Fpath%2Fsegment.ts"));
        assert!(result.contains("url=https%3A%2F%2Forigin.example.com%2Faudio%2Ftrack.m3u8"));
        assert!(result.contains("url=https%3A%2F%2Fcdn.example.net%2Fvideo%2F720.m3u8"));
        assert!(result.contains("url=https%3A%2F%2Fmedia.example.org%2Fabsolute.ts"));
    }

    #[test]
    fn rewrites_key_media_and_map_uri_attributes_but_preserves_data_uris() {
        let playlist = concat!(
            "#EXTM3U\n",
            "#EXT-X-KEY:METHOD=AES-128,URI=\"keys/key.bin\"\n",
            "#EXT-X-MEDIA:TYPE=AUDIO,URI=\"audio/en.m3u8\"\n",
            "#EXT-X-MAP:URI=\"init.mp4\"\n",
            "#EXT-X-KEY:METHOD=NONE,URI=\"data:text/plain;base64,AAAA\""
        );
        let result =
            rewrite_hls_playlist(playlist, "https://cdn.example.com/hls/master.m3u8", None)
                .unwrap();

        assert!(result.contains("URI=\"/proxy_segment?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fkeys%2Fkey.bin&referer=\""));
        assert!(result.contains("URI=\"/proxy_segment?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Faudio%2Fen.m3u8&referer=\""));
        assert!(result.contains(
            "URI=\"/proxy_segment?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Finit.mp4&referer=\""
        ));
        assert!(result.contains("URI=\"data:text/plain;base64,AAAA\""));
    }

    #[test]
    fn signed_query_parameters_survive_local_url_encoding() {
        let result = rewrite_hls_playlist(
            "signed.ts?token=abc&expires=123",
            "https://cdn.example.com/hls/master.m3u8",
            Some("https://provider.example/watch?id=7&lang=en"),
        )
        .unwrap();

        assert!(result.contains("token%3Dabc%26expires%3D123"));
        assert!(
            result.contains("referer=https%3A%2F%2Fprovider.example%2Fwatch%3Fid%3D7%26lang%3Den")
        );
    }

    #[test]
    fn rejects_non_https_playlist_base() {
        assert!(
            rewrite_hls_playlist("segment.ts", "http://cdn.example.com/master.m3u8", None).is_err()
        );
    }

    #[test]
    fn rejects_non_public_ipv4_and_ipv6_dns_answers() {
        for ip in [
            "0.0.0.0",
            "100.64.0.1",
            "192.0.2.10",
            "198.51.100.10",
            "203.0.113.10",
            "2001:db8::1",
            "fc00::1",
            "fe80::1",
        ] {
            let parsed = ip.parse::<IpAddr>().unwrap();
            assert!(!is_public_ip(parsed), "treated {ip} as public");
        }
    }
}
