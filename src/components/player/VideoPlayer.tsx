import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Artplayer from 'artplayer';
import { invoke } from '@tauri-apps/api/core';
import { isDesktopApp, openExternalUrl } from '@/services/platform';
import { Download } from 'lucide-react';
import Hls from 'hls.js';
import type { AudioType, StreamSource, SubtitleTrack } from '@/types';
import { api, proxy, resolveApiUrl } from '@/services/api';
import { useIntroSkip } from '@/hooks/useIntroSkip';
import { useSettingsStore } from '@/stores/settingsStore';
import { useHistoryStore } from '@/stores/historyStore';
import { pushProgress } from '@/services/progressSync';
import { recordPlaybackProgress } from '@/services/watchEvents';
import { getForwardPlaybackDelta } from '@/services/watchTime';
import { peekAnimeInfo } from '@/services/info';
import { classifySourceKind, isDirectMedia, subtitleFormat } from '@/services/sourceType';
import { sanitizeSubtitleMarkup } from '@/services/subtitleMarkup';

/* ASS subtitles via JASSub (libass WASM), loaded as an ES module only when needed. */
const JASSUB_BASE = 'https://cdn.jsdelivr.net/npm/jassub@1/dist/';
let jassubLoader: Promise<void> | null = null;

function loadJassub(): Promise<void> {
  if (!jassubLoader) {
    jassubLoader = (async () => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `${JASSUB_BASE}jassub.css`;
      document.head.appendChild(link);

      // JASSUB ships as an ES module. Loading it through a classic script tag
      // causes "Cannot use import statement outside a module".
      const module = await import(/* @vite-ignore */ `${JASSUB_BASE}jassub.js`);
      const JASSub = module.default ?? module.JASSub ?? module.JASSUB;
      if (typeof JASSub !== 'function') {
        throw new Error('JASSUB module did not expose its constructor');
      }
      (Artplayer as unknown as { JASSub: unknown }).JASSub = JASSub;
    })();
  }
  return jassubLoader;
}

function jassubPlugin(subUrl: string) {
  return function (this: Artplayer) {
    const { JASSub } = Artplayer as unknown as {
      JASSub?: new (...args: unknown[]) => { destroy(): void };
    };
    if (!JASSub) return;
    const option = this.option as unknown as { video: HTMLVideoElement };
    const renderer = new JASSub({
      video: option.video,
      subUrl,
      workerUrl: `${JASSUB_BASE}jassub-worker.js`,
      wasmUrl: `${JASSUB_BASE}jassub-worker.wasm`,
      legacyWasmUrl: `${JASSUB_BASE}jassub-worker-legacy.js`,
      offscreenRender: false,
      onError: () => {},
    });
    Object.defineProperty(this, 'destroy', {
      value: () => renderer.destroy(),
    });
  };
}

const SUBTITLE_LANGUAGE_NAMES: Record<string, string> = {
  ar: 'Arabic', de: 'German', en: 'English', es: 'Spanish', fr: 'French',
  hi: 'Hindi', it: 'Italian', ja: 'Japanese', ko: 'Korean', nl: 'Dutch',
  pl: 'Polish', pt: 'Portuguese', ru: 'Russian', tr: 'Turkish', uk: 'Ukrainian',
  zh: 'Chinese',
};

function subtitleLanguageCode(value: string): string {
  const clean = value.trim().toLowerCase();
  if (/^[a-z]{2}(?:-[a-z]{2})?$/.test(clean)) return clean.split('-')[0];
  const entry = Object.entries(SUBTITLE_LANGUAGE_NAMES).find(
    ([, name]) => name.toLowerCase() === clean,
  );
  return entry?.[0] ?? clean.slice(0, 2);
}

function subtitleLanguageLabel(code: string): string {
  const clean = code.trim().toLowerCase();
  return SUBTITLE_LANGUAGE_NAMES[clean] ?? clean.toUpperCase();
}

interface Props {
  source: StreamSource;
  animeId: string;
  audio?: AudioType;
  episodeNumber: number;
  subtitles?: SubtitleTrack[];
  poster?: string;
  autoplayNext: boolean;
  hasNextEpisode: boolean;
  onEnded: () => void;
  onFatal: () => void;
  compact?: boolean;
}

/**
 * Dispatches on the *established* source kind. Each kind has its own
 * component so hooks, effects and cleanup never mix: switching between
 * iframe / HLS / MP4 unmounts the previous player completely.
 *
 *  embed       -> <EmbedPlayer>   (iframe, provider-approved embed only)
 *  hls | mp4   -> <MediaPlayer>   (ArtPlayer + HLS.js)
 *  unknown     -> <UnsupportedSource> (never handed to ArtPlayer)
 */
export default function VideoPlayer(props: Props) {
  const kind = classifySourceKind(props.source.type, props.source.url);
  if (kind === 'embed') {
    return <EmbedPlayer source={props.source} onFatal={props.onFatal} />;
  }
  if (isDirectMedia(kind)) {
    return <MediaPlayer key={kind} {...props} kind={kind} />;
  }
  return <UnsupportedSource source={props.source} onFatal={props.onFatal} />;
}

/** Generate a UUID v4 in WebViews that expose getRandomValues but not randomUUID. */
function createPlaybackUuid(): string {
  const cryptoApi = globalThis.crypto;

  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  if (typeof cryptoApi?.getRandomValues !== 'function') {
    throw new Error('Secure random number generation is unavailable in this environment.');
  }

  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
  return [
    hex.slice(0, 4).join(''),
    hex.slice(4, 6).join(''),
    hex.slice(6, 8).join(''),
    hex.slice(8, 10).join(''),
    hex.slice(10, 16).join(''),
  ].join('-');
}

const FRAME_CLASS = 'relative w-full overflow-hidden rounded-xl bg-black ring-1 ring-white/10';

async function openExternal(url: string) {
  await openExternalUrl(url);
}

/* ---------------------------------------------------------------------- */
/* Iframe embeds                                                           */
/* ---------------------------------------------------------------------- */

