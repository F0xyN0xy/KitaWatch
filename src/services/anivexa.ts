export interface AnimeIdMappings {
  mappings?: {
    malId?: number | null;
    anidbId?: number | null;
  };
}

/**
 * Fetch cross-database IDs through the public KitaWatch API.
 * The desktop client never receives or calls the private Anivexa service URL.
 */
export async function mapAnime(
  anilistId: number | string,
  apiBaseUrl: string,
): Promise<AnimeIdMappings> {
  const id = Number(anilistId);
  if (!Number.isSafeInteger(id) || id <= 0) return {};

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const url = apiBaseUrl + '/anivexa/map/' + encodeURIComponent(String(id));
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error('KitaWatch API mapping request failed: HTTP ' + response.status);
    }
    const payload = (await response.json()) as AnimeIdMappings;
    return payload && typeof payload === 'object' ? payload : {};
  } finally {
    clearTimeout(timer);
  }
}
