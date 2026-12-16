import { useSettingsStore } from '@/stores/settingsStore';
import { isDesktopApp } from '@/services/platform';

/**
 * Fullscreen persistence, Rust-side (window-state.json in the app config
 * dir). The web version uses normal browser fullscreen behavior instead.
 */

async function invokeSafe<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isDesktopApp()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return (await invoke(cmd, args)) as T;
  } catch {
    return null;
  }
}

/** Startup: sync the "remember" pref and restore the saved fullscreen state. */
export async function initWindowState(): Promise<void> {
  if (!isDesktopApp()) return;
  const { rememberFullscreen } = useSettingsStore.getState();
  await invokeSafe('set_fullscreen_remember', { enabled: rememberFullscreen });
  await invokeSafe('apply_saved_fullscreen');
}

/** Keep Rust's pref in sync when the user flips the Settings toggle. */
export function setFullscreenRemember(enabled: boolean): void {
  if (!isDesktopApp()) return;
  void invokeSafe('set_fullscreen_remember', { enabled });
}
