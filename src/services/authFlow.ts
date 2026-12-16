import { useAuthStore } from '@/stores/authStore';
import { useAnimeStore } from '@/stores/animeStore';
import { anilist, exchangeAuthCode } from '@/services/anilist';
import { isAllowedWebOAuthCallbackOrigin, isDesktopApp, WEB_APP_ORIGIN } from '@/services/platform';

// Settings registers a notifier so login progress/errors are visible
let notifier: ((msg: string) => void) | null = null;
export function setAuthNotifier(fn: (msg: string) => void) {
  notifier = fn;
}
function notify(msg: string) {
  notifier?.(msg);
}

// Set true when the user clicks Connect; desktop App polls the deep-link plugin while true.
let pending = false;
export function markLoginPending(v: boolean) {
  pending = v;
}
export function isLoginPending() {
  return isDesktopApp() && pending;
}

async function finishWithToken(token: string): Promise<boolean> {
  notify('Fetching your AniList profile…');
  const { Viewer } = await anilist.viewer(token);
  useAuthStore.getState().setSession(token, {
    id: Viewer.id,
    name: Viewer.name,
    avatar: Viewer.avatar?.large ?? undefined,
  });
  notify(`Logged in as ${Viewer.name} — syncing favorites…`);
  const remote = await anilist.importFavorites(token, Viewer.name);
  useAnimeStore.getState().mergeFavorites(remote);
  notify(`Welcome, ${Viewer.name}!`);
  return true;
}

/** Complete AniList login from an implicit-grant callback, an auth-pin token,
 *  or a legacy authorization-code callback. */
export async function completeLogin(raw: string): Promise<boolean> {
  const input = raw.trim();
  if (!input) {
    notify('Nothing to submit');
    return false;
  }

  // Case 1: raw access token (paste from the anilist.co pin page)
  if (!input.includes('://') && !input.includes('=')) {
    const token = input.replace(/["'\s]/g, '');
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
      notify('That does not look like an AniList token — copy the long hex string from the pin page');
      markLoginPending(false);
      return false;
    }
    try {
      return await finishWithToken(token);
    } catch (e) {
      notify(e instanceof Error ? `That token didn't work: ${e.message}` : 'Token rejected');
      return false;
    } finally {
      markLoginPending(false);
    }
  }

  // Case 1b: AniList returns implicit-grant tokens in the URL fragment.
  if (input.includes('access_token=')) {
    try {
      const u = new URL(input);
      const allowedHosts = ['auth', 'anilist.co', 'www.anilist.co'];
      const trustedWebCallback = isAllowedWebOAuthCallbackOrigin(u.origin);
      const trustedProtocol = u.protocol === 'https:' || u.protocol === 'kitawatch:' || (u.protocol === 'http:' && trustedWebCallback);
      if (!trustedProtocol || (!trustedWebCallback && !allowedHosts.includes(u.hostname))) {
        notify('That is not a trusted AniList sign-in callback');
        return false;
      }
      const token =
        u.searchParams.get('access_token') ??
        new URLSearchParams(u.hash.replace(/^#/, '')).get('access_token');
      if (token) {
        try {
          return await finishWithToken(token);
        } catch (e) {
          notify(e instanceof Error ? `That token didn't work: ${e.message}` : 'Token rejected');
          return false;
        } finally {
          markLoginPending(false);
        }
      }
    } catch {
      // fall through to normal URL handling
    }
  }

  // Case 2: kitawatch://auth?code=... callback URL
  // Whitelist: only allow http(s) URLs and the app's deep-link scheme.
  const allowedProtocols = ['http:', 'https:', 'kitawatch:'];
  const allowedHosts = ['auth', new URL(WEB_APP_ORIGIN).hostname, 'anilist.co', 'graphql.anilist.co', 'www.anilist.co'];
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    notify('Could not parse that as a URL or token');
    return false;
  }
  if (!allowedProtocols.includes(url.protocol)) {
    notify('Invalid URL protocol');
    return false;
  }
  if (!allowedHosts.includes(url.hostname) && !isAllowedWebOAuthCallbackOrigin(url.origin)) {
    notify('That is not a KitaWatch auth callback URL');
    return false;
  }
  const code = url.searchParams.get('code');
  if (!code) {
    notify('No authorization code found in the URL');
    return false;
  }

  notify('Exchanging code with AniList (via local backend)…');
  try {
    const token = await exchangeAuthCode(code);
    return await finishWithToken(token);
  } catch (e) {
    notify(e instanceof Error ? e.message : 'Login failed');
    return false;
  } finally {
    markLoginPending(false);
  }
}
