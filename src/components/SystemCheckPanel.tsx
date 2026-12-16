import { useCallback, useEffect, useState } from 'react';
import { Activity, CheckCircle2, CircleAlert, CircleX, RefreshCw, Wrench } from 'lucide-react';
import Button from '@/components/ui/Button';
import { api } from '@/services/api';
import { useSettingsStore } from '@/stores/settingsStore';
import { isDesktopApp } from '@/services/platform';
import { getActiveProxyBaseUrl, getNativePlaybackProxyBaseUrl } from '@/services/nativePlaybackProxy';

type Status = 'checking' | 'pass' | 'warning' | 'fail';
type Check = {
  id: string;
  label: string;
  detail: string;
  status: Status;
  fix?: string;
};

function platformCheck(): Check {
  const ua = navigator.userAgent;
  const platform = navigator.platform || 'Unknown platform';
  const isDesktopOS = /Windows|Win32|Linux|Macintosh|MacIntel/i.test(`${ua} ${platform}`);
  return {
    id: 'os',
    label: 'Operating system',
    detail: `${platform} · ${isDesktopOS ? 'desktop platform detected' : 'platform not recognized'}`,
    status: isDesktopOS ? 'pass' : 'warning',
    fix: isDesktopOS ? undefined : 'KitaWatch is primarily tested on Windows and desktop Linux. Some features may differ on this platform.',
  };
}

function StatusIcon({ status }: { status: Status }) {
  if (status === 'checking') return <Activity className="h-4 w-4 animate-pulse text-amber-300" />;
  if (status === 'pass') return <CheckCircle2 className="h-4 w-4 text-emerald-400" />;
  if (status === 'warning') return <CircleAlert className="h-4 w-4 text-amber-300" />;
  return <CircleX className="h-4 w-4 text-rose-400" />;
}

