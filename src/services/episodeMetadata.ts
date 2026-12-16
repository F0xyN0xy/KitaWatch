import { api } from '@/services/api';
import type { EpisodeSummary } from '@/types';

const STORAGE_KEY = 'kitawatch-episode-metadata-v1';
const MAX_ENTRIES = 100;
const MAX_STORAGE_CHARS = 2_000_000;
const FRESH_FOR_MS = 12 * 60 * 60 * 1000;

interface CacheEntry {
  savedAt: number;
  episodes: EpisodeSummary[];
}

const memoryCache = new Map<number, CacheEntry>();
const inflight = new Map<string, Promise<EpisodeSummary[]>>();

function validId(id: number): boolean {
  return Number.isSafeInteger(id) && id > 0;
}

function validEpisodes(value: unknown): value is EpisodeSummary[] {
  return Array.isArray(value) && value.every((item) =>
    item && typeof item.number === 'number' && Number.isFinite(item.number) &&
    item.number > 0,
  );
}

function readAll(): Record<string, CacheEntry> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readEntry(id: number): CacheEntry | undefined {
  if (!validId(id)) return undefined;
  const memory = memoryCache.get(id);
  if (memory) return memory;
  try {
    const entry = readAll()[String(id)];
    if (!entry || typeof entry.savedAt !== 'number' || !validEpisodes(entry.episodes)) {
      return undefined;
    }
    memoryCache.set(id, entry);
    return entry;
  } catch {
    return undefined;
  }
}

function writeEntry(id: number, episodes: EpisodeSummary[]): void {
  if (!validId(id)) return;
  const entry = { savedAt: Date.now(), episodes };
  memoryCache.set(id, entry);
  if (memoryCache.size > MAX_ENTRIES) {
    const oldest = [...memoryCache.entries()]
      .sort((a, b) => a[1].savedAt - b[1].savedAt)
      .slice(0, memoryCache.size - MAX_ENTRIES);
    for (const [oldId] of oldest) memoryCache.delete(oldId);
  }
  try {
    const entries = readAll();
    entries[String(id)] = entry;
    let retained = Object.entries(entries)
      .filter(([, value]) => value && typeof value.savedAt === 'number' && validEpisodes(value.episodes))
      .sort((a, b) => b[1].savedAt - a[1].savedAt)
      .slice(0, MAX_ENTRIES);

    let serialized = JSON.stringify(Object.fromEntries(retained));
    while (serialized.length > MAX_STORAGE_CHARS && retained.length > 1) {
      retained = retained.slice(0, -1);
      serialized = JSON.stringify(Object.fromEntries(retained));
    }
    localStorage.setItem(STORAGE_KEY, serialized);
  } catch {
    // Persistent storage is optional; the in-memory cache still works.
  }
}

function mergeEpisodes(
  previous: EpisodeSummary[],
  incoming: EpisodeSummary[],
): EpisodeSummary[] {
  const merged = new Map<number, EpisodeSummary>();
  for (const episode of previous) merged.set(episode.number, { ...episode });
  for (const episode of incoming) {
    const current = merged.get(episode.number) ?? { number: episode.number };
    merged.set(episode.number, {
      ...current,
      ...episode,
      title: episode.title?.trim() || current.title,
      thumbnail: episode.thumbnail?.trim() || current.thumbnail,
      hasSub: episode.hasSub ?? current.hasSub,
      hasDub: episode.hasDub ?? current.hasDub,
    });
  }
  return [...merged.values()].sort((a, b) => a.number - b.number);
}

function publish(id: number, episodes: EpisodeSummary[]): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('kitawatch:episode-metadata-updated', {
      detail: { id, episodes },
    }));
  }
}

/** Synchronous cache peek used to render episode labels before network requests. */
export function peekEpisodeMetadata(id: number): EpisodeSummary[] | undefined {
  return readEntry(id)?.episodes;
}

async function refresh(id: number, episode: number): Promise<EpisodeSummary[]> {
  if (!validId(id)) return [];
  const key = `${id}:${Math.max(1, episode)}`;
  const existing = inflight.get(key);
  if (existing) return existing;

  const request = api.episodes(id, episode)
    .then((fresh) => {
      const previous = readEntry(id)?.episodes ?? [];
      const merged = mergeEpisodes(previous, fresh);
      writeEntry(id, merged);
      publish(id, merged);
      return merged;
    })
    .finally(() => inflight.delete(key));

  inflight.set(key, request);
  return request;
}

/**
 * Return persisted metadata immediately when available. Expired records are
 * revalidated in the background; a custom event publishes the fresh merge.
 */
export async function fetchEpisodeMetadata(
  id: number,
  episode: number,
  forceRefresh = false,
): Promise<EpisodeSummary[]> {
  if (!validId(id)) return [];
  const cached = readEntry(id);
  if (cached && !forceRefresh) {
    if (Date.now() - cached.savedAt >= FRESH_FOR_MS) {
      void refresh(id, episode).catch(() => {
        // Keep showing the last successful metadata if providers are unavailable.
      });
    }
    return cached.episodes;
  }
  return refresh(id, episode);
}

export const EPISODE_METADATA_UPDATED_EVENT = 'kitawatch:episode-metadata-updated';
