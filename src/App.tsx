import { useEffect, useState, lazy, Suspense } from 'react';
import type { ComponentType } from 'react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { isDesktopApp } from '@/services/platform';
import Sidebar from '@/components/layout/Sidebar';
import Header from '@/components/layout/Header';
import ErrorBoundary from '@/components/ui/ErrorBoundary';
import { completeLogin, isLoginPending } from '@/services/authFlow';
import { completeDiscordOAuth } from '@/services/discordAuth';
import { ensureGuestSession } from '@/services/guestSession';
import { initWindowState } from '@/services/windowState';
import { useUpdater } from '@/hooks/useUpdater';
import { useSettingsStore } from '@/stores/settingsStore';
import { Download, X } from 'lucide-react';
import packageJson from '../package.json';
import WhatsNewDialog from '@/components/WhatsNewDialog';

const APP_VERSION = packageJson.version;
const WHATS_NEW_EVENT = 'kitawatch:open-whats-new';

// Recover once from stale/missing hashed chunks after a deployment. The reload
// fetches the latest HTML and asset manifest; the session guard prevents loops.
const CHUNK_RELOAD_KEY = 'kitawatch:chunk-reload';

function lazyWithChunkRecovery<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      const module = await importer();
      try {
        sessionStorage.removeItem(CHUNK_RELOAD_KEY);
      } catch {
        // Storage may be unavailable; loading the page still takes priority.
      }
      return module;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isChunkLoadError =
        /failed to fetch dynamically imported module|loading chunk|module script|expected a javascript-or-wasm/i.test(
          message,
        );

      if (isChunkLoadError) {
        try {
          if (sessionStorage.getItem(CHUNK_RELOAD_KEY) !== '1') {
            sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
            window.location.reload();
          }
        } catch {
          // Fall through to the error boundary if storage/reload is unavailable.
        }
      }

      throw error;
    }
  });
}
// Route-level code splitting: each page is its own chunk, loaded on demand.
const Home = lazyWithChunkRecovery(() => import('@/pages/Home'));
const Browse = lazyWithChunkRecovery(() => import('@/pages/Browse'));
const Detail = lazyWithChunkRecovery(() => import('@/pages/Detail'));
const Watch = lazyWithChunkRecovery(() => import('@/pages/Watch'));
const MyList = lazyWithChunkRecovery(() => import('@/pages/MyList'));
const Settings = lazyWithChunkRecovery(() => import('@/pages/Settings'));
const Leaderboard = lazyWithChunkRecovery(() => import('@/pages/Leaderboard'));
const TermsPage = lazyWithChunkRecovery(() => import('@/pages/Legal').then((m) => ({ default: m.TermsPage })));
const PrivacyPage = lazyWithChunkRecovery(() => import('@/pages/Legal').then((m) => ({ default: m.PrivacyPage })));
const DmcaPage = lazyWithChunkRecovery(() => import('@/pages/Legal').then((m) => ({ default: m.DmcaPage })));

/** Prevent the native and plugin listeners from exchanging the same one-time code twice. */
const processedAuthCodes = new Set<string>();

