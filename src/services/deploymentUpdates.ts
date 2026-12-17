const VERSION_URL = '/version.json';
const CHECK_INTERVAL_MS = 30_000;

interface DeploymentVersion {
  buildId?: string;
}

export function startDeploymentUpdateChecks(): () => void {
  let stopped = false;
  let checking = false;
  let reloadScheduled = false;

  const checkForUpdate = async () => {
    if (stopped || checking || reloadScheduled || document.visibilityState === 'hidden') return;
    checking = true;

    try {
      const response = await fetch(VERSION_URL, {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return;

      const version = (await response.json()) as DeploymentVersion;
      if (
        typeof version.buildId === 'string' &&
        version.buildId.length > 0 &&
        version.buildId !== __KITAWATCH_BUILD_ID__
      ) {
        reloadScheduled = true;
        window.location.reload();
      }
    } catch {
      // A temporary network/CDN failure must not interrupt playback.
    } finally {
      checking = false;
    }
  };

  const interval = window.setInterval(() => void checkForUpdate(), CHECK_INTERVAL_MS);
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') void checkForUpdate();
  };
  window.addEventListener('focus', onVisibilityChange);
  document.addEventListener('visibilitychange', onVisibilityChange);
  void checkForUpdate();

  return () => {
    stopped = true;
    window.clearInterval(interval);
    window.removeEventListener('focus', onVisibilityChange);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
