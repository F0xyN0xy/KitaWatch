import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import PageContainer from '@/components/layout/PageContainer';
import AnimeGrid from '@/components/anime/AnimeGrid';
import Skeleton from '@/components/ui/Skeleton';
import ErrorState from '@/components/ui/ErrorState';
import Button from '@/components/ui/Button';
import { api } from '@/services/api';
import type { AnimeSummary, FilterSort } from '@/types';

const SORTS = [
  { key: 'trending', label: 'Trending', sort: 'TRENDING_DESC' as FilterSort },
  { key: 'popular', label: 'Popular', sort: 'POPULARITY_DESC' as FilterSort },
  { key: 'recent', label: 'Recent', sort: 'UPDATED_AT_DESC' as FilterSort },
] as const;

type SortKey = (typeof SORTS)[number]['key'];

export default function Browse() {
  const [searchParams, setSearchParams] = useSearchParams();
  const q = searchParams.get('q')?.trim() ?? '';
  const rawSort = searchParams.get('sort');
  const sort: SortKey =
    rawSort === 'popular' || rawSort === 'recent' ? rawSort : 'trending';
  const genre = searchParams.get('genre') ?? '';

  const [page, setPage] = useState(1);
  const [items, setItems] = useState<AnimeSummary[]>([]);
  const [hasNext, setHasNext] = useState(false);
  const [genres, setGenres] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const scrollRef = useRef<HTMLElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const loadingMoreRef = useRef(false);
  const filterResetPendingRef = useRef(false);

  useEffect(() => {
    api.genres().then(setGenres).catch(() => setGenres([]));
  }, []);

  useEffect(() => {
    filterResetPendingRef.current = true;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setLoading(true);
    setPage(1);
    setItems([]);
    setHasNext(false);
    setError(null);
  }, [q, sort, genre]);

  useEffect(() => {
    // When filters change while on a later page, skip the stale page number.
    // The reset effect above will trigger a clean page-one request instead.
    if (filterResetPendingRef.current) {
      filterResetPendingRef.current = false;
      if (page !== 1) return;
    }

    let cancelled = false;
    setError(null);
    if (page === 1) setLoading(true);
    else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }

    const sortCfg = SORTS.find((s) => s.key === sort)!;
    const fetcher = q
      ? api.search(q, page)
      : genre
        ? api.filter({ genre, sort: sortCfg.sort, page })
        : sort === 'popular'
          ? api.popular(page)
          : sort === 'recent'
            ? api.recent(page)
            : api.trending(page);

    fetcher
      .then((data) => {
        if (cancelled) return;
        setItems((prev) => (page === 1 ? data.results : [...prev, ...data.results]));
        setHasNext(data.hasNextPage);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load');
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        setLoadingMore(false);
        loadingMoreRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [q, sort, genre, page, retryKey]);

  const loadMore = useCallback(() => {
    if (!hasNext || loading || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setPage((current) => current + 1);
  }, [hasNext, loading]);

  // Fetch the next page shortly before the user reaches the end of the grid.
  // The explicit button below remains as a keyboard/accessibility fallback.
  useEffect(() => {
    const target = loadMoreRef.current;
    const root = scrollRef.current;
    if (!target || !root || !hasNext || loading || loadingMore || error) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { root, rootMargin: '700px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasNext, loading, loadingMore, error, loadMore, items.length]);

  const updateParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, val] of Object.entries(patch)) {
      if (val) next.set(key, val);
      else next.delete(key);
    }
    setSearchParams(next);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  return (
    <PageContainer ref={scrollRef} className="!space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold text-white">
          {q ? (
            <>
              Results for <span className="text-accent-400">&ldquo;{q}&rdquo;</span>
            </>
          ) : sort === 'popular' ? (
            'Popular'
          ) : sort === 'recent' ? (
            'Recently Aired'
          ) : (
            'Trending'
          )}
        </h1>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/* Sort segments */}
          {!q && (
            <div className="flex rounded-lg bg-ink-850 p-1 ring-1 ring-white/10">
              {SORTS.map((s) => (
                <button
                  key={s.key}
                  onClick={() => updateParams({ sort: s.key === 'trending' ? null : s.key })}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition ${
                    sort === s.key
                      ? 'bg-accent-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}

          {/* Genre filter (hidden while searching — API has no genre+query combo) */}
          {!q && genres.length > 0 && (
            <select
              value={genre}
              onChange={(e) => updateParams({ genre: e.target.value || null })}
              className="rounded-lg bg-ink-850 px-3 py-2 text-xs text-zinc-300 ring-1 ring-white/10 focus:outline-none focus:ring-2 focus:ring-accent-500/60"
            >
              <option value="">All genres</option>
              {genres.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {loading && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {Array.from({ length: 12 }).map((_, i) => (
            <Skeleton key={i} className="aspect-[2/3]" />
          ))}
        </div>
      )}

      {!loading && error && (
        <ErrorState
          title="Couldn't load anime"
          message={error}
          onRetry={() => setRetryKey((k) => k + 1)}
        />
      )}

      {!loading && !error && (
        <>
          {items.length === 0 ? (
            <p className="py-16 text-center text-sm text-zinc-500">
              {genre ? `Nothing found in ${genre}.` : 'No results found.'}
            </p>
          ) : (
            <AnimeGrid items={items} scrollElement={scrollRef} />
          )}
          {items.length > 0 && hasNext && (
            <div className="flex flex-col items-center gap-2 pt-2">
              <div ref={loadMoreRef} className="h-1 w-full" aria-hidden="true" />
              <Button variant="outline" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? 'Loading...' : 'Load more'}
              </Button>
              <p className="text-xs text-zinc-500">More results also load automatically as you scroll.</p>
            </div>
          )}
        </>
      )}
    </PageContainer>
  );
}
