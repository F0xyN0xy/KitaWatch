import { useEffect, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { Bug, Gamepad2, LogOut, MessageSquareWarning, RefreshCw, Trash2 } from 'lucide-react';
import PageContainer from '@/components/layout/PageContainer';
import Button from '@/components/ui/Button';
import UpdatesPanel from '@/components/UpdatesPanel';
import Disclaimer from '@/components/ui/Disclaimer';
import { useSettingsStore, type Quality, type ThemeAccent, type ThemeStyle } from '@/stores/settingsStore';
import { useAuthStore } from '@/stores/authStore';
import { useAnimeStore } from '@/stores/animeStore';
import { anilist, startAniListOAuth } from '@/services/anilist';
import { completeLogin, markLoginPending, setAuthNotifier } from '@/services/authFlow';
import { getDebugReport } from '@/services/debug';
import { setFullscreenRemember } from '@/services/windowState';
import DiscordAccount from '@/components/DiscordAccount';
import ProviderStatusPanel from '@/components/ProviderStatusPanel';
import SystemCheckPanel from '@/components/SystemCheckPanel';
import { isDesktopApp } from '@/services/platform';

const QUALITIES: Quality[] = ['auto', '1080p', '720p', '480p'];

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!on)}
      role="switch"
      aria-checked={on}
      className={`relative h-6 w-11 shrink-0 rounded-full transition ${on ? 'bg-accent-600' : 'bg-ink-700'}`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`}
      />
    </button>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-white/10 bg-ink-900/90 p-5">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-zinc-500">
        {title}
      </h2>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

export default function Settings() {
  const {
    themeAccent,
    setThemeAccent,
    themeStyle,
    setThemeStyle,
    defaultQuality,
    autoplayNext,
    subtitleEnabled,
    subtitleFontSize,
    subtitleColor,
    preferredSubtitleLanguage,
    setPreferredSubtitleLanguage,
    setDefaultQuality,
    setAutoplayNext,
    setSubtitleEnabled,
    setSubtitleFontSize,
    setSubtitleColor,
    consumetBaseUrl,
    enableConsumetFallback,
    setConsumetBaseUrl,
    setEnableConsumetFallback,
    rememberFullscreen,
    setRememberFullscreen,
    discordRichPresence,
    setDiscordRichPresence,
    autoTrackKitaWatch,
    setAutoTrackKitaWatch,
  } = useSettingsStore();

  const { accessToken, viewer, clear } = useAuthStore();
  const mergeFavorites = useAnimeStore((s) => s.mergeFavorites);

  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [note, setNote] = useState('');
  const [callbackUrl, setCallbackUrl] = useState('');
  const [consumetUrl, setConsumetUrl] = useState(consumetBaseUrl);
  const [copyingReport, setCopyingReport] = useState(false);

  useEffect(() => setAuthNotifier(setNote), []);

  const flash = (msg: string) => {
    setNote(msg);
    setTimeout(() => setNote(''), 4000);
  };

  const connect = async () => {
    markLoginPending(true);
    setConnecting(true);
    try {
      await startAniListOAuth();
      flash('Browser opened — approve the login there');
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not open the browser');
    } finally {
      setConnecting(false);
    }
  };

  const syncFavorites = async () => {
    if (!accessToken || !viewer) return;
    setSyncing(true);
    try {
      const remote = await anilist.importFavorites(accessToken, viewer.name);
      mergeFavorites(remote);
      flash(`Synced ${remote.length} favorites from AniList`);
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const copyDebugReport = async () => {
    setCopyingReport(true);
    try {
      const report = await getDebugReport();
      await navigator.clipboard.writeText(report);
      flash('Debug report copied — paste it into your issue');
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not collect debug report');
    } finally {
      setCopyingReport(false);
    }
  };

  const clearData = () => {
    if (!window.confirm('Clear all local KitaWatch data (settings, list, login)?')) return;
    localStorage.removeItem('kitawatch-settings');
    localStorage.removeItem('kitawatch-favorites');
    localStorage.removeItem('kitawatch-auth');
    localStorage.removeItem('kitawatch-history');
    location.reload();
  };

  return (
    <PageContainer className="!space-y-5 !p-4 md:!p-6">
      <div className="mx-auto w-full max-w-5xl space-y-5">
      <header className="border-b border-white/10 pb-4">
        <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-accent-300">Preferences</p>
        <h1 className="text-3xl font-semibold tracking-tight text-white">Settings</h1>
        <p className="mt-2 max-w-xl text-sm text-zinc-500">Make KitaWatch feel like yours. Your preferences are saved locally on this device.</p>
      </header>
      {note && (
        <p className="rounded-lg bg-ink-900 px-4 py-2 text-sm text-accent-300 ring-1 ring-accent-500/30">
          {note}
        </p>
      )}

      <Section title="AniList">
        {viewer && accessToken ? (
          <>
            <div className="flex items-center gap-3">
              {viewer.avatar ? (
                <img src={viewer.avatar} alt="" className="h-10 w-10 rounded-full object-cover ring-2 ring-accent-500/40" />
              ) : (
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent-600 text-sm font-bold text-white">
                  {viewer.name.slice(0, 2).toUpperCase()}
                </span>
              )}
              <div>
                <p className="text-sm font-semibold text-white">{viewer.name}</p>
                <p className="text-xs text-zinc-500">Connected — favorites sync both ways</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={syncFavorites} disabled={syncing}>
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing...' : 'Sync favorites now'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  clear();
                  flash('Disconnected from AniList');
                }}
              >
                <LogOut className="h-3.5 w-3.5" /> Disconnect
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-zinc-400">
              Optional — log in to sync your list with AniList. You log in with
              your own account; everything works fine without it.
            </p>
            <div>
              <Button onClick={connect} disabled={connecting}>
                {connecting ? 'Opening browser...' : 'Connect AniList account'}
              </Button>
            </div>
            <div className="rounded-lg bg-ink-800/60 p-3 ring-1 ring-white/5">
              <p className="mb-2 text-xs text-zinc-500">
                Trouble? After approving in the browser, paste the callback URL
                (<code>https://kitawatch.free.nf/?oauth_callback=anilist?code=...</code>) — or the raw token from{' '}
                <code>https://anilist.co/api/v2/oauth/pin</code> — here:
              </p>
              <div className="flex gap-2">
                <input
                  value={callbackUrl}
                  onChange={(e) => setCallbackUrl(e.target.value)}
                  placeholder="kitawatch://auth?code=...  or  token"
                  spellCheck={false}
                  className="flex-1 rounded-lg bg-ink-800 px-3 py-2 text-xs text-zinc-200 ring-1 ring-white/10 focus:outline-none focus:ring-2 focus:ring-accent-500/60"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    completeLogin(callbackUrl.trim());
                    setCallbackUrl('');
                  }}
                >
                  Submit
                </Button>
              </div>
            </div>
          </>
        )}
      </Section>

      <Section title="Tracking">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Track playback in the KitaWatch list</p>
            <p className="text-xs text-zinc-600">
              Automatically add anime when a playable source is available. This list is stored
              only on this device and does not create or change AniList entries.
            </p>
          </div>
          <Toggle on={autoTrackKitaWatch} onChange={setAutoTrackKitaWatch} />
        </div>
      </Section>

      <Section title="Appearance">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_250px] lg:items-start">
          <div className="space-y-5">
            <div>
              <p className="text-sm font-medium text-zinc-200">Accent palette</p>
              <p className="mt-1 text-xs text-zinc-500">Buttons, active navigation, focus rings and selected controls.</p>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {([{ value: 'violet', label: 'Violet', color: '#a855f7' }, { value: 'blue', label: 'Ocean blue', color: '#3b82f6' }, { value: 'emerald', label: 'Emerald', color: '#10b981' }, { value: 'rose', label: 'Rose', color: '#f43f5e' }, { value: 'amber', label: 'Amber', color: '#f59e0b' }] as const).map((palette) => (
                  <button key={palette.value} type="button" onClick={() => setThemeAccent(palette.value as ThemeAccent)} aria-pressed={themeAccent === palette.value} className={themeAccent === palette.value ? "flex items-center gap-2.5 rounded-lg border border-accent-400 bg-ink-800 px-3 py-2.5 text-left text-xs text-white" : "flex items-center gap-2.5 rounded-lg border border-white/10 bg-ink-950/50 px-3 py-2.5 text-left text-xs text-zinc-400 hover:border-white/20 hover:text-zinc-200"}>
                    <span className="h-3.5 w-3.5 shrink-0 rounded-full" style={{ backgroundColor: palette.color }} />
                    <span>{palette.label}</span>
                    {themeAccent === palette.value && <span className="ml-auto text-accent-300">✓</span>}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="text-sm font-medium text-zinc-200">Surface style</p>
              <p className="mt-1 text-xs text-zinc-500">Choose the mood of the app background and panels.</p>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {([{ value: 'plum', label: 'Plum', detail: 'Warm charcoal', swatches: ['#17151d', '#201d27', '#c4a7f5'] }, { value: 'midnight', label: 'Midnight', detail: 'Cool blue-black', swatches: ['#10131b', '#171c27', '#93c5fd'] }, { value: 'graphite', label: 'Graphite', detail: 'Neutral charcoal', swatches: ['#171717', '#202020', '#d4d4d4'] }] as const).map((style) => (
                  <button key={style.value} type="button" onClick={() => setThemeStyle(style.value as ThemeStyle)} aria-pressed={themeStyle === style.value} className={themeStyle === style.value ? "rounded-lg border border-accent-400 bg-ink-800 p-2.5 text-left" : "rounded-lg border border-white/10 bg-ink-950/40 p-2.5 text-left hover:border-white/20"}>
                    <span className="mb-2 flex h-8 overflow-hidden rounded-md border border-white/10">
                      {style.swatches.map((color) => <span key={color} className="flex-1" style={{ backgroundColor: color }} />)}
                    </span>
                    <span className="block text-xs font-semibold text-zinc-200">{style.label}</span>
                    <span className="mt-0.5 block text-[11px] text-zinc-500">{style.detail}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-ink-950 p-3">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Live preview</span>
              <span className="h-2 w-2 rounded-full bg-accent-400" />
            </div>
            <div className="rounded-lg border border-white/10 bg-ink-900 p-3">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent-600 text-[11px] font-bold text-white">K</span>
                <div className="min-w-0"><p className="text-xs font-semibold text-zinc-100">KitaWatch</p><p className="text-[10px] text-zinc-500">Your library, your style</p></div>
              </div>
              <div className="mt-4 space-y-2"><div className="h-2 w-3/4 rounded bg-ink-700" /><div className="h-2 w-1/2 rounded bg-ink-800" /></div>
              <div className="mt-4 flex items-center justify-between gap-2"><span className="rounded-md bg-accent-600 px-2.5 py-1.5 text-[10px] font-semibold text-white">Selected</span><span className="rounded-md border border-white/10 px-2.5 py-1.5 text-[10px] text-zinc-400">Secondary</span></div>
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-zinc-500">Changes apply immediately and are saved on this device.</p>
          </div>
        </div>
      </Section>

      <Section title="Playback">
        <p className="text-xs text-zinc-500">
          Choose a source while watching an episode and press Remember beside it to set your preferred provider for SUB or DUB. The preference is saved separately for each audio mode.
        </p>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Default quality</p>
            <p className="text-xs text-zinc-600">Applied by the player</p>
          </div>
          <select
            value={defaultQuality}
            onChange={(e) => setDefaultQuality(e.target.value as Quality)}
            className="rounded-lg bg-ink-800 px-3 py-2 text-sm text-zinc-200 ring-1 ring-white/10 focus:outline-none focus:ring-2 focus:ring-accent-500/60"
          >
            {QUALITIES.map((q) => (
              <option key={q} value={q}>
                {q === 'auto' ? 'Auto' : q}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Subtitles enabled by default</p>
            <p className="text-xs text-zinc-600">Applies to direct video streams. Embedded providers use their own subtitle controls.</p>
          </div>
          <Toggle on={subtitleEnabled} onChange={setSubtitleEnabled} />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Preferred subtitle language</p>
            <p className="text-xs text-zinc-600">Auto follows your device language. External subtitles are searched when the selected source has no matching track.</p>
          </div>
          <select
            value={preferredSubtitleLanguage}
            onChange={(event) => setPreferredSubtitleLanguage(event.target.value)}
            className="max-w-40 rounded-lg bg-ink-800 px-3 py-2 text-sm text-zinc-200 ring-1 ring-white/10 focus:outline-none focus:ring-2 focus:ring-accent-500/60"
          >
            <option value="auto">Auto (device)</option>
            <option value="de">German</option>
            <option value="en">English</option>
            <option value="ja">Japanese</option>
            <option value="es">Spanish</option>
            <option value="fr">French</option>
            <option value="it">Italian</option>
            <option value="pt">Portuguese</option>
            <option value="ru">Russian</option>
            <option value="zh">Chinese</option>
            <option value="ko">Korean</option>
            <option value="nl">Dutch</option>
            <option value="pl">Polish</option>
            <option value="tr">Turkish</option>
          </select>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Subtitle text size</p>
            <p className="text-xs text-zinc-600">Current size: {subtitleFontSize}px</p>
          </div>
          <select value={subtitleFontSize} onChange={(e) => setSubtitleFontSize(Number(e.target.value))} className="rounded-lg bg-ink-800 px-3 py-2 text-sm text-zinc-200 ring-1 ring-white/10 focus:outline-none focus:ring-2 focus:ring-accent-500/60">
            {[16, 18, 20, 22, 24, 28, 32, 36, 40].map((size) => <option key={size} value={size}>{size}px</option>)}
          </select>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Subtitle text color</p>
            <p className="text-xs text-zinc-600">Used for direct-media subtitles.</p>
          </div>
          <input aria-label="Subtitle text color" type="color" value={subtitleColor} onChange={(e) => setSubtitleColor(e.target.value)} className="h-9 w-12 cursor-pointer rounded bg-ink-800 p-1 ring-1 ring-white/10" />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Auto-play next episode</p>
            <p className="text-xs text-zinc-600">Seamless binge sessions</p>
          </div>
          <Toggle on={autoplayNext} onChange={setAutoplayNext} />
        </div>
      </Section>

      <Section title="Window">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Remember fullscreen</p>
            <p className="text-xs text-zinc-600">
              Re-open KitaWatch (and the player) fullscreen if it was fullscreen
              when you closed it
            </p>
          </div>
          <Toggle
            on={rememberFullscreen}
            onChange={(v) => {
              setRememberFullscreen(v);
              setFullscreenRemember(v);
            }}
          />
        </div>
      </Section>

      <DiscordAccount />

      <SystemCheckPanel />

      <ProviderStatusPanel />

      <Section title="Discord Activity">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="flex items-center gap-1.5 text-sm text-zinc-300">
              <Gamepad2 className="h-4 w-4 text-zinc-500" /> Show what you're watching
            </p>
            <p className="text-xs text-zinc-600">
              Rich presence: title + episode while the player is open. Always
              shown under the KitaWatch activity — no setup needed. Only shows
              while Discord is running.
            </p>
          </div>
          <Toggle on={discordRichPresence} onChange={setDiscordRichPresence} />
        </div>
      </Section>

      <Section title="Extra Providers">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Consumet fallback (Gogoanime)</p>
            <p className="text-xs text-zinc-600">
              Independent provider ecosystem, used when Kuhi returns nothing
            </p>
          </div>
          <Toggle on={enableConsumetFallback} onChange={setEnableConsumetFallback} />
        </div>
        <div className="flex gap-2">
          <input
            value={consumetUrl}
            onChange={(e) => setConsumetUrl(e.target.value)}
            spellCheck={false}
            className="flex-1 rounded-lg bg-ink-800 px-3 py-2 text-sm text-zinc-200 ring-1 ring-white/10 focus:outline-none focus:ring-2 focus:ring-accent-500/60"
          />
          <Button variant="outline" size="sm" onClick={() => { setConsumetBaseUrl(consumetUrl.trim()); flash('Saved'); }}>
            Save
          </Button>
        </div>
        <p className="text-xs text-zinc-600">
          Run it with: <code className="text-zinc-400">docker run -p 3000:3000 riimuru/consumet-api</code>
        </p>
      </Section>

      <Section title="Troubleshooting">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Copy debug report</p>
            <p className="text-xs text-zinc-600">
              Sidecar status, port probes and recent logs — paste it into a bug report
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={copyDebugReport} disabled={copyingReport}>
            <Bug className="h-3.5 w-3.5" /> {copyingReport ? 'Collecting...' : 'Copy report'}
          </Button>
        </div>
        <p className="text-xs text-zinc-600">
          Logs live in <code className="text-zinc-400">%APPDATA%\KitaWatch\logs</code>. Launch
          the app with <code className="text-zinc-400">--debug</code> to keep sidecar windows
          visible and raise log verbosity.
        </p>
      </Section>

      <Section title="Data">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-zinc-300">Clear local data</p>
            <p className="text-xs text-zinc-600">
              Settings, My List, history and the AniList login token
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={clearData}>
            <Trash2 className="h-3.5 w-3.5" /> Clear
          </Button>
        </div>
      </Section>

      <Section title="About">
        <p className="text-sm text-zinc-400">KitaWatch v4.4.0</p>
        {!isDesktopApp() && (
          <div className="rounded-lg border border-amber-400/20 bg-amber-400/5 p-3">
            <div className="mb-1 flex items-center gap-2">
              <span className="rounded-md bg-amber-400/15 px-2 py-0.5 text-[10px] font-bold tracking-wider text-amber-300">BETA</span>
              <p className="text-sm font-medium text-zinc-200">KitaWatch Web is in beta</p>
            </div>
            <p className="text-xs leading-relaxed text-zinc-400">
              The web experience is still being improved. Some features, especially browser playback, may be unreliable.
              The desktop application remains the recommended experience for now.
            </p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <a
            href="https://github.com/F0xyN0xy/KitaWatch/issues"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink-800 px-3 py-1.5 text-xs text-zinc-300 ring-1 ring-white/10 transition hover:text-white hover:ring-accent-500/50"
          >
            <MessageSquareWarning className="h-3.5 w-3.5" /> Report a bug / Idea
          </a>
          <a
            href="https://github.com/F0xyN0xy/KitaWatch"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink-800 px-3 py-1.5 text-xs text-zinc-300 ring-1 ring-white/10 transition hover:text-white hover:ring-accent-500/50"
          >
            <GitBranch className="h-3.5 w-3.5" /> GitHub
          </a>
          <a
            href="https://kitawatch.foxynoxy.de/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink-800 px-3 py-1.5 text-xs text-zinc-300 ring-1 ring-white/10 transition hover:text-white hover:ring-accent-500/50"
          >
            Watch on Web
          </a>
        </div>
        <Disclaimer />
      </Section>
      <UpdatesPanel />
      </div>
    </PageContainer>
  );
}