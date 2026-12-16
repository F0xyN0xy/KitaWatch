import { useSettingsStore } from '@/stores/settingsStore';
import { isDesktopApp } from '@/services/platform';

/**
 * Discord Rich Presence bridge. Desktop-only; failures are swallowed so
 * presence can never break playback or navigation.
 */

const send = async (cmd: string, args: Record<string, unknown>) => {
  if (!isDesktopApp()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke(cmd, args);
  } catch (e) {
    console.warn('[discord] invoke failed:', cmd, e);
  }
};

/** Show "Watching X — Episode N" in Discord. No-op unless enabled + configured. */
export function setDiscordPresence(details: string, state?: string): void {
  const { discordRichPresence, discordAppId } = useSettingsStore.getState();
  if (!isDesktopApp() || !discordRichPresence || !discordAppId) return;
  void send('discord_presence_set', {
    appId: discordAppId,
    details,
    state: state ?? null,
    start: Math.floor(Date.now() / 1000),
  });
}

/** Remove the presence (navigating away from the watch page). */
export function clearDiscordPresence(): void {
  if (!isDesktopApp() || !useSettingsStore.getState().discordRichPresence) return;
  void send('discord_presence_clear', {});
}
