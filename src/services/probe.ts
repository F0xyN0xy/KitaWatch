import { proxy, resolveApiUrl } from './api';
import type { StreamSource } from '@/types';
import { classifySourceKind, mediaResponseVerdict } from './sourceType';

/** Pre-play stream validation.
 *
 * Providers happily return stream URLs that 403/500 when the player actually
 * hits them. Probing marks each URL as playable or dead so the source list
 * can bury dead ones instead of letting the user click through them.
 *
 * Signed hosted gateway URLs are preferred for both HLS and MP4. The local
 * proxy remains a fallback for streams not accepted by the gateway. A 404/410
 * confirms a missing resource; timeouts and transient failures remain unknown.
 */

const CACHE_TTL_MS = 5 * 60_000;
// 8s — 4s produced false "dead" verdicts on busy proxy/hosts that play fine,
// which made live sources disappear from the list when late providers merged.
const TIMEOUT_MS = 8000;
const CONCURRENCY = 4;

const cache = new Map<string, { at: number; ok: boolean | undefined }>();
const inflight = new Map<string, Promise<boolean | undefined>>();

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

async function probeOne(s: StreamSource): Promise<boolean | undefined> {
  const kind = classifySourceKind(s.type, s.url);
  // An embed's HTTP status says nothing about playback (a 200 page may still
  // forbid framing), and an unknown URL is not media: neither gets a
  // "playable" verdict from a status code.
  if (kind === 'embed') return undefined;
  if (kind === 'unknown') return false;
  try {
    const gatewayUrl = s.gatewayUrl ? resolveApiUrl(s.gatewayUrl) : undefined;
    if (kind === 'hls') {
      // The gateway returns a rewritten manifest with signed child resources.
      const target = gatewayUrl ?? proxy.m3u8(s.url, s.referer ?? '');
      const res = await fetchWithTimeout(target);
      return mediaResponseVerdict('hls', res.status, res.headers.get('content-type'), await res.text());
    }
    // HEAD keeps the MP4 probe cheap and exercises the same gateway URL used by the player.
    const target = gatewayUrl ?? proxy.cors(s.url);
    const res = await fetchWithTimeout(target, { method: 'HEAD' });
    return mediaResponseVerdict('mp4', res.status, res.headers.get('content-type'));
  } catch {
    // A probe timeout/network error is not proof that the source is permanently
    // dead. Keep it selectable and let the actual player determine playback.
    return undefined;
  }
}

/** Probe one stream; cached per URL for a few minutes. undefined = unknown. */
export function probeStream(s: StreamSource): Promise<boolean | undefined> {
  const cacheKey = s.gatewayUrl ?? s.url;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return Promise.resolve(hit.ok);

  let p = inflight.get(cacheKey);
  if (!p) {
    p = probeOne(s).then((ok) => {
      // Cache only conclusive results. Inconclusive proxy errors/timeouts
      // should be eligible for another probe on the next discovery.
      if (ok !== undefined) cache.set(cacheKey, { at: Date.now(), ok });
      else cache.delete(cacheKey);
      inflight.delete(cacheKey);
      return ok;
    });
    inflight.set(cacheKey, p);
  }
  return p;
}

/** Probe a batch with a small concurrency pool. Resolves to url -> result. */
export async function probeAll(streams: StreamSource[]): Promise<Map<string, boolean | undefined>> {
  const out = new Map<string, boolean | undefined>();
  const queue = [...streams];
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    let s: StreamSource | undefined;
    while ((s = queue.shift())) {
      out.set(s.url, await probeStream(s));
    }
  });
  await Promise.all(workers);
  return out;
}