export default function SystemCheckPanel() {
  const proxyBaseUrl = useSettingsStore((s) => s.proxyBaseUrl);
  const [checks, setChecks] = useState<Check[]>([]);
  const [running, setRunning] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);

  const runChecks = useCallback(async () => {
    const desktop = isDesktopApp();
    const nativeProxy = desktop && Boolean(getNativePlaybackProxyBaseUrl());
    setRunning(true);
    setChecks([
      platformCheck(),
      { id: 'api', label: 'Hosted KitaWatch API', detail: 'Checking the hosted KitaWatch API status endpoint…', status: 'checking' },
      { id: 'watch-providers', label: 'Unified watch providers', detail: 'Checking the watch-provider adapter status…', status: 'checking' },
      { id: 'anivexa', label: 'Hosted Anivexa adapter', detail: 'Checking the Anivexa health endpoint…', status: 'checking' },
      { id: 'gateway', label: 'Hosted playback gateway', detail: 'Checking signed playback relay configuration…', status: 'checking' },
      ...(desktop ? [{ id: 'proxy', label: nativeProxy ? 'Native Rust playback proxy' : 'Legacy playback proxy sidecar', detail: 'Checking the local playback proxy…', status: 'checking' as const }] : []),
    ]);

    const proxyPromise = desktop
      ? fetch(`${getActiveProxyBaseUrl(proxyBaseUrl)}${nativeProxy ? '/health' : '/openapi.json'}`, { signal: AbortSignal.timeout(5000) })
      : null;

    const [results, proxyResults] = await Promise.all([
      Promise.allSettled([
        api.providersStatus(),
        api.watchProvidersStatus(),
        api.anivexaHealthStatus(),
        api.playbackGatewayStatus(),
      ]),
      proxyPromise ? Promise.allSettled([proxyPromise]) : Promise.resolve([]),
    ]);

    const [apiResult, watchProvidersResult, anivexaHealthResult, gatewayResult] = results;
    const proxyResult = proxyResults[0];
    const next: Check[] = [platformCheck()];

    if (apiResult.status === 'fulfilled') {
      next.push({
        id: 'api',
        label: 'Hosted KitaWatch API',
        detail: 'The hosted API status endpoint responded. Metadata and provider requests can be attempted.',
        status: 'pass',
      });
    } else {
      next.push({
        id: 'api',
        label: 'Hosted KitaWatch API',
        detail: apiResult.reason instanceof Error ? apiResult.reason.message : 'The hosted API status request failed.',
        status: 'fail',
        fix: 'Check your internet connection and retry. If the hosted API remains unavailable, wait and try again later; use Copy debug report in Troubleshooting if the problem persists.',
      });
    }

    if (watchProvidersResult.status === 'fulfilled') {
      next.push({
        id: 'watch-providers',
        label: 'Unified watch providers',
        detail: 'The hosted watch-provider status endpoint responded. This confirms route availability, not that every provider is configured or returning streams.',
        status: 'pass',
      });
    } else {
      next.push({
        id: 'watch-providers',
        label: 'Unified watch providers',
        detail: watchProvidersResult.reason instanceof Error ? watchProvidersResult.reason.message : 'The watch-provider status request failed.',
        status: 'warning',
        fix: 'Check the deployed Kuhi API version and its unified watch-provider adapter configuration.',
      });
    }

    if (anivexaHealthResult.status === 'fulfilled') {
      next.push({
        id: 'anivexa',
        label: 'Hosted Anivexa adapter',
        detail: `Anivexa is healthy; ${anivexaHealthResult.value.providerCount} provider adapters are registered (not individually probed).`,
        status: 'pass',
      });
    } else {
      next.push({
        id: 'anivexa',
        label: 'Hosted Anivexa adapter',
        detail: anivexaHealthResult.reason instanceof Error ? anivexaHealthResult.reason.message : 'The Anivexa health request failed.',
        status: 'warning',
        fix: 'Check Anivexa deployment health and the Kuhi API adapter connection.',
      });
    }

    if (gatewayResult.status === 'fulfilled' && gatewayResult.value.enabled) {
      next.push({
        id: 'gateway',
        label: 'Hosted playback gateway',
        detail: `The signed relay is enabled and reports ${gatewayResult.value.allowlistedHostCount ?? 0} allowlisted host(s).`,
        status: 'pass',
      });
    } else if (gatewayResult.status === 'fulfilled') {
      next.push({
        id: 'gateway',
        label: 'Hosted playback gateway',
        detail: desktop
          ? 'The hosted relay is not enabled. Playback may still use the local proxy for sources without gateway URLs.'
          : 'The hosted relay is not enabled. Browser playback requires a signed hosted gateway URL for cross-origin media.',
        status: 'warning',
        fix: 'Configure PLAYBACK_SIGNING_SECRET and PLAYBACK_ALLOWED_HOSTS on the hosted KitaWatch API before relying on browser playback.',
      });
    } else {
      next.push({
        id: 'gateway',
        label: 'Hosted playback gateway',
        detail: gatewayResult.reason instanceof Error ? gatewayResult.reason.message : 'Could not read hosted gateway status.',
        status: 'warning',
        fix: desktop
          ? 'The local proxy remains the fallback. Check the hosted API if gateway playback is expected.'
          : 'Browser playback depends on the hosted gateway. Check the hosted API and its playback relay configuration.',
      });
    }

    if (proxyResult) {
      if (proxyResult.status === 'fulfilled' && proxyResult.value.ok) {
        next.push({
          id: 'proxy',
          label: nativeProxy ? 'Native Rust playback proxy' : 'Legacy playback proxy sidecar',
          detail: nativeProxy
            ? 'The in-process Rust proxy responded to its health endpoint.'
            : 'The legacy local proxy sidecar responded to its OpenAPI endpoint.',
          status: 'pass',
        });
      } else {
        const detail = proxyResult.status === 'rejected'
          ? (proxyResult.reason instanceof Error ? proxyResult.reason.message : 'The proxy request failed.')
          : `Proxy returned HTTP ${proxyResult.value.status}.`;
        next.push({
          id: 'proxy',
          label: nativeProxy ? 'Native Rust playback proxy' : 'Legacy playback proxy sidecar',
          detail,
          status: 'fail',
          fix: 'Restart KitaWatch and check the native proxy startup message in the debug report. The Python sidecar is only a temporary compatibility fallback.',
        });
      }
    }

    setChecks(next);
    setCheckedAt(Date.now());
    setRunning(false);
  }, [proxyBaseUrl]);

  useEffect(() => {
    void runChecks();
  }, [runChecks]);

  const failures = checks.filter((check) => check.status === 'fail').length;
  const warnings = checks.filter((check) => check.status === 'warning').length;

  return (
    <section className="rounded-xl bg-ink-900 p-4 ring-1 ring-white/5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-widest text-zinc-500">System Check</h2>
          <p className="text-sm text-zinc-300">
            {running ? 'Checking system connections…' : failures ? `${failures} check(s) need attention` : warnings ? 'Checks completed with a warning' : 'System checks completed'}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void runChecks()} disabled={running}>
          <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
          {running ? 'Checking…' : 'Run again'}
        </Button>
      </div>

      <div className="mt-4 space-y-3">
        {checks.map((check) => (
          <div key={check.id} className="flex items-start gap-3">
            <StatusIcon status={check.status} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-zinc-200">{check.label}</p>
              <p className="mt-0.5 break-words text-xs text-zinc-500">{check.detail}</p>
              {check.fix && (
                <p className="mt-1 flex items-start gap-1.5 text-xs text-amber-200/90">
                  <Wrench className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>Suggested fix: {check.fix}</span>
                </p>
              )}
            </div>
          </div>
        ))}
      </div>

      <p className="mt-4 text-xs text-zinc-600">
        {checkedAt ? `Last checked ${new Date(checkedAt).toLocaleTimeString()} · ` : ''}
        A passing connection check confirms the endpoint responded; it does not guarantee every provider or episode is playable.
      </p>
    </section>
  );
}
