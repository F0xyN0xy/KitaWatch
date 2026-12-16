import { isTauri } from '@tauri-apps/api/core';

const DESKTOP_CALLBACK_ORIGIN = 'https://kitawatch.free.nf';
const DEFAULT_WEB_APP_URL = 'https://kitawatch.foxynoxy.de';
const configuredWebAppUrl = import.meta.env?.VITE_APP_URL?.trim();

function resolveWebAppOrigin(value: string | undefined): string {
  if (!value) return DEFAULT_WEB_APP_URL;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return DEFAULT_WEB_APP_URL;
    return url.origin;
  } catch {
    return DEFAULT_WEB_APP_URL;
  }
}

/** Canonical browser origin used by the web build and its OAuth callbacks. */
export const WEB_APP_ORIGIN = resolveWebAppOrigin(configuredWebAppUrl);
export const ANILIST_REDIRECT_URI = `${WEB_APP_ORIGIN}/?oauth_callback=anilist`;
export const DISCORD_REDIRECT_URI = `${WEB_APP_ORIGIN}/?oauth_callback=discord`;
export const DESKTOP_ANILIST_REDIRECT_URI = `${DESKTOP_CALLBACK_ORIGIN}/?oauth_callback=anilist`;
export const DESKTOP_DISCORD_REDIRECT_URI = `${DESKTOP_CALLBACK_ORIGIN}/?oauth_callback=discord`;

export type OAuthProvider = 'anilist' | 'discord';

/**
 * Desktop OAuth returns through the existing free.nf landing page, which
 * forwards credentials to the app's kitawatch:// deep link. Browser OAuth
 * returns directly to the Cloudflare Pages origin. Local browser development
 * uses its own Vite origin.
 */
export function getOAuthRedirectUri(provider: OAuthProvider): string {
  if (isDesktopApp()) {
    return provider === 'anilist'
      ? DESKTOP_ANILIST_REDIRECT_URI
      : DESKTOP_DISCORD_REDIRECT_URI;
  }

  const callback = `/?oauth_callback=${provider}`;
  if (
    import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1'].includes(window.location.hostname)
  ) {
    return new URL(callback, window.location.origin).toString();
  }

  return provider === 'anilist' ? ANILIST_REDIRECT_URI : DISCORD_REDIRECT_URI;
}

/** Trust only the configured web callback, desktop landing page, or exact local Vite origin. */
export function isAllowedOAuthCallbackOrigin(origin: string): boolean {
  if (isDesktopApp()) return origin === DESKTOP_CALLBACK_ORIGIN;
  if (origin === WEB_APP_ORIGIN) return true;
  return Boolean(
    import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    origin === window.location.origin &&
    ['localhost', '127.0.0.1'].includes(window.location.hostname),
  );
}

export type BrowserNavigation = 'new-tab' | 'same-tab';

/** True only when the shared frontend is running inside the native Tauri shell. */
export function isDesktopApp(): boolean {
  return isTauri();
}

/**
 * Open an external URL using the native opener on desktop and browser
 * navigation on the web. OAuth flows can request same-tab navigation so the
 * configured callback returns to this application.
 */
export async function openExternalUrl(
  url: string,
  navigation: BrowserNavigation = 'new-tab',
): Promise<void> {
  if (isDesktopApp()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
    return;
  }

  if (navigation === 'same-tab') {
    window.location.assign(url);
    return;
  }

  const opened = window.open(url, '_blank', 'noopener,noreferrer');
  if (!opened) {
    throw new Error('The browser blocked the external window. Allow pop-ups and try again.');
  }
}
