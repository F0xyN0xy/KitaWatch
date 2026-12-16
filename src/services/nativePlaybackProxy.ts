import { isTauri } from '@tauri-apps/api/core';

let nativePlaybackProxyBaseUrl = '';

export function setNativePlaybackProxyBaseUrl(value: string): void {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || !parsed.port) {
      return;
    }
    nativePlaybackProxyBaseUrl = parsed.origin;
  } catch {
    // An unavailable or malformed native endpoint leaves the configured fallback active.
  }
}

export function getNativePlaybackProxyBaseUrl(): string {
  return nativePlaybackProxyBaseUrl;
}

/** Select the in-process Rust proxy on desktop and the configured hosted/local
 * proxy everywhere else. The Rust proxy is preferred on desktop; other clients use their configured proxy.
 */
export function getActiveProxyBaseUrl(fallback: string): string {
  if (isTauri()) {
    return (nativePlaybackProxyBaseUrl || fallback).replace(/\/$/, '');
  }

  // The native proxy uses a stable loopback port so the local Vite browser
  // can share it with the running desktop process. Production websites never
  // receive a loopback URL and continue to rely on hosted gateway URLs.
  if (
    import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1'].includes(window.location.hostname)
  ) {
    return 'http://127.0.0.1:8002';
  }

  try {
    const parsed = new URL(fallback);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    if (['localhost', '127.0.0.1', '::1'].includes(hostname)) return '';
    return fallback.replace(/\/$/, '');
  } catch {
    return '';
  }
}

export function requireActiveProxyBaseUrl(fallback: string): string {
  const baseUrl = getActiveProxyBaseUrl(fallback);
  if (!baseUrl) {
    throw new Error('This provider needs the local Rust proxy. Start the KitaWatch desktop app when using the browser build.');
  }
  return baseUrl;
}