function EmbedPlayer({ source, onFatal }: Pick<Props, 'source' | 'onFatal'>) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);

  // New source -> reset state. On unmount, blank the frame so the embedded
  // page stops playing audio immediately instead of waiting for GC.
  useEffect(() => {
    setLoaded(false);
    const frame = frameRef.current;
    return () => {
      if (frame) frame.src = 'about:blank';
    };
  }, [source.url, source.gatewayUrl]);

  let host = source.url;
  try {
    host = new URL(source.url).host;
  } catch {
    /* keep raw url */
  }

  return (
    <div className={FRAME_CLASS}>
      <div className="aspect-video w-full">
        <iframe
          ref={frameRef}
          key={source.url}
          src={source.url}
          title={`Video player (${host})`}
          className="h-full w-full border-0 bg-black"
          allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
          referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-forms allow-presentation allow-popups allow-popups-to-escape-sandbox"
          onLoad={(event) => {
            setLoaded(true);
            const frame = event.currentTarget;
            console.info('[KitaWatch iframe debug] load event', {
              src: frame.src,
              host,
              sandbox: frame.getAttribute('sandbox'),
              allow: frame.getAttribute('allow'),
              referrerPolicy: frame.referrerPolicy,
              loadedAt: new Date().toISOString(),
            });
          }}
          onError={(event) => {
            console.error('[KitaWatch iframe debug] iframe error event', {
              src: event.currentTarget.src,
              host,
              sandbox: event.currentTarget.getAttribute('sandbox'),
              allow: event.currentTarget.getAttribute('allow'),
              referrerPolicy: event.currentTarget.referrerPolicy,
              failedAt: new Date().toISOString(),
            });
            onFatal();
          }}
        />
      </div>
      {/* The browser fires `load` even when it replaced the page with a
          "refused to connect" error (X-Frame-Options / CSP frame-ancestors),
          so a load event can't prove the embed works. Keep an escape hatch
          visible instead of guessing. */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 bg-ink-900 px-3 py-2 text-xs text-zinc-500">
        <span>
          {loaded ? 'Embedded player' : 'Loading embedded player'} ﾂｷ {host}. Blank? The provider may
          block embedding.
        </span>
        <span className="flex gap-3">
          <button
            type="button"
            className="text-zinc-300 hover:text-white"
            onClick={() => void openExternal(source.url)}
          >
            Open in browser
          </button>
          <button type="button" className="text-zinc-300 hover:text-white" onClick={onFatal}>
            Try another source
          </button>
        </span>
      </div>
      <details className="border-t border-white/5 px-3 py-2 text-xs text-zinc-400">
        <summary className="cursor-pointer select-none">Iframe debug info</summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 break-all">
          <dt>Host</dt><dd>{host}</dd>
          <dt>URL</dt><dd>{source.url}</dd>
          <dt>Sandbox</dt><dd>{frameRef.current?.getAttribute('sandbox') ?? '(not set)'}</dd>
          <dt>Allow</dt><dd>{frameRef.current?.getAttribute('allow') ?? '(not set)'}</dd>
          <dt>Referrer policy</dt><dd>{frameRef.current?.referrerPolicy ?? '(not set)'}</dd>
          <dt>Iframe load event</dt><dd>{loaded ? 'Fired (does not guarantee playback)' : 'Not fired yet'}</dd>
        </dl>
        <p className="mt-2 text-zinc-500">
          Details and errors from inside a cross-origin embed are hidden by the browser.
          Check DevTools Console and Network for the provider&apos;s own errors.
        </p>
      </details>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Unsupported (media type not established)                                */
/* ---------------------------------------------------------------------- */

function UnsupportedSource({ source, onFatal }: Pick<Props, 'source' | 'onFatal'>) {
  // Such a source is never playable: mark it failed so Watch moves on.
  const fatalRef = useRef(onFatal);
  fatalRef.current = onFatal;
  useEffect(() => {
    fatalRef.current();
  }, [source.url]);

  return (
    <div className={FRAME_CLASS}>
      <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-sm font-medium text-zinc-200">This source can&apos;t be played here</p>
        <p className="max-w-md text-xs text-zinc-500">
          {source.unsupportedReason ??
            'The provider returned a web page, not a video stream or an embeddable player.'}
        </p>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Direct media (HLS / MP4) via ArtPlayer                                  */
/* ---------------------------------------------------------------------- */

function MediaPlayer({
  source,
  kind,
  animeId,
  audio = 'sub',
  episodeNumber,
  subtitles,
  poster,
  autoplayNext,
  hasNextEpisode,
  onEnded,
  onFatal,
  compact = false,
}: Props & { kind: 'hls' | 'mp4' }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const switchingRef = useRef(false);
  const switchSequenceRef = useRef(0);
  const progressCommittedRef = useRef(false);
  const failedRef = useRef(false);
  const flushPlaybackProgressRef = useRef<(() => void) | null>(null);
  const currentEpisodeRef = useRef({ animeId, episodeNumber });
  const loadedSourceKeyRef = useRef(`${kind}|${source.url}|${source.gatewayUrl ?? ''}|${source.referer ?? ''}|${animeId}|${episodeNumber}`);
  const [art, setArt] = useState<Artplayer | null>(null);
  const [subtitleSettingsHost, setSubtitleSettingsHost] = useState<HTMLElement | null>(null);
  const [subtitleSettingsOpen, setSubtitleSettingsOpen] = useState(false);
  const [selectedSubtitleIndex, setSelectedSubtitleIndex] = useState(0);
  const [externalSubtitles, setExternalSubtitles] = useState<SubtitleTrack[]>([]);
  const [subtitleSearchState, setSubtitleSearchState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [subtitleSearchRevision, setSubtitleSearchRevision] = useState(0);
  const manualSubtitleSelectionRef = useRef(false);
  const [subtitleNotice, setSubtitleNotice] = useState('');
  const [downloadState, setDownloadState] = useState<{ busy: boolean; message: string }>({ busy: false, message: '' });
  const subtitleEnabled = useSettingsStore((s) => s.subtitleEnabled);
  const preferredSubtitleLanguage = useSettingsStore((s) => s.preferredSubtitleLanguage);
  const subtitleFontSize = useSettingsStore((s) => s.subtitleFontSize);
  const subtitleColor = useSettingsStore((s) => s.subtitleColor);
  const subtitleFontFamily = useSettingsStore((s) => s.subtitleFontFamily);
  const subtitleBold = useSettingsStore((s) => s.subtitleBold);
  const subtitleOutline = useSettingsStore((s) => s.subtitleOutline);
  const setSubtitleEnabled = useSettingsStore((s) => s.setSubtitleEnabled);
  const setSubtitleFontSize = useSettingsStore((s) => s.setSubtitleFontSize);
  const setSubtitleColor = useSettingsStore((s) => s.setSubtitleColor);
  const setSubtitleFontFamily = useSettingsStore((s) => s.setSubtitleFontFamily);
  const setSubtitleBold = useSettingsStore((s) => s.setSubtitleBold);
  const setSubtitleOutline = useSettingsStore((s) => s.setSubtitleOutline);
  // Latest callbacks without re-creating the player instance
  const callbacks = useRef({ onEnded, onFatal, autoplayNext, hasNextEpisode });
  callbacks.current = { onEnded, onFatal, autoplayNext, hasNextEpisode };
  // Subtitles/poster are read when the player is created; a background
  // provider merge replacing the array must not rebuild a playing player.
  const latest = useRef({ subtitles, poster, source });
  latest.current = { subtitles, poster, source };
  const skips = useIntroSkip(animeId, episodeNumber);
  const availableSubtitles = useMemo(
    () => [...(subtitles ?? []), ...externalSubtitles],
    [subtitles, externalSubtitles],
  );
  const preferredLanguageCode = preferredSubtitleLanguage === 'auto'
    ? (navigator.language?.split('-')[0]?.toLowerCase() || 'en')
    : preferredSubtitleLanguage.toLowerCase();

  useEffect(() => {
    manualSubtitleSelectionRef.current = false;
    setSelectedSubtitleIndex(0);
    setSubtitleNotice('');
    setDownloadState({ busy: false, message: '' });
  }, [source.url, source.gatewayUrl, animeId, episodeNumber]);

  useEffect(() => {
    setExternalSubtitles([]);
    setSubtitleSearchState('idle');
  }, [animeId, episodeNumber]);

  const downloadEpisode = async () => {
    if (!isDesktopApp()) {
      setDownloadState({ busy: false, message: 'Episode downloads are only available in the desktop app.' });
      return;
    }
    if (kind !== 'mp4' || downloadState.busy) return;
    setDownloadState({ busy: true, message: 'Downloading窶ｦ' });
    try {
      const useGateway = !!source.gatewayUrl;
      const savedPath = await invoke<string>('download_episode', {
        url: useGateway ? resolveApiUrl(source.gatewayUrl!) : source.url,
        filename: `anime-${animeId}-episode-${episodeNumber}`,
        referer: useGateway ? null : source.referer ?? null,
      });
      setDownloadState({ busy: false, message: `Saved to ${savedPath}` });
    } catch (error) {
      setDownloadState({ busy: false, message: error instanceof Error ? error.message : String(error) });
    }
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const playbackInitStartedAt = performance.now();
    let firstPlayingLogged = false;
    // `cancelled` guards asynchronous subtitle/plugin callbacks if the source
    // changes or the component unmounts while they are still running.
    let cancelled = false;
    let instance: Artplayer | null = null;
    // AniList progress should update when a viewer reaches 80% of an episode,
    // not only when the media emits its ended event.
    // Accumulate small forward-playback deltas and sync them incrementally.
    // The database stores progress across sessions and deduplicates each batch.
    let lastObservedTime: number | null = null;
    let pendingWatchedSeconds = 0;
    let pendingProgressBatch: {
      clientEventId: string;
      sessionId: string;
      animeId: number;
      episodeNumber: number;
      positionSeconds: number;
      watchedSecondsDelta: number;
      episodeDurationSeconds: number;
    } | null = null;
    let progressSyncInFlight = false;
    let lastProgressSyncAttemptAt = 0;
    const playbackSessionId = createPlaybackUuid();
    let flushPlaybackProgress: (() => void) | null = null;
    // Listeners wired after art creation; cleaned up by the effect return.
    const disposers: (() => void)[] = [];
    const hlsRecoveryTimers: ReturnType<typeof setTimeout>[] = [];

    const fail = () => {
      if (failedRef.current || cancelled || switchingRef.current) return;
      failedRef.current = true;
      callbacks.current.onFatal();
    };

    const sub = latest.current.subtitles?.[0];
    const subType = sub ? subtitleFormat(sub.url) : null;

    // In desktop and local-browser development, prefer the Rust proxy over
    // the hosted gateway. This avoids browser CORS failures on gateway URLs
    // while keeping production web playback on the hosted relay.
    const localMediaUrl = kind === 'hls'
      ? proxy.m3u8(source.url, source.referer ?? '')
      : source.url;
    const mediaUrl = localMediaUrl !== source.url
      ? localMediaUrl
      : source.gatewayUrl
        ? resolveApiUrl(source.gatewayUrl)
        : source.url;

    const init = () => {
      // Create the player immediately. Subtitle retrieval runs independently in
      // the subtitle effect below and must never block video startup.
      if (cancelled || !containerRef.current) return;

      const created = new Artplayer({
        container: containerRef.current,
        url: mediaUrl,
        poster: latest.current.poster,
        type: kind === 'hls' ? 'm3u8' : 'mp4',
        autoplay: true,
        volume: 0.8,
        theme: '#9333ea',
        screenshot: true,
        setting: true,
        controls: [{
          name: 'kitawatch-subtitles',
          index: 10,
          position: 'right',
          html: '<span style="font-size:12px;font-weight:700;letter-spacing:.02em">CC</span>',
          tooltip: 'Subtitle settings',
          click: () => setSubtitleSettingsOpen((open) => !open),
        }],
        subtitleOffset: true,
        pip: true,
        fullscreen: true,
        playbackRate: true,
        aspectRatio: true,
        // KitaWatch handles shortcuts below so behavior is consistent across browsers.
        hotkey: false,
        customType: {
          m3u8: (video, url) => {
            // The hosted gateway already rewrites master/nested playlists and
            // signs every child resource. Use it first; desktop retains the
            // local proxy fallback while browsers try the direct URL.
            const activeSource = latest.current.source;
            const localUrl = proxy.m3u8(activeSource.url, activeSource.referer ?? '');
            const finalUrl = localUrl !== activeSource.url
              ? localUrl
              : activeSource.gatewayUrl
                ? resolveApiUrl(activeSource.gatewayUrl)
                : url;
            if (Hls.isSupported()) {
              hlsRef.current?.destroy();
              const nextHls = new Hls({ maxBufferLength: 30, enableWorker: true });
              hlsRef.current = nextHls;
              nextHls.on(Hls.Events.MANIFEST_PARSED, () => {
                console.info('[KitaWatch][playback-hls]', {
                  event: 'manifest-parsed',
                  provider: activeSource.provider ?? null,
                  server: activeSource.server ?? null,
                  elapsedMs: Math.round(performance.now() - playbackInitStartedAt),
                });
              });
              let networkRecoveryAttempts = 0;
              let mediaRecoveryAttempts = 0;
              nextHls.on(Hls.Events.FRAG_BUFFERED, () => {
                // A successfully buffered fragment proves the connection has
                // recovered; allow a later independent outage its own retries.
                networkRecoveryAttempts = 0;
                mediaRecoveryAttempts = 0;
              });
              nextHls.on(Hls.Events.ERROR, (_e, data) => {
                const networkDetails = data?.networkDetails;
                const getResponseHeader = (name: string): string | null => {
                  if (networkDetails instanceof XMLHttpRequest) {
                    return networkDetails.getResponseHeader(name);
                  }
                  if (networkDetails instanceof Response) {
                    return networkDetails.headers.get(name);
                  }
                  return null;
                };

                console.warn('[KitaWatch][playback-hls-error]', {
                  provider: activeSource.provider ?? null,
                  server: activeSource.server ?? null,
                  fatal: data?.fatal ?? false,
                  type: data?.type ?? null,
                  details: data?.details ?? null,
                  httpStatus: data?.response?.code ?? null,
                  gatewayError: getResponseHeader('x-kitawatch-playback-error'),
                  upstreamStatus: getResponseHeader('x-kitawatch-upstream-status'),
                });
                if (!data?.fatal || hlsRef.current !== nextHls) return;

                // Permanent client/provider denials (for example HTTP 403) will
                // not improve by restarting the same HLS request. Move to the
                // next source immediately; retry only transient rate-limit or
                // timeout responses.
                const httpStatus = data.response?.code;
                if (httpStatus != null && httpStatus >= 400 && httpStatus < 500 &&
                    ![408, 425, 429].includes(httpStatus)) {
                  fail();
                  return;
                }

                // HLS.js can often recover temporary CDN/network failures without
                // abandoning a source that has already started playing.
                if (
                  data.type === Hls.ErrorTypes.NETWORK_ERROR &&
                  networkRecoveryAttempts < 2
                ) {
                  networkRecoveryAttempts += 1;
                  const attempt = networkRecoveryAttempts;
                  console.info('[KitaWatch][playback-hls-recovery]', {
                    kind: 'network',
                    attempt,
                    provider: activeSource.provider ?? null,
                    server: activeSource.server ?? null,
                  });
                  hlsRecoveryTimers.push(setTimeout(() => {
                    if (!cancelled && hlsRef.current === nextHls) nextHls.startLoad();
                  }, 700 * attempt));
                  return;
                }

                if (
                  data.type === Hls.ErrorTypes.MEDIA_ERROR &&
                  mediaRecoveryAttempts < 2
                ) {
                  mediaRecoveryAttempts += 1;
                  const attempt = mediaRecoveryAttempts;
                  console.info('[KitaWatch][playback-hls-recovery]', {
                    kind: 'media',
                    attempt,
                    provider: activeSource.provider ?? null,
                    server: activeSource.server ?? null,
                  });
                  hlsRecoveryTimers.push(setTimeout(() => {
                    if (!cancelled && hlsRef.current === nextHls) nextHls.recoverMediaError();
                  }, 350 * attempt));
                  return;
                }

                fail();
              });
              nextHls.loadSource(finalUrl);
              nextHls.attachMedia(video);
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
              video.src = finalUrl;
            } else {
              fail();
            }
          },
        },
      });
      instance = created;
      setArt(created);
      const player = created;
      console.info('[KitaWatch][playback-player]', {
        event: 'created',
        provider: latest.current.source.provider ?? null,
        server: latest.current.source.server ?? null,
        mediaType: kind,
        elapsedMs: Math.round(performance.now() - playbackInitStartedAt),
      });

      // Use one predictable shortcut map instead of ArtPlayer's built-in hotkeys.
      // Only handle keys while the pointer or keyboard focus is inside this player.
      const isEditableTarget = (target: EventTarget | null): boolean => {
        if (!(target instanceof HTMLElement)) return false;
        return target.isContentEditable || Boolean(
          target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'),
        );
      };
      const onPlayerKeyDown = (event: KeyboardEvent) => {
        if (
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          isEditableTarget(event.target)
        ) return;

        const playerRoot = player.template.$player;
        if (!playerRoot.matches(':hover') && !playerRoot.contains(document.activeElement)) return;

        const key = event.key.toLowerCase();
        // Space should still activate a focused button in the player controls.
        if (
          (key === ' ' || event.code === 'Space') &&
          event.target instanceof HTMLElement &&
          event.target.closest('button, a, [role="button"]')
        ) return;

        let handled = true;
        switch (key) {
          case 'f':
            player.fullscreen = !player.fullscreen;
            break;
          case ' ':
          case 'k':
            if (player.video.paused) {
              void player.video.play().catch(() => {
                /* Playback can be blocked by the webview until user interaction. */
              });
            } else {
              player.video.pause();
            }
            break;
          case 'arrowleft':
            player.currentTime = Math.max(0, player.currentTime - 5);
            break;
          case 'arrowright': {
            const duration = player.duration;
            const next = player.currentTime + 5;
            player.currentTime = Number.isFinite(duration) ? Math.min(duration, next) : next;
            break;
          }
          case 'arrowup':
            player.muted = false;
            player.volume = Math.min(1, player.volume + 0.1);
            break;
          case 'arrowdown':
            player.volume = Math.max(0, player.volume - 0.1);
            break;
          case 'm':
            player.muted = !player.muted;
            break;
          case 'escape':
            if (player.fullscreen) {
              player.fullscreen = false;
            } else {
              handled = false;
            }
            break;
          default:
            handled = false;
        }

        if (handled) {
          event.preventDefault();
          event.stopPropagation();
        }
      };
      document.addEventListener('keydown', onPlayerKeyDown);
      disposers.push(() => document.removeEventListener('keydown', onPlayerKeyDown));

      // ASS subtitles: render via JASSub (native tracks only do VTT/SRT)
      if (sub && subType === 'ass') {
        loadJassub()
          .then(() => {
            if (!cancelled) {
              const localSubtitleUrl = proxy.segment(sub.url, source.referer ?? '');
              const subtitleUrl = localSubtitleUrl !== sub.url
                ? localSubtitleUrl
                : sub.gatewayUrl
                  ? resolveApiUrl(sub.gatewayUrl)
                  : proxy.cors(sub.url);
              player.plugins.add(jassubPlugin(subtitleUrl));
            }
          })
          .catch(() => {
            setSubtitleNotice('Could not load ASS/SSA subtitles. Try another track or source.');
          });
      }

      // Fatal error on MP4 playback too
      player.video.addEventListener('error', fail);
      disposers.push(() => player.video.removeEventListener('error', fail));

      const onVideoEnded = () => {
        if (switchingRef.current) return;
        // Episode finished: make sure the final position is on AniList even
        // when autoplay is off (the next episode's onMeta would cover it
        // otherwise, but only if the user clicks through).
        pushProgress(Number(currentEpisodeRef.current.animeId), currentEpisodeRef.current.episodeNumber, peekAnimeInfo(currentEpisodeRef.current.animeId)?.isAdult);
        if (callbacks.current.autoplayNext && callbacks.current.hasNextEpisode) callbacks.current.onEnded();
      };
      player.on('video:ended', onVideoEnded);
      disposers.push(() => player.off('video:ended', onVideoEnded));

      // A URL switch reuses this player instance for the next episode.
      const onRestart = () => {
        failedRef.current = false;
        progressCommittedRef.current = false;
        lastObservedTime = null;
        pendingWatchedSeconds = 0;
      };
      player.on('restart', onRestart);
      disposers.push(() => player.off('restart', onRestart));

      // remember fullscreen across sessions. Webviews reject programmatic
      // fullscreen without a user gesture, so restore on the first
      // interaction instead of at mount.
      const onFullscreenChange = (state: boolean) => {
        useSettingsStore.getState().setLastFullscreen(state);
      };
      player.on('fullscreen', onFullscreenChange);
      disposers.push(() => player.off('fullscreen', onFullscreenChange));

      // Choosing PiP overrides a remembered fullscreen state. Without this,
      // the next player instance can unexpectedly force the app fullscreen.
      const onEnterPictureInPicture = () => {
        useSettingsStore.getState().setLastFullscreen(false);
      };
      player.video.addEventListener('enterpictureinpicture', onEnterPictureInPicture);
      disposers.push(() => player.video.removeEventListener('enterpictureinpicture', onEnterPictureInPicture));

      const tryRestoreFullscreen = () => {
        const s = useSettingsStore.getState();
        if (document.pictureInPictureElement === player.video) {
          player.off('video:play', tryRestoreFullscreen);
          player.off('click', tryRestoreFullscreen);
          return;
        }
        if (s.rememberFullscreen && s.lastFullscreen) {
          try {
            player.fullscreen = true;
          } catch {
            /* rejected without a gesture 窶・stay windowed */
          }
        }
        player.off('video:play', tryRestoreFullscreen);
        player.off('click', tryRestoreFullscreen);
      };
      player.on('video:play', tryRestoreFullscreen);
      player.on('click', tryRestoreFullscreen);
      disposers.push(() => {
        player.off('video:play', tryRestoreFullscreen);
        player.off('click', tryRestoreFullscreen);
      });

      // resume where the user left off (same anime + episode only;
      // near-start and near-end positions start fresh by design).
      const resumeEntry = useHistoryStore
        .getState()
        .entries.find((e) => e.animeId === Number(animeId) && e.episode === episodeNumber);
      const resumeAt =
        resumeEntry?.position != null &&
        resumeEntry?.duration != null &&
        resumeEntry.position > 15 &&
        resumeEntry.position < resumeEntry.duration - 30
          ? resumeEntry.position
          : null;
      const onMeta = () => {
        // Restore the resume point once the media metadata is available.
        // AniList progress is updated only by the video:ended handler above;
        // starting an episode must not mark it as watched.
        if (resumeAt != null) player.currentTime = resumeAt;
      };
      player.video.addEventListener('loadedmetadata', onMeta, { once: true });
      disposers.push(() => player.video.removeEventListener('loadedmetadata', onMeta));

      // save position 窶・throttled to ~every 10s, plus a final save on
      // pause/ended so the resume point is fresh.
      let lastPosSave = 0;
      const savePosition = (force = false) => {
        const now = Date.now();
        if (!force && now - lastPosSave < 10_000) return;
        lastPosSave = now;
        const d = player.duration;
        if (!d || Number.isNaN(d)) return;
        useHistoryStore
          .getState()
          .updatePosition(Number(currentEpisodeRef.current.animeId), currentEpisodeRef.current.episodeNumber, player.currentTime, d);
      };
      const syncPlaybackProgress = () => {
        const duration = player.duration;
        if (!Number.isFinite(duration) || duration < 60 || duration > 10800) return;

        if (!pendingProgressBatch) {
          const delta = Math.floor(pendingWatchedSeconds);
          if (delta < 1) return;
          pendingWatchedSeconds -= delta;
          pendingProgressBatch = {
            clientEventId: createPlaybackUuid(),
            sessionId: playbackSessionId,
            animeId: Number(currentEpisodeRef.current.animeId),
            episodeNumber: currentEpisodeRef.current.episodeNumber,
            positionSeconds: Math.max(0, Math.min(Math.floor(player.currentTime), Math.floor(duration))),
            watchedSecondsDelta: delta,
            episodeDurationSeconds: Math.round(duration),
          };
        }

        if (progressSyncInFlight || Date.now() - lastProgressSyncAttemptAt < 10_000) return;
        const batch = pendingProgressBatch;
        if (!batch) return;

        progressSyncInFlight = true;
        lastProgressSyncAttemptAt = Date.now();
        void recordPlaybackProgress(batch)
          .then(() => {
            if (pendingProgressBatch === batch) pendingProgressBatch = null;
            progressSyncInFlight = false;
            if (pendingWatchedSeconds >= 15) syncPlaybackProgress();
          })
          .catch((error: unknown) => {
            // Keep the same event ID and payload for a safe retry. If the
            // server committed but the response was lost, the RPC deduplicates it.
            progressSyncInFlight = false;
            console.warn('[KitaWatch] Could not sync playback progress.', {
              errorType: error instanceof Error ? error.name : typeof error,
            });
          });
      };
      flushPlaybackProgress = syncPlaybackProgress;
      flushPlaybackProgressRef.current = syncPlaybackProgress;

      const onFirstPlaying = () => {
        if (firstPlayingLogged) return;
        firstPlayingLogged = true;
        console.info('[KitaWatch][playback-player]', {
          event: 'first-playing',
          provider: latest.current.source.provider ?? null,
          server: latest.current.source.server ?? null,
          mediaType: kind,
          timeToPlayingMs: Math.round(performance.now() - playbackInitStartedAt),
        });
      };
      const onWaiting = () => {
        console.debug('[KitaWatch][playback-player]', {
          event: 'waiting',
          provider: latest.current.source.provider ?? null,
          server: latest.current.source.server ?? null,
          currentTimeSeconds: Math.round(player.currentTime),
        });
      };
      const onMediaError = () => {
        console.warn('[KitaWatch][playback-media-error]', {
          provider: latest.current.source.provider ?? null,
          server: latest.current.source.server ?? null,
          mediaErrorCode: player.video.error?.code ?? null,
          mediaErrorMessage: player.video.error?.message ?? null,
        });
      };
      const onTime = () => {
        if (switchingRef.current) return;
        const currentTime = player.currentTime;
        if (lastObservedTime !== null) {
          pendingWatchedSeconds += getForwardPlaybackDelta(
            lastObservedTime,
            currentTime,
            player.video.paused,
            player.video.seeking,
          );
        }
        lastObservedTime = currentTime;

        savePosition();
        if (pendingWatchedSeconds >= 15) syncPlaybackProgress();

        const duration = player.duration;
        if (
          !progressCommittedRef.current &&
          !player.video.seeking &&
          Number.isFinite(duration) &&
          duration > 0 &&
          currentTime / duration >= 0.8
        ) {
          progressCommittedRef.current = true;
          pushProgress(Number(currentEpisodeRef.current.animeId), currentEpisodeRef.current.episodeNumber, peekAnimeInfo(currentEpisodeRef.current.animeId)?.isAdult);
        }
      };
      const onPlay = () => {
        if (switchingRef.current) return;
        lastObservedTime = player.currentTime;
        // Retry a batch that may have failed just before the player was paused.
        syncPlaybackProgress();
      };
      const onStop = () => {
        if (switchingRef.current) return;
        savePosition(true);
        lastObservedTime = null;
        syncPlaybackProgress();
      };
      const onSeeking = () => {
        // A seek breaks the continuity of watched-time measurement.
        lastObservedTime = null;
      };
      const onSeeked = () => {
        lastObservedTime = player.currentTime;
      };
      player.video.addEventListener('playing', onFirstPlaying);
      player.video.addEventListener('waiting', onWaiting);
      player.video.addEventListener('error', onMediaError);
      player.video.addEventListener('timeupdate', onTime);
      player.video.addEventListener('play', onPlay);
      player.video.addEventListener('pause', onStop);
      player.video.addEventListener('ended', onStop);
      player.video.addEventListener('seeking', onSeeking);
      player.video.addEventListener('seeked', onSeeked);
      disposers.push(() => {
        player.video.removeEventListener('playing', onFirstPlaying);
        player.video.removeEventListener('waiting', onWaiting);
        player.video.removeEventListener('error', onMediaError);
        player.video.removeEventListener('timeupdate', onTime);
        player.video.removeEventListener('play', onPlay);
        player.video.removeEventListener('pause', onStop);
        player.video.removeEventListener('ended', onStop);
        player.video.removeEventListener('seeking', onSeeking);
        player.video.removeEventListener('seeked', onSeeked);
      });
    };

    void init();

    // Cleanup is registered synchronously here 窶・never from inside the async
    // init (React ignores a function returned from a promise).
    return () => {
      flushPlaybackProgress?.();
      flushPlaybackProgressRef.current = null;
      cancelled = true;
      for (const timer of hlsRecoveryTimers) clearTimeout(timer);
      for (const dispose of disposers) dispose();
      hlsRef.current?.destroy();
      hlsRef.current = null;
      // destroy(true) empties the container. destroy(false) only tagged the
      // old DOM with a CSS class and left it behind, so every source switch
      // stacked another dead player in the container.
      instance?.destroy(true);
      instance = null;
      setArt(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  // Switch URLs on the existing ArtPlayer instance instead of replacing its
  // video element. Native PiP is attached to that element, so it can continue
  // showing the next episode in the same floating window.
  useEffect(() => {
    if (!art) return;
    const nextKey = `${kind}|${source.url}|${source.gatewayUrl ?? ''}|${source.referer ?? ''}|${animeId}|${episodeNumber}`;
    if (loadedSourceKeyRef.current === nextKey) return;
    loadedSourceKeyRef.current = nextKey;
    const switchSequence = ++switchSequenceRef.current;

    flushPlaybackProgressRef.current?.();
    const previousEpisode = currentEpisodeRef.current;
    const nextEpisode = { animeId, episodeNumber };
    const episodeChanged =
      previousEpisode.animeId !== nextEpisode.animeId ||
      previousEpisode.episodeNumber !== nextEpisode.episodeNumber;

    const previousTime = art.currentTime;
    const oldDuration = art.duration;
    if (oldDuration > 0 && Number.isFinite(oldDuration)) {
      useHistoryStore.getState().updatePosition(
        Number(previousEpisode.animeId),
        previousEpisode.episodeNumber,
        art.currentTime,
        oldDuration,
      );
    }

    switchingRef.current = true;
    failedRef.current = false;
    progressCommittedRef.current = false;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    const localNextUrl = kind === 'hls'
      ? proxy.m3u8(source.url, source.referer ?? '')
      : source.url;
    const nextUrl = localNextUrl !== source.url
      ? localNextUrl
      : source.gatewayUrl
        ? resolveApiUrl(source.gatewayUrl)
        : source.url;
    void art.switchUrl(nextUrl).then(() => {
      if (switchSequence !== switchSequenceRef.current) return;
      currentEpisodeRef.current = nextEpisode;
      switchingRef.current = false;
      if (episodeChanged) {
        const resumeEntry = useHistoryStore.getState().entries.find(
          (entry) => entry.animeId === Number(animeId) && entry.episode === episodeNumber,
        );
        const resumeAt =
          resumeEntry?.position != null &&
          resumeEntry?.duration != null &&
          resumeEntry.position > 15 &&
          resumeEntry.position < resumeEntry.duration - 30
            ? resumeEntry.position
            : null;
        if (resumeAt != null) art.currentTime = resumeAt;
      } else {
        art.currentTime = previousTime;
      }
      void art.video.play().catch(() => {
        /* The WebView may still require a user gesture to resume playback. */
      });
    }).catch((error: unknown) => {
      if (switchSequence !== switchSequenceRef.current) return;
      switchingRef.current = false;
      console.warn('[KitaWatch] Could not switch to the next stream URL:', error);
      callbacks.current.onFatal();
    });
    return () => {
      switchSequenceRef.current += 1;
    };
  }, [art, kind, source.url, source.gatewayUrl, source.referer, animeId, episodeNumber]);

  // Keep the styling operation in one place so it can be reapplied after
  // ArtPlayer switches subtitle tracks (switch() resets track styling).
  const applySubtitleAppearance = (player: Artplayer) => {
    const settings = useSettingsStore.getState();
    player.subtitle.show = settings.subtitleEnabled;
    player.subtitle.style({
      color: settings.subtitleColor,
      fontSize: `${compact ? Math.min(settings.subtitleFontSize, 18) : settings.subtitleFontSize}px`,
      fontFamily: settings.subtitleFontFamily,
      fontWeight: settings.subtitleBold ? 'bold' : 'normal',
      textShadow: settings.subtitleOutline
        ? '-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000, 0 0 5px #000'
        : '0 0 5px #000',
    });
  };

  // Apply persisted subtitle visibility and appearance without recreating the player.
  useEffect(() => {
    if (!art) return;
    try {
      applySubtitleAppearance(art);
    } catch {
      setSubtitleNotice('Subtitle styling is unavailable for this stream.');
    }
  }, [art, compact, subtitleEnabled, subtitleFontSize, subtitleColor, subtitleFontFamily, subtitleBold, subtitleOutline]);

  // Search OpenSubtitles in the background when the selected source does not
  // already provide the viewer's preferred language. Video startup never waits
  // for this request; search results become additional selectable tracks.
  useEffect(() => {
    if (!subtitleEnabled) {
      setSubtitleSearchState('idle');
      return;
    }

    const providerPreferredIndex = (subtitles ?? []).findIndex(
      (track) => subtitleLanguageCode(track.lang) === preferredLanguageCode,
    );
    if (providerPreferredIndex >= 0 && !manualSubtitleSelectionRef.current) {
      setSelectedSubtitleIndex(providerPreferredIndex);
    }
    if (providerPreferredIndex >= 0 && subtitleSearchRevision === 0) {
      setExternalSubtitles([]);
      setSubtitleSearchState('ready');
      return;
    }

    let cancelled = false;
    setSubtitleSearchState('loading');
    void api.searchSubtitles(animeId, episodeNumber, audio).then((response) => {
      if (cancelled) return;
      const tracks: SubtitleTrack[] = response.results.map((result) => ({
        url: resolveApiUrl(`/subtitles/${result.fileId}/content`),
        lang: subtitleLanguageLabel(result.language),
        source: 'opensubtitles',
        format: 'srt',
        release: result.release,
        fileId: result.fileId,
      }));
      setExternalSubtitles(tracks);
      setSubtitleSearchState('ready');

      if (!manualSubtitleSelectionRef.current && providerPreferredIndex < 0 && tracks.length > 0) {
        const preferredIndex = response.results.findIndex(
          (result) =>
            subtitleLanguageCode(result.language) === preferredLanguageCode &&
            (result.episodeMatch || result.score >= 30),
        );
        const englishIndex = response.results.findIndex(
          (result) =>
            subtitleLanguageCode(result.language) === 'en' &&
            (result.episodeMatch || result.score >= 30),
        );
        const selected = preferredIndex >= 0 ? preferredIndex : englishIndex;
        if (selected >= 0) {
          setSelectedSubtitleIndex((subtitles?.length ?? 0) + selected);
        } else if (!subtitles?.length) {
          // Keep unverified candidates available for manual selection, but do
          // not automatically apply a subtitle with a weak episode match.
          setSelectedSubtitleIndex(-1);
        }
      }
    }).catch((error: unknown) => {
      if (cancelled) return;
      console.warn('[KitaWatch] OpenSubtitles search failed:', error);
      setSubtitleSearchState('error');
    });

    return () => {
      cancelled = true;
    };
  }, [
    animeId,
    episodeNumber,
    audio,
    preferredLanguageCode,
    subtitleEnabled,
    subtitles,
    source.url,
    source.gatewayUrl,
    subtitleSearchRevision,
  ]);

  // Keep the live player in sync when the app moves between full-page and
  // floating mini-player mode without rebuilding the video element.
  useEffect(() => {
    if (!art) return;
    // Do not open the settings panel when entering normal player mode.
    // Only close it when switching into compact mode.
    if (compact) art.setting.show = false;

    const playerElement = art.template.$player;
    const settingsControl =
      playerElement.querySelector<HTMLElement>('.art-control-setting');
    if (settingsControl) settingsControl.style.display = compact ? 'none' : '';

    const controls = art.controls as unknown as Record<string, HTMLElement | undefined>;
    const subtitleControl = controls['kitawatch-subtitles'];
    if (subtitleControl) subtitleControl.style.display = compact ? 'none' : '';
  }, [art, compact]);

  // Load the selected track through the direct URL first, then the local
  // playback proxy. Blob URLs avoid cross-origin subtitle requests and work
  // with providers whose subtitle host blocks CORS.
  // ArtPlayer's switch API accepts URL + format, not a third language arg.
  useEffect(() => {
    if (!art || !availableSubtitles.length) return;
    const track = availableSubtitles[selectedSubtitleIndex];
    if (!track) return;
    const type = track.format ?? subtitleFormat(track.url);
    if (type === 'ass' || type === 'ssa') {
      if (selectedSubtitleIndex !== 0) setSubtitleNotice('Switching to another ASS/SSA track is not supported yet.');
      return;
    }
    let cancelled = false;
    let blobUrl: string | null = null;
    let activeController: AbortController | null = null;
    const loadTrack = async () => {
      const primarySubtitleUrl = track.gatewayUrl
        ? resolveApiUrl(track.gatewayUrl)
        : track.url;
      const localSubtitleUrl = track.source === 'opensubtitles'
        ? track.url
        : proxy.segment(track.url, source.referer ?? '');
      const subtitleCandidates = localSubtitleUrl !== track.url
        ? [localSubtitleUrl, primarySubtitleUrl]
        : [primarySubtitleUrl];
      for (const candidate of subtitleCandidates) {
        activeController = new AbortController();
        const timeoutId = window.setTimeout(() => activeController?.abort(), 4000);
        try {
          const response = await fetch(candidate, { signal: activeController.signal });
          if (!response.ok) continue;
          const safeText = sanitizeSubtitleMarkup(await response.text());
          if (cancelled) return;
          const blobType = type === 'srt' ? 'application/x-subrip' : 'text/vtt';
          blobUrl = URL.createObjectURL(new Blob([safeText], { type: blobType }));
          art.subtitle.switch(blobUrl, {
            type: type === 'srt' ? 'srt' : 'vtt',
            name: track.lang || `Subtitle ${selectedSubtitleIndex + 1}`,
            escape: false,
          });
          // ArtPlayer resets subtitle CSS when a new track is switched in.
          // Reapply the latest persisted settings after every track change.
          applySubtitleAppearance(art);
          setSubtitleNotice('');
          return;
        } catch {
          // Try the proxy fallback after a direct CORS/network failure or timeout.
        } finally {
          window.clearTimeout(timeoutId);
          activeController = null;
        }
        if (cancelled) return;
      }
      if (!cancelled) setSubtitleNotice(`Could not load ${track.lang || 'the selected subtitle track'} from this provider.`);
    };
    void loadTrack();
    return () => {
      cancelled = true;
      activeController?.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [art, availableSubtitles, selectedSubtitleIndex]);

  // Mount subtitle controls inside ArtPlayer's fullscreen subtree.
  useEffect(() => {
    const playerElement = art?.template.$player;
    if (compact || !playerElement) {
      setSubtitleSettingsHost(null);
      return;
    }
    const host = document.createElement('div');
    host.className = 'pointer-events-none absolute inset-0 z-[90]';
    playerElement.appendChild(host);
    setSubtitleSettingsHost(host);
    return () => {
      setSubtitleSettingsHost(null);
      host.remove();
    };
  }, [art, compact]);

  // intro/outro skip buttons (AniSkip data). Only visible while the
  // playhead is inside the skip window 窶・no permanent button clutter.
  // Keyed on the player *instance* (state), because the instance is created
  // asynchronously and a ref read here would usually still be null.
  // No data (AniSkip 404) simply means no buttons.
  useEffect(() => {
    // The player itself is the fullscreen element. Appending overlays to the
    // outer React container leaves them outside the fullscreen subtree, so
    // attach skip buttons to ArtPlayer's own root instead.
    const playerElement = art?.template.$player;
    if (!playerElement || !skips) return;
    const specs = [
      { interval: skips.op, label: 'Skip intro' },
      { interval: skips.ed, label: 'Skip outro' },
    ];
    const btns: { interval: { start: number; end: number }; el: HTMLButtonElement }[] = [];
    for (const spec of specs) {
      const interval = spec.interval;
      if (!interval) continue;
      const btn = document.createElement('button');
      btn.textContent = spec.label;
      btn.className =
        'absolute bottom-24 right-4 z-40 rounded-lg bg-black/70 px-3 py-1.5 text-sm text-white hover:bg-black/90';
      btn.style.display = 'none';
      btn.onclick = () => {
        art.currentTime = interval.end;
        btn.style.display = 'none';
      };
      playerElement.appendChild(btn);
      btns.push({ interval, el: btn });
    }
    const update = () => {
      const t = art.currentTime;
      for (const b of btns) {
        b.el.style.display = t >= b.interval.start && t < b.interval.end ? '' : 'none';
      }
    };
    update();
    art.video.addEventListener('timeupdate', update);
    return () => {
      art.video.removeEventListener('timeupdate', update);
      for (const b of btns) b.el.remove();
    };
  }, [skips, art]);

  return (
    <div className={FRAME_CLASS}>
      <div ref={containerRef} className="aspect-video w-full" />
      {!compact && isDesktopApp() && kind === 'mp4' && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/5 bg-ink-900 px-3 py-2">
          <button
            type="button"
            onClick={() => void downloadEpisode()}
            disabled={downloadState.busy}
            className="inline-flex items-center gap-2 rounded-lg bg-accent-600 px-3 py-2 text-xs font-medium text-white transition hover:bg-accent-500 disabled:cursor-not-allowed disabled:opacity-60"
            title="Save this direct MP4 file for offline playback"
          >
            <Download className="h-3.5 w-3.5" />
            {downloadState.busy ? 'Downloading窶ｦ' : 'Download MP4'}
          </button>
          {downloadState.message && (
            <p role="status" aria-live="polite" className="min-w-0 flex-1 break-all text-xs text-zinc-400">
              {downloadState.message}
            </p>
          )}
          {!downloadState.message && (
            <p className="text-xs text-zinc-500">Direct MP4 only ﾂｷ max 2 GiB</p>
          )}
        </div>
      )}
      {!compact && subtitleSettingsHost && subtitleSettingsOpen && createPortal(
        <div className="pointer-events-auto absolute bottom-12 right-3 z-[100]">
            <div className="w-72 max-w-[calc(100vw-2rem)] space-y-3 rounded-xl bg-black/90 p-4 text-sm text-white shadow-2xl ring-1 ring-white/20">
              <label className="flex items-center justify-between gap-3">
                <span>Subtitles</span>
                <input type="checkbox" checked={subtitleEnabled} onChange={(event) => setSubtitleEnabled(event.target.checked)} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-zinc-300">Subtitle track</span>
                <select
                  value={availableSubtitles.length ? selectedSubtitleIndex : -1}
                  disabled={availableSubtitles.length === 0}
                  onChange={(event) => {
                    manualSubtitleSelectionRef.current = true;
                    setSelectedSubtitleIndex(Number(event.target.value));
                    setSubtitleNotice('');
                  }}
                  className="w-full rounded-md bg-zinc-800 px-2 py-2 text-white disabled:opacity-50"
                >
                  {availableSubtitles.length === 0 && <option value={-1}>No subtitle tracks found</option>}
                  {availableSubtitles.length > 0 && selectedSubtitleIndex < 0 && <option value={-1}>Choose a subtitle…</option>}
                  {availableSubtitles.map((track, index) => (
                    <option key={`${track.url}-${index}`} value={index}>
                      {track.lang || `Subtitle ${index + 1}`}{track.release ? ` — ${track.release}` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="flex justify-between text-xs text-zinc-300"><span>Text size</span><span>{subtitleFontSize}px</span></span>
                <input type="range" min="14" max="40" step="2" value={subtitleFontSize} onChange={(event) => setSubtitleFontSize(Number(event.target.value))} className="w-full accent-purple-500" />
              </label>
              <label className="flex items-center justify-between gap-3">
                <span>Text color</span>
                <input aria-label="Subtitle text color" type="color" value={subtitleColor} onChange={(event) => setSubtitleColor(event.target.value)} className="h-8 w-10 cursor-pointer rounded bg-zinc-800 p-0.5" />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-zinc-300">Font</span>
                <select value={subtitleFontFamily} onChange={(event) => setSubtitleFontFamily(event.target.value)} className="w-full rounded-md bg-zinc-800 px-2 py-2 text-white">
                  <option value="Arial, sans-serif">Arial</option>
                  <option value="Verdana, sans-serif">Verdana</option>
                  <option value="Tahoma, sans-serif">Tahoma</option>
                  <option value="Georgia, serif">Georgia</option>
                  <option value="monospace">Monospace</option>
                </select>
              </label>
              <label className="flex items-center justify-between gap-3">
                <span>Bold text</span>
                <input type="checkbox" checked={subtitleBold} onChange={(event) => setSubtitleBold(event.target.checked)} />
              </label>
              <label className="flex items-center justify-between gap-3">
                <span>Dark text outline</span>
                <input type="checkbox" checked={subtitleOutline} onChange={(event) => setSubtitleOutline(event.target.checked)} />
              </label>
              {subtitleSearchState === 'loading' && <p role="status" className="text-xs text-zinc-400">Searching OpenSubtitles…</p>}
              {subtitleSearchState === 'error' && <p role="status" className="text-xs text-amber-300">External subtitle search is unavailable. Check the API configuration or try again.</p>}
              {subtitleSearchState === 'ready' && externalSubtitles.length > 0 && <p className="text-xs text-zinc-500">{externalSubtitles.length} additional OpenSubtitles track(s) found.</p>}
              {subtitleSearchState === 'ready' && externalSubtitles.length === 0 && availableSubtitles.length === 0 && <p className="text-xs text-zinc-500">No matching subtitle tracks were found.</p>}
              <button type="button" onClick={() => setSubtitleSearchRevision((value) => value + 1)} disabled={subtitleSearchState === 'loading' || !subtitleEnabled} className="text-xs text-accent-300 hover:text-accent-200 disabled:opacity-50">Search external subtitles again</button>
              {subtitleNotice && <p role="status" className="text-xs text-amber-300">{subtitleNotice}</p>}
            </div>
        </div>,
        subtitleSettingsHost
      )}
    </div>
  );
}
