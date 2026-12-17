import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Layers, LoaderCircle, RefreshCw } from 'lucide-react';
import PageContainer from '@/components/layout/PageContainer';
import VideoPlayer from '@/components/player/VideoPlayer';
import ProviderCheck from '@/components/player/ProviderCheck';
import WatchStatusControl from '@/components/player/WatchStatusControl';
import Button from '@/components/ui/Button';
import Badge from '@/components/ui/Badge';
import Skeleton from '@/components/ui/Skeleton';
import ErrorState from '@/components/ui/ErrorState';
import Disclaimer from '@/components/ui/Disclaimer';
import { invalidateStreamCache, providerPreferenceKey, resolveStreams, streamUpdates } from '@/services/streamResolver';
import { fetchAnimeInfo } from '@/services/info';
import { anilist } from '@/services/anilist';
import { api } from '@/services/api';
import { useApi } from '@/hooks/useApi';
import { useEpisodeMetadata } from '@/hooks/useEpisodeMetadata';
import { useSettingsStore } from '@/stores/settingsStore';
import { useHistoryStore } from '@/stores/historyStore';
import { useAnimeStore } from '@/stores/animeStore';
import { setDiscordPresence, clearDiscordPresence } from '@/services/discord';
import type { StreamSource } from '@/types';

// Cached + AniList-first info fetcher: instant on revisits, and roughly
// halves the AniList traffic that was getting the app rate-limited (the old
// version raced api.info and anilist.info in parallel on every page open).
const fetchInfo = fetchAnimeInfo;

/** Identity of a source — survives list re-sorts and background merges. */
const sourceKey = (s: StreamSource) => `${s.server ?? 'src'}|${s.url}`;

interface WatchProps {
  id: string;
  episode: string;
}