/** kitawatch://auth?code=... — finish the OAuth handshake. Never log callback URLs or codes. */
async function handleAuthUrl(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    console.warn('[kitawatch][oauth] Ignored an invalid deep-link URL.');
    return;
  }

  const provider = url.searchParams.get('provider') ?? 'anilist';
  const code = url.searchParams.get('code');
  const token = new URLSearchParams(url.hash.replace(/^#/, '')).get('access_token');
  console.info('[kitawatch][oauth] Deep-link received', {
    protocol: url.protocol,
    host: url.hostname,
    provider,
    hasCode: Boolean(code),
    hasToken: Boolean(token),
    queryKeys: Array.from(url.searchParams.keys()),
  });

  if (url.protocol !== 'kitawatch:' || url.hostname !== 'auth') {
    console.warn('[kitawatch][oauth] Ignored a deep link with an unexpected scheme or host.');
    return;
  }
  if (provider === 'discord' && !code) {
    console.warn('[kitawatch][oauth] Discord callback has no authorization code.');
    return;
  }
  if (provider === 'anilist' && !token && !code) {
    console.warn('[kitawatch][oauth] AniList callback has neither an access token nor a legacy code.');
    return;
  }
  if (provider !== 'discord' && provider !== 'anilist') {
    console.warn('[kitawatch][oauth] Ignored a callback for an unknown provider.');
    return;
  }

  // This in-memory key prevents the native and plugin listeners processing a
  // callback twice. Never log the token or authorization code.
  const callbackCredential = token ?? code!;
  if (processedAuthCodes.has(callbackCredential)) {
    console.info('[kitawatch][oauth] Ignored a duplicate callback.');
    return;
  }
  processedAuthCodes.add(callbackCredential);

  try {
    if (provider === 'discord') {
      console.info('[kitawatch][oauth] Starting Discord code exchange.');
      const completed = await completeDiscordOAuth(rawUrl);
      console.info('[kitawatch][oauth] Discord code exchange finished', { completed });
      if (!completed) console.warn('[kitawatch][oauth] Discord callback parser rejected the callback.');
      return;
    }

    console.info('[kitawatch][oauth] Completing AniList token login.');
    await completeLogin(token ? rawUrl : `kitawatch://auth?code=${encodeURIComponent(code!)}`);
    console.info('[kitawatch][oauth] AniList login finished.');
  } catch (error) {
    processedAuthCodes.delete(callbackCredential);
    console.error(
      provider === 'discord'
        ? '[kitawatch][oauth] Discord code exchange failed.'
        : '[kitawatch][oauth] AniList login failed.',
      { errorType: error instanceof Error ? error.name : typeof error },
    );
  }
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const themeAccent = useSettingsStore((state) => state.themeAccent);
  const themeStyle = useSettingsStore((state) => state.themeStyle);

  useEffect(() => {
    document.title = isDesktopApp() ? 'KitaWatch' : 'KitaWatch Web — Beta';
  }, []);

  useEffect(() => {
    document.documentElement.dataset.themeAccent = themeAccent;
    document.documentElement.dataset.themeStyle = themeStyle;
  }, [themeAccent, themeStyle]);
  const watchMatch = location.pathname.match(/^\/watch\/([^/]+)\/([^/]+)\/?$/);
  const currentWatchRoute = watchMatch ? { id: watchMatch[1], episode: watchMatch[2] } : null;
  const [lastWatchRoute, setLastWatchRoute] = useState<{ id: string; episode: string } | null>(null);
  const [playerDismissed, setPlayerDismissed] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const isWatchRoute = currentWatchRoute !== null;
  const playerRoute = currentWatchRoute ?? (playerDismissed ? null : lastWatchRoute);

  useEffect(() => {
    if (currentWatchRoute) {
      setLastWatchRoute(currentWatchRoute);
      setPlayerDismissed(false);
    }
  }, [location.pathname]);

  const { state: updater, install, dismiss } = useUpdater();

  useEffect(() => {
    const seenKey = `kitawatch:whats-new-seen:${APP_VERSION}`;
    try {
      if (localStorage.getItem(seenKey) !== 'true') setWhatsNewOpen(true);
    } catch {
      // Storage may be unavailable in restricted environments; announcements remain manually accessible.
    }

    const openWhatsNew = () => setWhatsNewOpen(true);
    window.addEventListener(WHATS_NEW_EVENT, openWhatsNew);
    return () => window.removeEventListener(WHATS_NEW_EVENT, openWhatsNew);
  }, []);

  const closeWhatsNew = () => {
    try {
      localStorage.setItem(`kitawatch:whats-new-seen:${APP_VERSION}`, 'true');
    } catch {
      // Do not block app use if local storage is unavailable.
    }
    setWhatsNewOpen(false);
  };

  // Measure the shared shell during development without adding production console noise.
  useEffect(() => {
    if (import.meta.env.DEV && typeof performance !== 'undefined') {
      performance.mark('kitawatch:app-shell-committed');
      const navigationStart = performance.getEntriesByType('navigation')[0]?.startTime ?? 0;
      console.debug(
        `[kitawatch][startup-timing] React app shell committed in ${(performance.now() - navigationStart).toFixed(1)}ms`,
      );
    }
  }, []);

  useEffect(() => {
    void ensureGuestSession().catch((error) => {
      // Avoid logging provider responses or session details.
      console.error('[kitawatch][auth] Guest session initialization failed.', {
        errorType: error instanceof Error ? error.name : typeof error,
      });
    });
  }, []);

  useEffect(() => {
    let disposed = false;
    if (!isDesktopApp()) return;
    const cleanups: (() => void)[] = [];

    // Restore saved fullscreen state (no-op outside Tauri).
    void initWindowState();

    console.info('[kitawatch][oauth] Initializing deep-link listeners.');
    import('@tauri-apps/plugin-deep-link')
      .then(async (m) => {
        if (disposed) return;
        const current = await m.getCurrent();
        console.info('[kitawatch][oauth] Startup deep-link lookup finished', {
          hasCurrentUrl: Boolean(current?.length),
          urlCount: current?.length ?? 0,
        });
        current?.forEach((url) => void handleAuthUrl(url));
        const un = await m.onOpenUrl((urls) => {
          console.info('[kitawatch][oauth] Deep-link plugin event received', { urlCount: urls.length });
          urls.forEach((url) => void handleAuthUrl(url));
        });
        cleanups.push(un);
        console.info('[kitawatch][oauth] Deep-link plugin listener registered.');
      })
      .catch((error) => {
        console.error('[kitawatch][oauth] Deep-link plugin initialization failed.', {
          errorType: error instanceof Error ? error.name : typeof error,
        });
      });

    import('@tauri-apps/api/event')
      .then(async (eventApi) => {
        if (disposed) return;
        const un = await eventApi.listen<string[]>('deep-link://new-url', (e) => {
          console.info('[kitawatch][oauth] Native deep-link event received', {
            urlCount: e.payload?.length ?? 0,
          });
          e.payload?.forEach((url) => void handleAuthUrl(url));
        });
        cleanups.push(un);
        console.info('[kitawatch][oauth] Native deep-link event listener registered.');
      })
      .catch((error) => {
        console.error('[kitawatch][oauth] Native event listener registration failed.', {
          errorType: error instanceof Error ? error.name : typeof error,
        });
      });

    const poll = setInterval(() => {
      if (!isLoginPending() || disposed) return;
      import('@tauri-apps/plugin-deep-link')
        .then((m) => m.getCurrent())
        .then((urls) => urls?.forEach(handleAuthUrl))
        .catch(() => {});
    }, 2000);
    cleanups.push(() => clearInterval(poll));

    return () => {
      disposed = true;
      cleanups.forEach((fn) => fn());
    };
  }, []);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-ink-950 text-zinc-200">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header />
        <ErrorBoundary>
          <Suspense
            fallback={
              <div className="grid flex-1 place-items-center text-sm text-zinc-600">
                Loading…
              </div>
            }
          >
            <Routes location={location} key={location.pathname}>
                <Route path="/" element={<Home />} />
                <Route path="/browse" element={<Browse />} />
                <Route path="/anime/:id" element={<Detail />} />
                <Route path="/watch/:id/:episode" element={<div />} />
                <Route path="/my-list" element={<MyList />} />
                <Route path="/leaderboard" element={<Leaderboard />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/terms" element={<TermsPage />} />
                <Route path="/privacy" element={<PrivacyPage />} />
                <Route path="/dmca" element={<DmcaPage />} />
                <Route path="*" element={<Home />} />
            </Routes>
          </Suspense>
          {playerRoute && (
            <Suspense fallback={null}>
              <div
                className={
                  isWatchRoute
                    ? 'relative flex min-h-0 flex-1 flex-col'
                    : 'fixed bottom-4 right-4 z-40 flex max-h-[min(460px,calc(100vh-2rem))] w-[min(420px,calc(100vw-2rem))] flex-col overflow-y-auto rounded-xl bg-ink-950 shadow-2xl ring-1 ring-white/15'
                }
              >
                <div className={isWatchRoute ? 'hidden' : 'sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-white/10 bg-ink-900 px-3 py-2'}>
                  <span className="truncate text-xs font-semibold text-zinc-200">Playing in mini-player</span>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => navigate(`/watch/${playerRoute.id}/${playerRoute.episode}`)}
                      className="rounded-md bg-accent-600 px-2 py-1 text-xs font-medium text-white hover:bg-accent-500"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => setPlayerDismissed(true)}
                      aria-label="Close mini-player and stop playback"
                      title="Close mini-player and stop playback"
                      className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-white/10 hover:text-white"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <Watch id={playerRoute.id} episode={playerRoute.episode} />
              </div>
            </Suspense>
          )}
        </ErrorBoundary>
      </div>
      <WhatsNewDialog open={whatsNewOpen} appVersion={APP_VERSION} onClose={closeWhatsNew} />
      {/* Updates download in the background; installation waits for an explicit restart. */}
      {(updater.kind === 'downloading' ||
        updater.kind === 'ready' ||
        updater.kind === 'installing' ||
        updater.kind === 'installed') && (
        <div className="fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-xl bg-ink-850 px-4 py-3 shadow-2xl ring-1 ring-accent-500/40">
          <Download className="h-4 w-4 text-accent-400" />
          <p className="text-sm text-zinc-200">
            {updater.kind === 'downloading'
              ? `Downloading KitaWatch v${updater.version} in the background…`
              : updater.kind === 'ready'
                ? `KitaWatch v${updater.update.version} is ready to install`
                : updater.kind === 'installing'
                  ? 'Installing update…'
                  : 'Update installed — restart KitaWatch to finish.'}
          </p>
          {updater.kind === 'ready' && (
            <button
              onClick={install}
              className="rounded-lg bg-accent-600 px-3 py-1 text-xs font-medium text-white hover:bg-accent-500"
            >
              Restart to update
            </button>
          )}
          {(updater.kind === 'ready' || updater.kind === 'installed') && (
            <button onClick={dismiss} aria-label="Later" title="Later" className="text-zinc-500 hover:text-zinc-200">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
