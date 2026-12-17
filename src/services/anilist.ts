import type { AnimeInfo, AnimeSummary, EpisodeSummary } from '@/types';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { DEFAULT_REDIRECT } from '@/stores/authStore';
import { isDesktopApp, openExternalUrl } from '@/services/platform';

const API_URL = 'https://graphql.anilist.co';
/** Public OAuth client IDs — each is registered for its own redirect origin. */
const DESKTOP_ANILIST_CLIENT_ID = '34664';
const WEB_ANILIST_CLIENT_ID = '51128';

/** Select the AniList OAuth client registered for this application's callback origin. */
export const ANILIST_CLIENT_ID = isDesktopApp()
  ? DESKTOP_ANILIST_CLIENT_ID
  : WEB_ANILIST_CLIENT_ID;
export const OAUTH_AUTHORIZE = 'https://anilist.co/api/v2/oauth/authorize';
/** Redirect URI — must exactly match the AniList client's registered URL. */
export function getRedirectUri(): string {
  return DEFAULT_REDIRECT;
}

export class AniListError extends Error {}

/** Strip the HTML tags AniList puts in descriptions. */
function stripHtml(html: string): string {
  const div = document.createElement('div');
  div.innerHTML = html;
  return (div.textContent ?? '').replace(/\s+/g, ' ').trim();
}

interface GqlResponse<T> {
  data?: T;
  errors?: { message: string }[];
}

/**
 * Use native HTTP in packaged Tauri builds so AniList requests do not depend
 * on the WebView's production-origin CORS policy. Vite/browser development
 * continues to use fetch directly.
 */
async function gql<T>(
  query: string,
  variables: Record<string, unknown> = {},
  token?: string | null,
): Promise<T> {
  if (isTauri()) {
    let lastError: unknown = null;
    for (let attemptN = 0; attemptN < 3; attemptN++) {
      try {
        const json = await invoke<GqlResponse<T>>('anilist_graphql', {
          query,
          variables,
          token: token?.trim() || null,
        });
        if (json.errors?.length) {
          throw new AniListError(json.errors.map((e) => e.message).join('; '));
        }
        if (!json.data) throw new AniListError('AniList returned no data');
        return json.data;
      } catch (e) {
        lastError = e;
        const message = e instanceof Error ? e.message : String(e);
        if (!/429|rate limit|too many requests/i.test(message) || attemptN === 2) {
          throw new AniListError(message);
        }
        await new Promise((r) => setTimeout(r, 1500 * (attemptN + 1)));
      }
    }
    throw new AniListError(
      lastError instanceof Error ? lastError.message : 'AniList request failed',
    );
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (token) headers.Authorization = `Bearer ${token.trim()}`;

  // 10s hard timeout — a hung fetch must never leave a page loading forever
  const attempt = () =>
    fetch(API_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(10_000),
    });
  let res: Response | null = null;
  let lastErr: unknown = null;
  for (let attemptN = 0; attemptN < 3; attemptN++) {
    try {
      res = await attempt();
      if (res.status === 429) {
        // rate-limited (sidecars hammer AniList too) — back off and retry
        await new Promise((r) => setTimeout(r, 1500 * (attemptN + 1)));
        continue;
      }
      break;
    } catch (e) {
      lastErr = e;
      if (e instanceof DOMException && e.name === 'AbortError') {
        await new Promise((r) => setTimeout(r, 800 * (attemptN + 1)));
        continue;
      }
      throw e;
    }
  }
  if (!res) {
    throw new AniListError(
      lastErr instanceof Error ? `AniList unreachable: ${lastErr.message}` : 'AniList unreachable',
    );
  }
  if (res.status === 401) throw new AniListError('AniList session expired — reconnect');
  if (!res.ok) throw new AniListError(`AniList responded ${res.status}`);
  const json = (await res.json()) as GqlResponse<T>;
  if (json.errors?.length) {
    throw new AniListError(json.errors.map((e) => e.message).join('; '));
  }
  if (!json.data) throw new AniListError('AniList returned no data');
  return json.data;
}

