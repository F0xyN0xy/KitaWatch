import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Quality = 'auto' | '1080p' | '720p' | '480p';
export type ThemeAccent = 'violet' | 'blue' | 'emerald' | 'rose' | 'amber';
export type ThemeStyle = 'plum' | 'midnight' | 'graphite';

/** Provider order for the source list (prefix match on the "server" tag). */
export const PROVIDER_PRIORITY = [
  // Kuhi native + Anivexa providers (server tags are the bare provider name)
  'anizone',
  'anineko',
  'anikoto',
  'aniwaves',
  'kaa',
  'anibd',
  'animegg',
  'mkissa',
  'animeonsen',
  // Additional Anivexa providers (lower priority unless moved by the user)
  'anidbapp',
  '2dhive',
  'animenosub',
  'senshi',
  'animedunya',
  // standalone providers
  'anify',
  'anikage',
  '1anime',
  'consumet',
  'animepahe',
] as const;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function isLoopbackUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url) return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The playback proxy is a bundled local sidecar. Ignore remote build-time
 * proxy URLs so a stale environment value cannot redirect local proxy calls.
 * Provider discovery, including Anivexa, is routed through the public
 * KitaWatch API and is not configured in this client-side store.
 */
function localProxyDefault(env: unknown, fallback: string): string {
  return isLoopbackUrl(env) ? (env as string) : fallback;
}

