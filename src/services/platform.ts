import { isTauri } from '@tauri-apps/api/core';

const DEFAULT_WEB_APP_URL = 'https://kitawatch.free.nf';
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

/** Canonical browser origin used by OAuth callbacks and deployment configuration. */
export const WEB_APP_ORIGIN = resolveWebAppOrigin(configuredWebAppUrl);
export const ANILIST_REDIRECT_URI = `${WEB_APP_ORIGIN}/?oauth_callback=anilist`;
export const DISCORD_REDIRECT_URI = `${WEB_APP_ORIGIN}/?oauth_callback=discord`;

export type OAuthProvider = 'anilist' | 'discord';

/** Use the local Vite origin for browser development; desktop builds retain
 * the production callback that hands the result back through kitawatch://. */
export function getOAuthRedirectUri(provider: OAuthProvider): string {
  const callback = `/?oauth_callback=${provider}`;
  if (
    !isDesktopApp() &&
    import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1'].includes(window.location.hostname)
  ) {
    return new URL(callback, window.location.origin).toString();
  }
  return provider === 'anilist' ? ANILIST_REDIRECT_URI : DISCORD_REDIRECT_URI;
}

/** Trust the production callback or this exact local Vite origin in dev. */
export function isAllowedWebOAuthCallbackOrigin(origin: string): boolean {
  if (origin === WEB_APP_ORIGIN) return true;
  return Boolean(
    !isDesktopApp() &&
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