export default function Watch({ id, episode }: WatchProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const miniPlayer = !/^\/watch\/[^/]+\/[^/]+\/?$/.test(location.pathname);
  const prefetchedNextRef = useRef<string | null>(null);
  const epNum = Number(episode) || 1;
  const autoplayNext = useSettingsStore((s) => s.autoplayNext);
  const autoTrackKitaWatch = useSettingsStore((s) => s.autoTrackKitaWatch);
  const trackInKitaWatch = useAnimeStore((s) => s.trackInKitaWatch);
  const preferredSubProvider = useSettingsStore((s) => s.preferredSubProvider);
  const preferredDubProvider = useSettingsStore((s) => s.preferredDubProvider);

  const info = useApi(() => fetchInfo(id), [id], { clearOnChange: true });
  // AniList recommendations and franchise relations are separate datasets:
  // recommendations are capped at three in this compact sidebar, while
  // relations include sequels, prequels and side stories.
  const recommendations = useApi(
    () =>
      anilist
        .recommendations(id)
        .catch(() => api.recommendations(id, 1).then((result) => result.results))
        .then((items) => items.filter((anime) => anime.id !== Number(id) && !anime.isAdult).slice(0, 3)),
    [id],
  );
  const relations = useApi(
    () => anilist.related(id).catch(() => []),
    [id],
  );
  // Episode strip: AniList's official count, capped at the latest AIRED
  // episode for ongoing shows (nextAiringEpisode = next unaired ep). Without
  // the cap, clicking a not-yet-aired episode sent providers hunting for
  // something that doesn't exist — and some answered with a DIFFERENT
  // anime's stream instead of a clean miss.
  const epTotal = info.data?.totalEpisodes;
  const latestAired = info.data?.nextAiringEpisode
    ? Math.min(info.data.nextAiringEpisode - 1, epTotal ?? Infinity)
    : epTotal;
  const episodeList: number[] =
    latestAired && latestAired > 0 && latestAired <= 5000
      ? Array.from({ length: latestAired }, (_, i) => i + 1)
      : [];
  // Block pagination for long shows (One Piece…): 100 episodes per block,
  // e.g. "1–100 · 101–200 · 201–300". Short shows render a single block
  // and no selector.
  const BLOCK = 100;
  const blockCount = Math.max(1, Math.ceil(episodeList.length / BLOCK));
  const [epBlock, setEpBlock] = useState(0);
  // Keep the visible block in sync when the anime/episode changes (e.g.
  // clicking Next on ep 100 must flip the strip to 101–200).
  useEffect(() => {
    setEpBlock(Math.min(Math.floor((epNum - 1) / BLOCK), blockCount - 1));
  }, [id, epNum, blockCount]);
  const blockEpisodes = episodeList.slice(epBlock * BLOCK, (epBlock + 1) * BLOCK);
  // Load MAL titles for the visible 100-episode block. Provider metadata is
  // cached separately, so changing blocks doesn't repeat the provider request.
  const metadataEpisode = blockEpisodes[0] ?? epNum;
  const episodeMetadata = useEpisodeMetadata(Number(id) || 0, metadataEpisode);
  const episodeByNumber = new Map(
    (episodeMetadata.data ?? []).map((item) => [item.number, item] as const),
  );
  const [audio, setAudio] = useState<'sub' | 'dub'>('sub');
  // Hard guard: never resolve streams for an episode that hasn't aired.
  // Providers can't have it — some return a clean miss, others (Kuhi/Anivexa
  // fallbacks) return a DIFFERENT anime's stream, which is far worse.
  // NEVER resolve streams until the anime info has loaded. On first visit
  // or F5 reload, info.data is null — firing the resolver then means
  // isAdult is undefined (treated as false), so ALL providers race for
  // H-animes and the wrong anime plays. The 10-minute stream cache then
  // keeps that wrong result even after info arrives.
  const infoLoaded = info.data != null;
  const epAired =
    info.data == null ||
    info.data.nextAiringEpisode == null ||
    epNum < info.data.nextAiringEpisode;
  const streams = useApi(
    () =>
      infoLoaded && epAired
        ? resolveStreams(id!, epNum, audio, info.data?.title, info.data?.isAdult)
        : Promise.resolve({ streams: [], errors: [], unavailable: !infoLoaded ? undefined : true }),
    [id, epNum, audio, info.data?.title, info.data?.isAdult, epAired, infoLoaded],
    { clearOnChange: true },
  );

  // Probe verdicts mutate the cached source objects. A revision forces React
  // to re-read those objects without re-running provider discovery.
  const [probeRevision, setProbeRevision] = useState(0);
  const allSources = useMemo(
    () => streams.data?.streams ?? [],
    [streams.data, probeRevision],
  );

  // The selection is keyed by SOURCE IDENTITY, not list index: providers
  // merge in the background and probes re-sort the list, which used to
  // yank the playing source out from under the player (the "Anivexa
  // overwrite"). Keyed selection keeps whatever is playing, playing.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // Sources that errored at runtime. Dead sources are never auto-selected
  // and never kill the list — they stay visible (greyed) so nothing
  // mysteriously vanishes when a late provider merges in.
  const [failedKeys, setFailedKeys] = useState<Set<string>>(new Set());

  const isDead = (s: StreamSource) => s.verified === false || failedKeys.has(sourceKey(s));
  const chosen = activeKey ? allSources.find((s) => sourceKey(s) === activeKey) : undefined;
  // The chosen source ALWAYS survives: probe verdicts have false negatives
  // (short timeouts, referer-locked hosts), and a playing source must never
  // disappear from under the user when Anivexa & co. merge in late.
  const live = allSources.filter(
    (s) => (chosen && sourceKey(s) === sourceKey(chosen)) || !isDead(s),
  );
  const dead = allSources.filter(
    (s) => !(chosen && sourceKey(s) === sourceKey(chosen)) && isDead(s),
  );
  const activeIndex = chosen ? Math.max(0, live.findIndex((s) => sourceKey(s) === sourceKey(chosen))) : 0;
  const activeSource = live[activeIndex];

  const failActive = (failedSource: StreamSource | undefined = activeSource) => {
    if (!failedSource) return;
    const key = sourceKey(failedSource);
    setFailedKeys((prev) => new Set(prev).add(key));
    setActiveKey((current) => current === key ? null : current);
  };

  // An explicit refresh bypasses the session cache. Keep the current source
  // selected when possible; only reset old probe failures before rediscovery.
  const refreshStreams = () => {
    invalidateStreamCache(id, epNum, audio, info.data?.isAdult);
    setFailedKeys(new Set());
    streams.reload();
  };

  // Background verification changes source status/order, not provider
  // discovery. Re-render from the mutated cached objects without another API
  // request (which could otherwise replace a good result with a partial one).
  useEffect(() => {
    const onUpdate = (e: Event) => {
      if ((e as CustomEvent<string>).detail === `${id}|${epNum}|${audio}`) {
        setProbeRevision((revision) => revision + 1);
      }
    };
    streamUpdates.addEventListener('update', onUpdate);
    return () => streamUpdates.removeEventListener('update', onUpdate);
  }, [id, epNum, audio]);

  const resetKey = `${id}|${epNum}|${audio}`;
  const [lastResetKey, setLastResetKey] = useState(resetKey);
  useEffect(() => {
    if (lastResetKey === resetKey) return;
    setLastResetKey(resetKey);
    setActiveKey(null);
    setFailedKeys(new Set());
  }, [resetKey, lastResetKey]);
  // Prevent a previous episode's cached source list from remaining playable
  // during the first render after the route changes.
  const episodeTransitioning = lastResetKey !== resetKey;

  // Pin the first selected source by identity so background probe reordering
  // cannot silently switch the stream underneath a playing/PiP video.
  useEffect(() => {
    if (episodeTransitioning || !streams.data || activeKey || !activeSource) return;
    setActiveKey(sourceKey(activeSource));
  }, [episodeTransitioning, streams.data, activeKey, activeSource]);

  // Keep the last direct-media player mounted while the next episode's
  // providers resolve. Updating its URL in place preserves the video element
  // that the OS/browser PiP window is attached to.
  const [playerSelection, setPlayerSelection] = useState<{
    source: StreamSource;
    animeId: string;
    episode: number;
    audio: 'sub' | 'dub';
  } | null>(null);
  useEffect(() => {
    if (episodeTransitioning || !streams.data || !activeSource) return;
    setPlayerSelection({ source: activeSource, animeId: id!, episode: epNum, audio });
  }, [episodeTransitioning, streams.data, activeSource, id, epNum, audio]);

  // Record the visit as soon as the anime info is known — NOT gated on
  // sources resolving. The player saves its position into this entry; if
  // the entry didn't exist yet (cached streams resolve before info), those
  // saves were silently dropped and resume-from-position never worked.
  useEffect(() => {
    if (info.data) {
      useHistoryStore.getState().upsert({
        animeId: Number(id),
        episode: epNum,
        title: info.data.title,
        cover: info.data.cover,
        rating: info.data.rating,
      });
    }
  }, [info.data, id, epNum]);

  // Discord activity: "Watching <title>" / "Episode N". Cleared on unmount.
  // Re-sends every 15s to win priority over other RPC clients (e.g. VS Code).
  useEffect(() => {
    if (!info.data?.title) return;
    const update = () => setDiscordPresence(`Watching ${info.data!.title}`, `Episode ${epNum}`);
    update();
    const interval = setInterval(update, 15_000);
    return () => {
      clearInterval(interval);
      clearDiscordPresence();
    };
  }, [info.data?.title, epNum]);

  const totalEpisodes = info.data?.totalEpisodes;
  // "Next" only when the next episode has actually aired. For airing shows
  // nextAiringEpisode is the first UNAIRED ep, so epNum+1 must be strictly
  // below it; for finished/unknown shows fall back to the total count.
  const hasNext =
    info.data?.nextAiringEpisode != null
      ? epNum + 1 < info.data.nextAiringEpisode
      : totalEpisodes == null || epNum < totalEpisodes;

  // Warm the next episode's stream cache while the current episode is playing.
  // Provider discovery can be slow, so this best-effort request should finish
  // before autoplay navigates to the next episode. It never blocks playback.
  useEffect(() => {
    if (!autoplayNext || !hasNext || episodeTransitioning || !streams.data || !activeSource || !info.data) return;
    const nextKey = `${id}|${epNum + 1}|${audio}|${info.data.isAdult === true ? 'a' : 'n'}`;
    if (prefetchedNextRef.current === nextKey) return;
    prefetchedNextRef.current = nextKey;
    void resolveStreams(id, epNum + 1, audio, info.data.title, info.data.isAdult).catch((error) => {
      console.debug('[KitaWatch] Next episode prefetch failed:', error);
    });
  }, [autoplayNext, hasNext, episodeTransitioning, streams.data, activeSource, id, epNum, audio, info.data?.title, info.data?.isAdult]);

  const playerHasNext = playerSelection
    ? info.data?.nextAiringEpisode != null
      ? playerSelection.episode + 1 < info.data.nextAiringEpisode
      : totalEpisodes == null || playerSelection.episode < totalEpisodes
    : false;

  const httpPlayer = playerSelection?.animeId === id && (
    <VideoPlayer
      source={playerSelection.source}
      animeId={playerSelection.animeId}
      audio={audio}
      episodeNumber={playerSelection.episode}
      hasNextEpisode={playerHasNext}
      autoplayNext={autoplayNext}
      subtitles={playerSelection.source.subtitles}
      poster={info.data?.banner ?? info.data?.cover}
      compact={miniPlayer}
      onFatal={() => failActive(playerSelection.source)}
      onEnded={() => navigate(`/watch/${playerSelection.animeId}/${playerSelection.episode + 1}`)}
    />
  );


  // Maintain a local, platform-specific list only when the user opts in and
  // a playable source has been selected. This is separate from AniList sync.
  useEffect(() => {
    if (!autoTrackKitaWatch || !info.data || !activeSource) return;
    trackInKitaWatch(info.data);
  }, [autoTrackKitaWatch, info.data, activeSource, trackInKitaWatch]);

  const renderPill = (s: StreamSource, isActive: boolean, isDeadPill: boolean) => {
    const key = sourceKey(s);
    const providerKey = providerPreferenceKey(s.provider, s.server);
    const savedProvider = audio === 'dub' ? preferredDubProvider : preferredSubProvider;
    const savedProviderKey = providerPreferenceKey(savedProvider);
    const legacyServerKey = providerPreferenceKey(undefined, s.server);
    const isPreferred = Boolean(savedProviderKey) &&
      (savedProviderKey === providerKey || savedProviderKey === legacyServerKey);
    const serverLabel = (s.server ?? '').replace(/^anivexa:/i, '');
    const providerLabel = s.provider
      ? s.provider.charAt(0).toUpperCase() + s.provider.slice(1)
      : '';
    const showProvider = Boolean(providerLabel) &&
      providerKey !== providerPreferenceKey(undefined, s.server);
    const sourceLabel = showProvider
      ? `${providerLabel} · ${serverLabel || 'Source'}`
      : serverLabel || providerLabel || 'Source';
    return (
      <div key={key} className="flex items-center gap-1">
        <button
          onClick={() => !isDeadPill && setActiveKey(key)}
          disabled={isDeadPill}
          title={isDeadPill ? 'Unresponsive' : undefined}
          className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs ring-1 transition ${
            isDeadPill
              ? 'cursor-not-allowed bg-ink-900 text-zinc-600 ring-white/5 line-through'
              : isActive
                ? 'bg-accent-600/20 text-accent-300 ring-accent-500/50'
                : 'bg-ink-850 text-zinc-400 ring-white/10 hover:text-zinc-100'
          }`}
        >
          {sourceLabel}
          {s.quality && <span className="text-zinc-500">· {s.quality}</span>}
          {s.audio === 'sub' && <Badge variant="sub">Sub</Badge>}
          {s.audio === 'dub' && <Badge variant="dub">Dub</Badge>}
        </button>
        {!isDeadPill && providerKey && (
          <button
            type="button"
            onClick={() => {
              const current = useSettingsStore.getState();
              // A preferred provider is a toggle: clicking it again restores
              // automatic provider ordering for this audio mode.
              if (audio === 'dub') {
                current.setPreferredDubProvider(
                  isPreferred ? '' : providerKey,
                );
              } else {
                current.setPreferredSubProvider(
                  isPreferred ? '' : providerKey,
                );
              }
              setActiveKey(key);
            }}
            title={
              isPreferred
                ? `Remove preferred ${audio.toUpperCase()} provider`
                : `Remember for ${audio.toUpperCase()}`
            }
            aria-label={
              isPreferred
                ? `Remove preferred ${audio.toUpperCase()} provider: ${sourceLabel}`
                : `Remember ${sourceLabel} for ${audio.toUpperCase()}`
            }
            className={`rounded-full px-2 py-1.5 text-[10px] ring-1 transition ${
              isPreferred
                ? 'bg-accent-600/20 text-accent-300 ring-accent-500/40'
                : 'bg-ink-850 text-zinc-500 ring-white/10 hover:text-zinc-100'
            }`}
          >
            {isPreferred ? 'Preferred' : 'Remember'}
          </button>
        )}
      </div>
    );
  };

  return (
    <PageContainer className={miniPlayer ? '!space-y-3 !p-3' : '!space-y-5'}>
      <div className={`flex items-center ${miniPlayer ? 'gap-2' : 'gap-4'}`}>
        {!miniPlayer && (
          <Link
            to={`/anime/${id}`}
            className="flex items-center gap-1.5 text-sm text-zinc-400 transition hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" /> Back
          </Link>
        )}
        {info.loading ? (
          <Skeleton className={miniPlayer ? 'h-4 w-40' : 'h-6 w-64'} />
        ) : (
          <p className={`min-w-0 truncate ${miniPlayer ? 'text-xs text-zinc-300' : 'text-sm text-zinc-300'}`}>
            {info.data ? (
              <Link to={`/anime/${id}`} className="font-semibold text-white hover:underline">
                {info.data.title}
              </Link>
            ) : (
              <span className="font-semibold text-white">Unknown anime</span>
            )}
            <span className="mx-2 text-zinc-600">·</span>
            Episode {epNum}
            {!miniPlayer && episodeByNumber.get(epNum)?.title && (
              <span className="text-zinc-400"> — {episodeByNumber.get(epNum)?.title}</span>
            )}
          </p>
        )}
        <div className="ml-auto flex shrink-0 items-center rounded-lg bg-ink-850 p-0.5 ring-1 ring-white/10">
          {(['sub', 'dub'] as const).map((a) => (
            <button
              key={a}
              onClick={() => setAudio(a)}
              className={`rounded-md ${miniPlayer ? 'px-2 py-0.5 text-[10px]' : 'px-3 py-1 text-xs'} font-medium transition ${
                audio === a ? 'bg-accent-600 text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              {a === 'sub' ? 'Sub' : 'Dub'}
            </button>
          ))}
        </div>
      </div>

      {!miniPlayer && info.data && <WatchStatusControl mediaId={Number(id)} />}

      <div className={miniPlayer ? 'min-w-0' : 'grid gap-5 xl:[container-type:inline-size] xl:grid-cols-[minmax(0,1fr)_20rem] xl:items-start'}>
        <div className="min-w-0 space-y-5">
        {/* Player (HTTP sources only; torrent fallback is temporarily disabled).
            Background merges re-trigger streams.reload() — with data already
            loaded that refresh must NOT unmount the player into a skeleton
            (the "Anivexa erased my source" flash). Skeleton only pre-data. */}
        {playerSelection?.animeId === id && playerSelection.audio === audio ? (
          <div className="relative">
            {httpPlayer}
            {playerSelection.episode !== epNum && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 rounded-xl bg-black/80 text-zinc-300" role="status" aria-live="polite">
                {streams.error && !streams.loading ? (
                  <ErrorState
                    title={audio === 'dub' ? "Couldn't load the dubbed episode" : "Couldn't load the subtitled episode"}
                    message={streams.error}
                    onRetry={refreshStreams}
                  />
                ) : !streams.loading && streams.data && !activeSource ? (
                  <ErrorState
                    title={streams.data.unavailable ? "Episode unavailable" : `No playable ${audio.toUpperCase()} stream found`}
                    message={streams.data.errors.join(" · ") || `No playable ${audio.toUpperCase()} source was returned for this episode.`}
                    details={streams.data.errors}
                    onRetry={refreshStreams}
                  />
                ) : (
                  <>
                    <LoaderCircle className="h-7 w-7 animate-spin text-accent-400" />
                    <p className="text-sm">Preparing episode {epNum}…</p>
                    <p className="text-xs text-zinc-500">Keeping the current player session active</p>
                  </>
                )}
              </div>
            )}
          </div>
        ) : episodeTransitioning || info.loading || (!infoLoaded && !info.error) || (streams.loading && allSources.length === 0) ? (
          <div
            className="flex aspect-video flex-col items-center justify-center gap-3 rounded-2xl bg-ink-900 text-zinc-400 ring-1 ring-white/5"
            role="status"
            aria-live="polite"
          >
            <LoaderCircle className="h-7 w-7 animate-spin text-accent-400" />
            <p className="text-sm">Finding a {audio === 'dub' ? 'dubbed' : 'subtitled'} stream…</p>
            <p className="text-xs text-zinc-600">Checking available {audio.toUpperCase()} sources for episode {epNum}</p>
          </div>
        ) : info.error ? (
          <ErrorState
            title="Couldn't load anime information"
            message={info.error}
            onRetry={info.reload}
          />
        ) : activeSource ? (
          httpPlayer
        ) : allSources.length === 0 ? (
          streams.error ? (
            <ErrorState
              title="Couldn't load playable sources"
              message={streams.error}
              onRetry={refreshStreams}
            />
          ) : streams.data ? (
            <ErrorState
              title={
                streams.data.errors.some((e) =>
                  /cannot be played in-app|X-Frame-Options|frame-ancestors|no provider-supported embed/i.test(e),
                )
                  ? 'Provider cannot be embedded'
                  : streams.data.unavailable
                    ? 'Not available on any provider'
                    : 'No playable stream found'
              }
              message={
                streams.data.errors.some((e) =>
                  /cannot be played in-app|X-Frame-Options|frame-ancestors|no provider-supported embed/i.test(e),
                )
                  ? 'The provider was found, but it does not expose a playback method supported by KitaWatch. The app cannot override the provider’s framing restrictions.'
                  : streams.data.unavailable
                    ? 'No provider carries this episode right now. Try again later.'
                    : 'No playable source was returned. Check the diagnostic details below or retry.'
              }
              details={streams.data.errors}
              onRetry={refreshStreams}
            />
          ) : null
        ) : (
          <ErrorState
            title="No playable stream found"
            message="Every source failed. Retry or choose another available source."
            details={streams.data?.errors}
            onRetry={refreshStreams}
          />
        )}
        {!miniPlayer && info.data && (
          <ProviderCheck animeId={id!} title={info.data.title} episode={epNum} />
        )}
        {!miniPlayer && (streams.data || streams.loading || streams.error) && (
          <section className="rounded-2xl bg-ink-900 p-4 ring-1 ring-white/5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-widest text-zinc-500">
                  <Layers className="h-4 w-4" />
                  All Sources
                  <span className="rounded-full bg-ink-800 px-2 py-0.5 text-xs normal-case tracking-normal text-zinc-400 ring-1 ring-white/10">
                    {live.length}
                  </span>
                </h2>
                <p className="mt-1 text-xs text-zinc-600">
                  Choose a source, then press Remember to prefer its provider for future {audio.toUpperCase()} episodes. Press Preferred again to clear it.
                </p>
              </div>
              <div className="flex items-center gap-3">
                {dead.length > 0 && (
                  <span className="text-xs text-zinc-600">
                    {dead.length} unresponsive
                  </span>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={refreshStreams}
                  disabled={streams.loading}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${streams.loading ? 'animate-spin' : ''}`} />
                  {streams.loading ? 'Refreshing…' : 'Refresh'}
                </Button>
              </div>
            </div>
            {streams.loading && allSources.length === 0 ? (
              <p className="py-4 text-sm text-zinc-500" role="status">Checking available providers…</p>
            ) : streams.error && !streams.data ? (
              <p className="py-4 text-sm text-rose-300">{streams.error}</p>
            ) : live.length === 0 && dead.length === 0 ? (
              <div className="space-y-2 py-4 text-sm text-zinc-500">
                <p>No playable sources were returned for this episode.</p>
                {streams.data?.errors?.length ? (
                  <ul className="list-disc space-y-1 pl-5 text-xs text-zinc-600">
                    {streams.data.errors.slice(0, 5).map((error, index) => <li key={`${index}-${error}`}>{error}</li>)}
                  </ul>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2">
                {live.length === 0 && (
                  <p className="text-sm text-zinc-500">Every source failed — retry above or choose another source.</p>
                )}
                <div className="flex flex-wrap gap-2">
                  {live.map((s) => renderPill(s, sourceKey(s) === sourceKey(activeSource), false))}
                  {dead.map((s) => renderPill(s, false, true))}
                </div>
              </div>
            )}
          </section>
        )}
        </div>
        {!miniPlayer && <aside className="min-w-0 space-y-6">
        {/* Episode strip — jump between episodes without going back to the
            detail page. Only AIRED episodes are listed (see latestAired), and
            long shows paginate in 100-episode blocks. */}
        {episodeList.length > 0 && (
          <section className="min-w-0 rounded-2xl bg-ink-900 p-4 ring-1 ring-white/5 xl:flex xl:h-[calc((100cqw-21.25rem)*0.5625)] xl:min-h-0 xl:flex-col">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-widest text-zinc-500">
                Episodes
                <span className="rounded-full bg-ink-800 px-2 py-0.5 text-xs normal-case tracking-normal text-zinc-400 ring-1 ring-white/10">
                  {episodeList.length}
                </span>
              </h2>
              {blockCount > 1 && (
                <div className="flex flex-wrap gap-1">
                  {Array.from({ length: blockCount }, (_, b) => {
                    const start = b * BLOCK + 1;
                    const end = Math.min((b + 1) * BLOCK, episodeList.length);
                    const active = b === epBlock;
                    return (
                      <button
                        key={b}
                        onClick={() => setEpBlock(b)}
                        className={`rounded-md px-2 py-1 text-xs ring-1 transition ${
                          active
                            ? 'bg-accent-600/20 font-semibold text-accent-300 ring-accent-500/50'
                            : 'bg-ink-850 text-zinc-400 ring-white/10 hover:text-zinc-100'
                        }`}
                      >
                        {start}–{end}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="flex max-h-[min(65vh,680px)] flex-col gap-2 overflow-y-auto overscroll-contain pr-1 xl:min-h-0 xl:max-h-none xl:flex-1">
              {blockEpisodes.map((num) => {
                const metadata = episodeByNumber.get(num);
                const title = metadata?.title?.trim();
                // Only use episode-specific artwork here. Reusing the anime cover
                // made every episode thumbnail identical and hid missing provider data.
                const thumbnail = metadata?.thumbnail?.trim();
                return (
                  <button
                    key={num}
                    type="button"
                    aria-current={num === epNum ? 'page' : undefined}
                    aria-label={`Episode ${num}${title ? `: ${title}` : ''}`}
                    onClick={() => navigate(`/watch/${id}/${num}`)}
                    className={`flex w-full shrink-0 items-center overflow-hidden rounded-lg text-left ring-1 transition ${
                      num === epNum
                        ? 'bg-accent-600/20 text-accent-300 ring-accent-500/50'
                        : 'bg-ink-850 text-zinc-400 ring-white/10 hover:text-zinc-100'
                    }`}
                  >
                    <span className="relative flex aspect-video w-28 shrink-0 items-center justify-center overflow-hidden bg-ink-800 text-sm font-semibold">
                      <span aria-hidden="true">{num}</span>
                      {thumbnail && (
                        <img
                          src={thumbnail}
                          alt=""
                          loading="lazy"
                          className="absolute inset-0 h-full w-full object-cover"
                          onError={(event) => {
                            event.currentTarget.style.display = 'none';
                          }}
                        />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 px-3 py-2">
                      <span className="block text-xs font-medium">Episode {num}</span>
                      {title && (
                        <span className="mt-1 block truncate text-[11px] text-zinc-500" title={title}>
                          {title}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            {info.data?.nextAiringEpisode != null && info.data?.nextAiringAt != null && (
              <p className="mt-3 text-xs text-zinc-600">
                Episode {info.data.nextAiringEpisode} airs{' '}
                {new Date(info.data.nextAiringAt * 1000).toLocaleString()}.
              </p>
            )}
          </section>
        )}
        <div className="space-y-6">
          {relations.data && relations.data.length > 0 && (
            <section className="border-t border-white/5 pt-5">
              <h2 className="mb-3 text-sm font-semibold text-zinc-200">Seasons &amp; Related</h2>
              <div className="space-y-2">
                {relations.data.map(({ relation, anime }) => (
                  <Link
                    key={`${anime.id}-${relation}`}
                    to={`/anime/${anime.id}`}
                    className="flex min-w-0 items-center gap-2 rounded-lg bg-ink-850 p-1.5 ring-1 ring-white/5 transition hover:ring-accent-500/40"
                  >
                    <div className="h-14 w-10 shrink-0 overflow-hidden rounded bg-ink-800">
                      {anime.cover ? (
                        <img src={anime.cover} alt="" loading="lazy" className="h-full w-full object-cover" />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-xs font-medium text-zinc-200">{anime.title}</p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Badge variant="accent">{relation}</Badge>
                        {anime.type && <Badge variant="neutral">{anime.type}</Badge>}
                      </div>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}

          <section className="border-t border-white/5 pt-5">
            <h2 className="mb-3 text-sm font-semibold text-zinc-200">You might also like</h2>
            {recommendations.loading ? (
              <p className="text-xs text-zinc-500">Loading recommendations…</p>
            ) : recommendations.data && recommendations.data.length > 0 ? (
              <div className="space-y-2">
                {recommendations.data.slice(0, 3).map((anime) => (
                  <Link
                    key={anime.id}
                    to={`/anime/${anime.id}`}
                    className="flex min-w-0 items-center gap-2 rounded-lg bg-ink-850 p-1.5 ring-1 ring-white/5 transition hover:ring-accent-500/40"
                  >
                    <div className="h-14 w-10 shrink-0 overflow-hidden rounded bg-ink-800">
                      {anime.cover ? (
                        <img src={anime.cover} alt="" loading="lazy" className="h-full w-full object-cover" />
                      ) : null}
                    </div>
                    <p className="line-clamp-2 min-w-0 text-xs font-medium text-zinc-200">{anime.title}</p>
                  </Link>
                ))}
              </div>
            ) : (
              <p className="text-xs text-zinc-500">
                {recommendations.error ? 'Recommendations are temporarily unavailable.' : 'No recommendations available.'}
              </p>
            )}
          </section>
        </div>
        </aside>}
      </div>

      {!miniPlayer && (
        <>
          <div className="flex items-center justify-between">
            <Button
              variant="outline"
              size="sm"
              disabled={epNum <= 1}
              onClick={() => navigate(`/watch/${id}/${epNum - 1}`)}
            >
              <ChevronLeft className="h-4 w-4" /> Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!hasNext}
              onClick={() => navigate(`/watch/${id}/${epNum + 1}`)}
            >
              Next <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          <div className="max-w-md">
            <Disclaimer />
          </div>
        </>
      )}
    </PageContainer>
  );
}
