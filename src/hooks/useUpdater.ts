import { useEffect, useState } from 'react';
import type { Update } from '@tauri-apps/plugin-updater';
import { isDesktopApp } from '@/services/platform';

type UpdaterState =
  | { kind: 'idle' }
  | { kind: 'available'; update: Update }
  | { kind: 'installing' }
  | { kind: 'installed' };

/** Checks GitHub Releases for a newer version on desktop launch (silent if none). */
export function useUpdater() {
  const [state, setState] = useState<UpdaterState>({ kind: 'idle' });

  useEffect(() => {
    if (!isDesktopApp()) return;

    let cancelled = false;
    void import('@tauri-apps/plugin-updater')
      .then(({ check }) => check())
      .then((update) => {
        if (!cancelled && update?.available) {
          setState({ kind: 'available', update });
        }
      })
      .catch(() => {
        // Updater not configured, offline, or unavailable — stay silent.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const install = async () => {
    if (state.kind !== 'available' || !isDesktopApp()) return;
    setState({ kind: 'installing' });
    try {
      await state.update.downloadAndInstall();
      setState({ kind: 'installed' });
    } catch {
      setState({ kind: 'available', update: state.update });
    }
  };

  const dismiss = () => setState({ kind: 'idle' });

  return { state, install, dismiss };
}
