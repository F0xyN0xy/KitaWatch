import { useCallback, useEffect, useState } from 'react';
import {
  EPISODE_METADATA_UPDATED_EVENT,
  fetchEpisodeMetadata,
  peekEpisodeMetadata,
} from '@/services/episodeMetadata';
import type { EpisodeSummary } from '@/types';

interface EpisodeMetadataState {
  data: EpisodeSummary[] | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** Stale-while-revalidate episode metadata hook with persistent local caching. */
export function useEpisodeMetadata(id: number, episode: number): EpisodeMetadataState {
  const validId = Number.isSafeInteger(id) && id > 0;
  const [data, setData] = useState<EpisodeSummary[] | null>(
    () => (validId ? peekEpisodeMetadata(id) : undefined) ?? null,
  );
  const [loading, setLoading] = useState(
    () => validId && !peekEpisodeMetadata(id),
  );
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    let cancelled = false;
    if (!Number.isSafeInteger(id) || id <= 0) {
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }

    const cached = peekEpisodeMetadata(id);
    setData(cached ?? null);
    setLoading(!cached);
    setError(null);

    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ id: number; episodes: EpisodeSummary[] }>).detail;
      if (detail?.id === id && !cancelled) setData(detail.episodes);
    };
    window.addEventListener(EPISODE_METADATA_UPDATED_EVENT, onUpdated);

    fetchEpisodeMetadata(id, episode, reloadKey > 0)
      .then((episodes) => {
        if (!cancelled) setData(episodes);
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Could not load episode metadata');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      window.removeEventListener(EPISODE_METADATA_UPDATED_EVENT, onUpdated);
    };
  }, [id, episode, reloadKey]);

  return { data, loading, error, reload };
}
