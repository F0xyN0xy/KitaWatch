import { invoke } from '@tauri-apps/api/core';
import { isDesktopApp } from '@/services/platform';

/** One-click desktop diagnostics: sidecar presence, port/HTTP probes,
 *  startup notes, and recent sidecar logs. */
export async function getDebugReport(): Promise<string> {
  if (!isDesktopApp()) {
    throw new Error('Desktop diagnostics are only available in the KitaWatch desktop app.');
  }
  return invoke<string>('collect_debug_report');
}
