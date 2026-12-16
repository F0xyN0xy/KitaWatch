import { useEffect } from 'react';
import { completeLogin } from '@/services/authFlow';
import { completeDiscordOAuth } from '@/services/discordAuth';
import { isDesktopApp } from '@/services/platform';

/**
 * Handles OAuth redirects in the browser build. Desktop callbacks continue
 * through the registered kitawatch:// deep link handled by App.tsx.
 */
export default function OAuthCallbackHandler() {
  useEffect(() => {
    if (isDesktopApp()) return;

    const callbackUrl = new URL(window.location.href);
    const provider = callbackUrl.searchParams.get('oauth_callback');
    if (provider !== 'anilist' && provider !== 'discord') return;

    const rawUrl = callbackUrl.toString();
    const hasAniListToken =
      callbackUrl.searchParams.has('access_token') ||
      new URLSearchParams(callbackUrl.hash.replace(/^#/, '')).has('access_token');
    const hasDiscordCode = callbackUrl.searchParams.has('code');

    if ((provider === 'anilist' && !hasAniListToken) ||
        (provider === 'discord' && !hasDiscordCode)) {
      return;
    }

    // Remove credentials from the visible URL/history before processing them.
    window.history.replaceState({}, document.title, callbackUrl.pathname);

    if (provider === 'anilist') {
      void completeLogin(rawUrl).then((completed) => {
        if (!completed) console.warn('[kitawatch][oauth] Browser AniList callback was not completed.');
      }).catch((error: unknown) => {
        console.error('[kitawatch][oauth] Browser AniList callback failed.', {
          errorType: error instanceof Error ? error.name : typeof error,
        });
      });
      return;
    }

    void completeDiscordOAuth(rawUrl).then((completed) => {
      if (!completed) console.warn('[kitawatch][oauth] Browser Discord callback was not accepted.');
    }).catch((error: unknown) => {
      console.error('[kitawatch][oauth] Browser Discord callback failed.', {
        errorType: error instanceof Error ? error.name : typeof error,
      });
    });
  }, []);

  return null;
}