const INFO_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id
    title { romaji english native }
    coverImage { large medium }
    bannerImage
    description(asHtml: false)
    genres
    meanScore
    format
    status
    season
    seasonYear
    episodes
    streamingEpisodes { title thumbnail }
    isAdult
    nextAiringEpisode { episode airingAt }
    startDate { year month day }
    studios(isMain: true) { nodes { name } }
  }
}`;

const VIEWER_QUERY = `
query {
  Viewer { id name avatar { large } }
}`;

const FAVORITES_QUERY = `
query ($name: String!) {
  User(name: $name) {
    favourites {
      anime(perPage: 50) {
        nodes { id title { english romaji } coverImage { large } meanScore format isAdult }
      }
    }
  }
}`;

const RECOMMENDATIONS_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    recommendations(sort: RATING_DESC, perPage: 14) {
      nodes {
        mediaRecommendation {
          id
          title { english romaji }
          coverImage { large }
          format
          isAdult
        }
      }
    }
  }
}`;

const RELATED_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    relations {
      edges {
        relationType
        node {
          id
          type
          title { english romaji }
          coverImage { large }
          format
          status
          isAdult
        }
      }
    }
  }
}`;

export interface RelatedAnime {
  relation: string;
  anime: AnimeSummary;
}

const SEARCH_QUERY = `
query ($q: String) {
  Page(page: 1, perPage: 7) {
    results: media(type: ANIME, search: $q) {
      id
      title { english romaji }
      coverImage { large }
      format
      isAdult
    }
  }
}`;

const TOGGLE_FAV_MUTATION = `
mutation ($id: Int!) {
  ToggleFavourite(animeId: $id) { anime { nodes { id } } }
}`;

interface RawMedia {
  id?: number;
  title?: { romaji?: string; english?: string; native?: string };
  coverImage?: { large?: string; medium?: string };
  bannerImage?: string | null;
  description?: string | null;
  genres?: string[];
  meanScore?: number | null;
  format?: string;
  status?: string;
  season?: string;
  seasonYear?: number | null;
  episodes?: number | null;
  streamingEpisodes?: Array<{ title?: string | null; thumbnail?: string | null }> | null;
  isAdult?: boolean;
  nextAiringEpisode?: { episode?: number | null; airingAt?: number | null } | null;
  startDate?: { year?: number | null };
  studios?: { nodes?: { name?: string }[] };
}

/** Convert AniList's optional streaming-episode entries into numbered artwork. */
function mapStreamingEpisodes(
  entries: RawMedia['streamingEpisodes'],
): EpisodeSummary[] {
  if (!Array.isArray(entries)) return [];

  const byNumber = new Map<number, EpisodeSummary>();
  for (const entry of entries) {
    const rawTitle = entry.title?.trim() ?? '';
    const match = rawTitle.match(/(?:^|\b)(?:episode|ep\.?)\s*#?(\d+)\b/i) ??
      rawTitle.match(/^\s*#?(\d+)\b/);
    const number = Number(match?.[1]);
    if (!Number.isSafeInteger(number) || number <= 0) continue;

    const thumbnail = entry.thumbnail?.trim();
    const title = rawTitle
      .replace(/^\s*(?:(?:episode|ep\.?)\s*#?\d+|#?\d+)\s*(?:[-:–—.]|$)\s*/i, '')
      .trim();
    const previous = byNumber.get(number);
    byNumber.set(number, {
      number,
      title: title || previous?.title,
      thumbnail: thumbnail && /^https:\/\//i.test(thumbnail)
        ? thumbnail
        : previous?.thumbnail,
    });
  }

  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/** Full anime metadata, straight from AniList — legal, stable, no middleman. */
export const anilist = {
  info: async (id: number | string): Promise<AnimeInfo> => {
    const data = await gql<{ Media: RawMedia | null }>(INFO_QUERY, { id: Number(id) });
    const m = data.Media;
    if (!m?.id) throw new AniListError(`No AniList entry for id ${id}`);
    if (m.isAdult === true) throw new AniListError('This title is not available in KitaWatch.');

    return {
      id: m.id,
      title: m.title?.english ?? m.title?.romaji ?? m.title?.native ?? 'Unknown title',
      // All variants kept for the stream resolver's title verifier: providers
      // index shows under romaji, English, or native (H titles especially are
      // often only findable under one of the three).
      altTitles: [m.title?.romaji, m.title?.english, m.title?.native].filter(
        (t): t is string => !!t && t !== (m.title?.english ?? m.title?.romaji ?? m.title?.native),
      ),
      cover: m.coverImage?.large ?? m.coverImage?.medium,
      banner: m.bannerImage ?? undefined,
      synopsis: m.description ? stripHtml(m.description) : undefined,
      genres: m.genres,
      rating: m.meanScore != null ? m.meanScore / 10 : undefined,
      type: m.format,
      status: m.status,
      season: m.season ?? undefined,
      year: m.seasonYear ?? undefined,
      totalEpisodes: m.episodes ?? undefined,
      streamingEpisodes: mapStreamingEpisodes(m.streamingEpisodes),
      isAdult: Boolean(m.isAdult),
      // Next unaired episode (1-based) + unix timestamp. Drives the watch
      // page's episode strip: episodes >= nextAiringEpisode.episode haven't
      // aired yet and must not be clickable — clicking them used to send
      // providers hunting for a nonexistent episode, and some returned a
      // DIFFERENT anime's stream instead of a clean miss.
      nextAiringEpisode: m.nextAiringEpisode?.episode ?? undefined,
      nextAiringAt: m.nextAiringEpisode?.airingAt ?? undefined,
      releaseDate: m.startDate?.year ? String(m.startDate.year) : undefined,
      studios: m.studios?.nodes?.map((s) => s.name).filter((n): n is string => !!n),
    };
  },

  /** Top community recommendations for an anime — AniList direct (covers guaranteed). */
  recommendations: async (id: number | string): Promise<AnimeSummary[]> => {
    const data = await gql<{
      Media?: {
        recommendations?: {
          nodes?: {
            mediaRecommendation?: {
              id?: number;
              title?: { english?: string; romaji?: string };
              coverImage?: { large?: string };
              format?: string;
              isAdult?: boolean;
            } | null;
          }[];
        };
      };
    }>(RECOMMENDATIONS_QUERY, { id: Number(id) });
    return (data.Media?.recommendations?.nodes ?? [])
      .map((n) => n.mediaRecommendation)
      .filter((m): m is NonNullable<typeof m> & { id: number } => !!m && typeof m.id === 'number' && m.isAdult !== true)
      .map((m) => ({
        id: m.id,
        title: m.title?.english ?? m.title?.romaji ?? 'Unknown title',
        cover: m.coverImage?.large,
        type: m.format,
      }));
  },

  /** Franchise relations: sequels, prequels, side stories etc. — clickable
   *  seasons/parts from the detail page. */
  related: async (id: string): Promise<RelatedAnime[]> => {
    const data = await gql<{
      Media?: {
        relations?: {
          edges?: {
            relationType?: string;
            node?: {
              id?: number;
              type?: string;
              title?: { english?: string; romaji?: string };
              coverImage?: { large?: string };
              format?: string;
              status?: string;
              isAdult?: boolean;
            } | null;
          }[];
        };
      };
    }>(RELATED_QUERY, { id: Number(id) });
    const selfId = Number(id);
    return (data.Media?.relations?.edges ?? [])
      // ANIME only — manga/one-shot/novel relations crash the anime page
      // when clicked and have no business in "Seasons & Related".
      .filter(
        (e) =>
          e.node &&
          e.node.type === 'ANIME' &&
          e.node.isAdult !== true &&
          typeof e.node.id === 'number' &&
          e.node.id !== selfId,
      )
      .map((e) => ({
        relation: (e.relationType ?? 'OTHER').replace(/_/g, ' '),
        anime: {
          id: e.node!.id!,
          title: e.node!.title?.english ?? e.node!.title?.romaji ?? 'Unknown title',
          cover: e.node!.coverImage?.large,
          type: e.node!.format,
          status: e.node!.status,
        },
      }));
  },

  /** Fast autocomplete — AniList direct (much snappier than the sidecar). */
  search: async (q: string): Promise<AnimeSummary[]> => {
    const data = await gql<{
      Page: {
        results: {
          id: number;
          title?: { english?: string; romaji?: string };
          coverImage?: { large?: string };
          format?: string;
          isAdult?: boolean;
        }[];
      };
    }>(SEARCH_QUERY, { q });
    return data.Page.results.filter((m) => m.isAdult !== true).map((m) => ({
      id: m.id,
      title: m.title?.english ?? m.title?.romaji ?? 'Unknown title',
      cover: m.coverImage?.large,
      type: m.format,
    }));
  },

  /** Logged-in user profile. */
  viewer: (token: string) =>
    gql<{ Viewer: { id: number; name: string; avatar?: { large?: string } | null } }>(
      VIEWER_QUERY,
      {},
      token,
    ),

  /** The user's AniList favorites, mapped to our AnimeSummary shape. */
  importFavorites: async (token: string, username: string): Promise<AnimeSummary[]> => {
    const data = await gql<{
      User?: {
        favourites?: {
          anime?: {
            nodes?: {
              id?: number;
              title?: { english?: string; romaji?: string };
              coverImage?: { large?: string };
              meanScore?: number | null;
              format?: string;
              isAdult?: boolean;
            }[];
          };
        };
      };
    }>(FAVORITES_QUERY, { name: username }, token);

    const nodes = data.User?.favourites?.anime?.nodes ?? [];
    return nodes
      .filter((n): n is typeof n & { id: number } => typeof n.id === 'number' && n.isAdult !== true)
      .map((n) => ({
        id: n.id,
        title: n.title?.english ?? n.title?.romaji ?? 'Unknown title',
        cover: n.coverImage?.large,
        rating: n.meanScore != null ? n.meanScore / 10 : undefined,
        type: n.format,
      }));
  },

  /** Push a favorite toggle to AniList (fire-and-forget). */
  toggleFavorite: (token: string, id: number) =>
    gql(TOGGLE_FAV_MUTATION, { id: Number(id) }, token).then(() => undefined),
};

/** Open the AniList authorize page in the system browser. */
export async function startAniListOAuth(): Promise<void> {
  // AniList's Implicit Grant uses the redirect URL registered in the client
  // settings. Its documented authorization request only includes client_id
  // and response_type; the access token is returned in the URL fragment.
  const authorizeUrl = new URL(OAUTH_AUTHORIZE);
  authorizeUrl.searchParams.set('client_id', ANILIST_CLIENT_ID);
  authorizeUrl.searchParams.set('response_type', 'token');
  await openExternalUrl(authorizeUrl.toString(), 'same-tab');
}

/**
 * Legacy authorization-code exchange for callbacks created by older KitaWatch
 * builds. Current desktop login uses AniList's implicit grant above and does
 * not require this command or a runtime .env file.
 */
export async function exchangeAuthCode(code: string): Promise<string> {
  try {
    return await invoke<string>('exchange_anilist_token', {
      code,
      clientId: ANILIST_CLIENT_ID,
      clientSecret: null,
      redirectUri: getRedirectUri(),
    });
  } catch (e) {
    throw new AniListError(e instanceof Error ? e.message : String(e));
  }
}
