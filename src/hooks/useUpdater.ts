import { useEffect, useRef, useState } from 'react';
import type { Update } from '@tauri-apps/plugin-updater';
import { isDesktopApp } from '@/services/platform';

const UPDATE_CHECK_INTERVAL = 6 * 60 * 60 * 1000;

type UpdaterState =
  | { kind: 'idle' }
  | { kind: 'downloading'; version: string }
  | { kind: 'ready'; update: Update }
  | { kind: 'installing' }
  | { kind: 'installed' };

/**
 * Checks for updates on launch and every six hours.
 * Available updates are downloaded in the background; installation waits
 * until the user chooses to restart, so playback is never interrupted.
 */
export function useUpdater() {
  const [state, setState] = useState<UpdaterState>({ kind: 'idle' });
  const stateRef = useRef<UpdaterState>({ kind: 'idle' });
  const dismissedVersionRef = useRef<string | null>(null);

  const updateState = (next: UpdaterState) => {
    stateRef.current = next;
    setState(next);
  };

  useEffect(() => {
    if (!isDesktopApp()) return;

    let cancelled = false;
    let checking = false;

    const checkForUpdates = async () => {
      if (checking || cancelled) return;
      if (stateRef.current.kind === 'ready' || stateRef.current.kind === 'installing') return;

      checking = true;
      try {
        const { check } = await import('@tauri-apps/plugin-updater');
        const update = await check();
        if (cancelled || update === null) return;
        if (dismissedVersionRef.current === update.version) return;

        updateState({ kind: 'downloading', version: update.version });
        await update.download();

        if (!cancelled) updateState({ kind: 'ready', update });
      } catch {
        // Offline, no release, or download failure: retry at the next interval.
        if (!cancelled && stateRef.current.kind === 'downloading') {
          updateState({ kind: 'idle' });
        }
      } finally {
        checking = false;
      }
    };

    void checkForUpdates();
    const interval = window.setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  const install = async () => {
    if (stateRef.current.kind !== 'ready' || !isDesktopApp()) return;

    const update = stateRef.current.update;
    updateState({ kind: 'installing' });
    try {
      // On Windows, Tauri launches the installer, exits KitaWatch, and
      // restarts the app after installation (the default updater behavior).
      await update.install();
      updateState({ kind: 'installed' });
    } catch {
      updateState({ kind: 'ready', update });
    }
  };

  const dismiss = () => {
    if (stateRef.current.kind === 'ready') {
      dismissedVersionRef.current = stateRef.current.update.version;
    } else if (stateRef.current.kind === 'downloading') {
      dismissedVersionRef.current = stateRef.current.version;
    }
    updateState({ kind: 'idle' });
  };

  return { state, install, dismiss };
}