interface SettingsState {
  themeAccent: ThemeAccent;
  themeStyle: ThemeStyle;
  defaultQuality: Quality;
  autoplayNext: boolean;
  /** Show subtitles by default in direct-media playback. */
  subtitleEnabled: boolean;
  /** Preferred subtitle language; auto follows the device locale. */
  preferredSubtitleLanguage: string;
  /** Subtitle font size in pixels. */
  subtitleFontSize: number;
  /** Subtitle text color as a CSS hex color. */
  subtitleColor: string;
  /** Font family used by direct-stream subtitles. */
  subtitleFontFamily: string;
  /** Render subtitle text in bold. */
  subtitleBold: boolean;
  /** Add a strong dark outline for readability. */
  subtitleOutline: boolean;
  providerPriority: string[];
  /** Preferred source provider for each audio mode; empty means automatic. */
  preferredSubProvider: string;
  preferredDubProvider: string;
  consumetBaseUrl: string;
  enableConsumetFallback: boolean;
  /** Local proxy fallback URL; desktop prefers the in-process Rust proxy. */
  proxyBaseUrl: string;
  enableAnivexa: boolean;
  /** #4: remember fullscreen state and restore it on the next playback. */
  rememberFullscreen: boolean;
  /** #4: last fullscreen state (internal, persisted). */
  lastFullscreen: boolean;
  /** Automatically add playable anime to the device-local KitaWatch list. */
  autoTrackKitaWatch: boolean;
  /** Show the current anime/episode as Discord activity. */
  discordRichPresence: boolean;
  /**
   * Discord Application ID the rich presence connects with. Locked to
   * KitaWatch's own application — presence works out of the box for every
   * user (Settings only exposes an on/off toggle).
   */
  discordAppId: string;
  setThemeAccent: (accent: ThemeAccent) => void;
  setThemeStyle: (style: ThemeStyle) => void;
  setDefaultQuality: (q: Quality) => void;
  setAutoplayNext: (v: boolean) => void;
  setSubtitleEnabled: (v: boolean) => void;
  setPreferredSubtitleLanguage: (language: string) => void;
  setSubtitleFontSize: (v: number) => void;
  setSubtitleColor: (v: string) => void;
  setSubtitleFontFamily: (v: string) => void;
  setSubtitleBold: (v: boolean) => void;
  setSubtitleOutline: (v: boolean) => void;
  setProviderPriority: (order: string[]) => void;
  setPreferredSubProvider: (provider: string) => void;
  setPreferredDubProvider: (provider: string) => void;
  setConsumetBaseUrl: (url: string) => void;
  setEnableConsumetFallback: (v: boolean) => void;
  setProxyBaseUrl: (url: string) => void;
  setEnableAnivexa: (v: boolean) => void;
  setRememberFullscreen: (v: boolean) => void;
  setLastFullscreen: (v: boolean) => void;
  setAutoTrackKitaWatch: (v: boolean) => void;
  setDiscordRichPresence: (v: boolean) => void;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      themeAccent: 'violet',
      themeStyle: 'plum',
      defaultQuality: 'auto',
      autoplayNext: true,
      subtitleEnabled: true,
      preferredSubtitleLanguage: 'auto',
      subtitleFontSize: 24,
      subtitleColor: '#ffffff',
      subtitleFontFamily: 'Arial, sans-serif',
      subtitleBold: false,
      subtitleOutline: true,
      providerPriority: [...PROVIDER_PRIORITY],
      preferredSubProvider: '',
      preferredDubProvider: '',
      // Consumet is user-self-hostable (docker) and NOT bundled with the app,
      // so the fallback is opt-in — enabling it without a local instance
      // just adds a guaranteed connection-refused to every episode.
      consumetBaseUrl: import.meta.env.VITE_CONSUMET_BASE_URL ?? 'http://localhost:3000',
      enableConsumetFallback: false,
      proxyBaseUrl: localProxyDefault(import.meta.env.VITE_PROXY_BASE_URL, 'http://localhost:8001'),
      enableAnivexa: true,
      rememberFullscreen: true,
      lastFullscreen: false,
      // Keep the local playback list enabled by default; users can opt out.
      autoTrackKitaWatch: true,
      // Rich presence is on by default and always uses KitaWatch's own
      // Discord application — users never need a Developer Portal app.
      discordRichPresence: true,
      discordAppId: '1553307716758536202',
      setThemeAccent: (themeAccent) => set({ themeAccent }),
      setThemeStyle: (themeStyle) => set({ themeStyle }),
      setDefaultQuality: (defaultQuality) => set({ defaultQuality }),
      setAutoplayNext: (autoplayNext) => set({ autoplayNext }),
      setSubtitleEnabled: (subtitleEnabled) => set({ subtitleEnabled }),
      setPreferredSubtitleLanguage: (preferredSubtitleLanguage) => set({ preferredSubtitleLanguage }),
      setSubtitleFontSize: (subtitleFontSize) =>
        set({ subtitleFontSize: Math.min(40, Math.max(14, Math.round(subtitleFontSize))) }),
      setSubtitleColor: (subtitleColor) => set({ subtitleColor }),
      setSubtitleFontFamily: (subtitleFontFamily) => set({ subtitleFontFamily }),
      setSubtitleBold: (subtitleBold) => set({ subtitleBold }),
      setSubtitleOutline: (subtitleOutline) => set({ subtitleOutline }),
      setProviderPriority: (providerPriority) => set({ providerPriority }),
      setPreferredSubProvider: (preferredSubProvider) => set({ preferredSubProvider }),
      setPreferredDubProvider: (preferredDubProvider) => set({ preferredDubProvider }),
      setConsumetBaseUrl: (consumetBaseUrl) => set({ consumetBaseUrl }),
      setEnableConsumetFallback: (enableConsumetFallback) =>
        set({ enableConsumetFallback }),
      setProxyBaseUrl: (proxyBaseUrl) => set({ proxyBaseUrl }),
      setEnableAnivexa: (enableAnivexa) => set({ enableAnivexa }),
      setRememberFullscreen: (rememberFullscreen) => set({ rememberFullscreen }),
      setLastFullscreen: (lastFullscreen) => set({ lastFullscreen }),
      setAutoTrackKitaWatch: (autoTrackKitaWatch) => set({ autoTrackKitaWatch }),
      setDiscordRichPresence: (discordRichPresence) => set({ discordRichPresence }),
    }),
    {
      name: 'kitawatch-settings',
      version: 18,
      migrate: (persisted, version) => {
        const s = { ...((persisted as Partial<SettingsState>) ?? {}) };
        if (version < 2) {
          // The playback proxy is a local sidecar and must use loopback.
          // Anivexa is migrated separately below to its hosted endpoint.
          if (!isLoopbackUrl(s.proxyBaseUrl)) s.proxyBaseUrl = 'http://localhost:8001';
        }
        if (version < 3) {
          // v2 still trusted the hosted Consumet default: old releases
          // pointed it at api.kitawatch.nx.kg, which no longer resolves.
          // Remote self-hosted Consumet stays allowed — only the dead
          // hosted domain is reset.
          if (
            typeof s.consumetBaseUrl !== 'string' ||
            s.consumetBaseUrl.includes('kitawatch.free.nf')
          ) {
            s.consumetBaseUrl = 'http://localhost:3000';
          }
        }
        if (version < 5) {
          // Rich presence became built-in: lock to the shared KitaWatch
          // Discord application ID so no user needs their own app.
          if (!s.discordAppId) s.discordAppId = '1553307716758536202';
          if (s.discordRichPresence == null) s.discordRichPresence = true;
        }
        if (version < 9) {
          s.subtitleEnabled = s.subtitleEnabled ?? true;
          s.subtitleFontSize = s.subtitleFontSize ?? 24;
          s.subtitleColor = s.subtitleColor ?? '#ffffff';
        }
        if (version < 17) {
          s.preferredSubtitleLanguage = s.preferredSubtitleLanguage ?? 'auto';
        }
        if (version < 18) {
          if (Array.isArray(s.providerPriority)) {
            s.providerPriority = s.providerPriority.filter((provider) =>
              typeof provider === 'string' && provider.toLowerCase() !== 'reanime',
            );
          }
          if (s.preferredSubProvider?.toLowerCase() === 'reanime') s.preferredSubProvider = '';
          if (s.preferredDubProvider?.toLowerCase() === 'reanime') s.preferredDubProvider = '';
        }
        if (version < 10) {
          s.subtitleFontFamily = s.subtitleFontFamily ?? 'Arial, sans-serif';
          s.subtitleBold = s.subtitleBold ?? false;
          s.subtitleOutline = s.subtitleOutline ?? true;
        }
        if (version < 11) {
          // Existing users get local playback tracking enabled unless they
          // explicitly opt out after this setting is introduced.
          s.autoTrackKitaWatch = s.autoTrackKitaWatch ?? true;
        }
        if (version < 12) {
          s.themeAccent = s.themeAccent ?? 'violet';
        }
        if (version < 13) {
          s.themeStyle = s.themeStyle ?? 'plum';
        }
        if (version < 15) {
          delete (s as Partial<SettingsState> & { anivexaBaseUrl?: string }).anivexaBaseUrl;
        }
        const legacy = s as Partial<SettingsState> & {
          showAdultContent?: boolean;
          updateAdultProgress?: boolean;
          adultProvidersUnavailable?: boolean;
        };
        delete legacy.showAdultContent;
        delete legacy.updateAdultProgress;
        delete legacy.adultProvidersUnavailable;
        return s as SettingsState;
      },
    },
  ),
);