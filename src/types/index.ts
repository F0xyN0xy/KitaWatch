// KitaWatch unified API response shapes. Keep network-facing fields defensive.

/** v3 list endpoints return a paginated envelope. */
export interface Paged<T> {
  page: number;
  perPage: number;
  total: number;
  hasNextPage: boolean;
  results: T[];
}

export interface AnimeSummary {
  id: number;
  title: string;
  cover?: string;
  banner?: string;
  rating?: number;
  type?: string;
  subCount?: number;
  dubCount?: number;
  totalEpisodes?: number;
  genres?: string[];
  season?: string;
  year?: number;
  status?: string;
  isAdult?: boolean;
  /** Next UNAIRED episode number (1-based) for currently-airing shows.
   *  Episodes >= this haven't aired yet. Undefined for finished shows or
   *  when AniList doesn't know the schedule. */
  nextAiringEpisode?: number;
  /** Unix seconds when the next episode airs. */
  nextAiringAt?: number;
}

export interface SpotlightAnime extends AnimeSummary {
  description?: string;
}

export interface AnimeInfo extends AnimeSummary {
  /** Episode artwork exposed directly by AniList when available. */
  streamingEpisodes?: EpisodeSummary[];
  synopsis?: string;
  releaseDate?: string;
  studios?: string[];
  /** Other title variants from AniList (romaji/english/native minus the
   *  canonical one) — used by the stream resolver to verify provider hits
   *  without extra network requests. */
  altTitles?: string[];
}

export interface EpisodeSummary {
  number: number;
  title?: string;
  thumbnail?: string;
  hasSub?: boolean;
  hasDub?: boolean;
}

export interface StreamSource {
  /**
   * - embed:   provider-approved page meant to be framed (iframe)
   * - hls/mp4: direct media, played by ArtPlayer
   * - unknown: a URL whose media type could not be established; never played
   *            (see services/sourceType.ts)
   * - dash:    reserved, no player support yet — treated like 'unknown'
   */
  type: 'hls' | 'mp4' | 'dash' | 'embed' | 'unknown';
  url: string;
  /** Signed URL on the hosted KitaWatch API; preferred over the upstream URL. */
  gatewayUrl?: string;
  /** Why a gateway URL was not issued (e.g. unavailable or unsupported_embed). */
  gatewayStatus?: string;
  referer?: string;
  /** Adapter that produced this stream (e.g. reanime, animegg, 2dhive). */
  provider?: string;
  /** Actual playback server label; kept separate from the adapter identity. */
  server?: string;
  audio?: 'sub' | 'dub';
  quality?: string;
  /** Route playback through the local proxy (referer-locked hosts). */
  viaProxy?: boolean;
  /** Pre-play probe result (see services/probe.ts): true = playable,
   *  false = dead, undefined = not probed / inconclusive. */
  verified?: boolean;
  /** Why this source cannot be played in-app (e.g. provider forbids framing). */
  unsupportedReason?: string;
  /** Subtitle tracks associated with this exact stream source. */
  subtitles?: SubtitleTrack[];
}

export interface SubtitleTrack {
  url: string;
  /** Signed subtitle relay URL on the hosted KitaWatch API. */
  gatewayUrl?: string;
  gatewayStatus?: string;
  lang: string;
  source?: 'provider' | 'opensubtitles';
  format?: 'srt' | 'vtt' | 'ass' | 'ssa';
  release?: string;
  fileId?: number;
}

export interface ExtractResponse {
  anilistId?: number;
  episode?: number;
  provider?: string;
  defaultProvider?: string;
  streams: StreamSource[];
  subtitles?: SubtitleTrack[];
}

/** GET /providers/unified/status */
export interface ProviderStatus {
  adapters?: Record<
    string,
    {
      configured?: boolean;
      registered?: boolean;
      baseUrlConfigured?: boolean;
      reason?: string | null;
    }
  >;
}
/** GET /providers/watch/status */
export interface WatchProviderStatus {
  kuhi?: { configured?: boolean; registered?: boolean };
  anivexa?: { configured?: boolean; registered?: boolean; providerCount?: number; error?: string | null };
}

/** GET /playback/status */
export interface PlaybackGatewayStatus {
  enabled: boolean;
  allowlistedHostCount?: number;
  tokenTtlSeconds?: number;
  maxConcurrentRequests?: number;
}

export type AudioType = 'sub' | 'dub';

export type FilterSort =
  | 'TRENDING_DESC'
  | 'POPULARITY_DESC'
  | 'SCORE_DESC'
  | 'START_DATE_DESC'
  | 'FAVOURITES_DESC'
  | 'UPDATED_AT_DESC';