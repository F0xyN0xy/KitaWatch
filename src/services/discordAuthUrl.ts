import { isAllowedWebOAuthCallbackOrigin } from './platform.ts';

export interface DiscordAuthCallback {
  code: string;
}

/** Only accept the app's explicit Discord OAuth callbacks. */
export function parseDiscordAuthCallback(rawUrl: string): DiscordAuthCallback | null {
  try {
    const url = new URL(rawUrl);
    const isDesktopCallback =
      url.protocol === 'kitawatch:' &&
      url.hostname === 'auth' &&
      url.searchParams.get('provider') === 'discord';
    // Avoid evaluating browser/Tauri environment checks for a valid
    // custom-protocol desktop callback (Node tests have no browser window).
    const isWebCallback =
      !isDesktopCallback &&
      isAllowedWebOAuthCallbackOrigin(url.origin) &&
      url.searchParams.get('oauth_callback') === 'discord';

    if (!isDesktopCallback && !isWebCallback) return null;
    const code = url.searchParams.get('code');
    if (!code) return null;
    return { code };
  } catch {
    return null;
  }
}
