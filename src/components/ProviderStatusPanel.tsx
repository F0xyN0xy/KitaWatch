import { useCallback, useEffect, useState } from 'react';
import { Activity, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import Button from '@/components/ui/Button';
import { api } from '@/services/api';
import type { ProviderStatus as ProviderStatusData } from '@/types';

type CheckState = 'checking' | 'available' | 'unavailable';

const ADAPTER_LABELS: Record<string, string> = {
  kuhi: 'Kuhi adapter',
  anivexa: 'Anivexa adapter',
};

export default function ProviderStatusPanel() {
  const [state, setState] = useState<CheckState>('checking');
  const [data, setData] = useState<ProviderStatusData | null>(null);
  const [error, setError] = useState('');
  const [checkedAt, setCheckedAt] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    setState('checking');
    setError('');
    try {
      const result = await api.providersStatus();
      setData(result);
      setState('available');
      setCheckedAt(Date.now());
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : 'Could not reach the KitaWatch API');
      setState('unavailable');
      setCheckedAt(Date.now());
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const adapters = Object.entries(data?.adapters ?? {});
  const statusIcon =
    state === 'checking' ? (
      <Activity className="h-4 w-4 animate-pulse text-amber-300" />
    ) : state === 'available' ? (
      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
    ) : (
      <XCircle className="h-4 w-4 text-rose-400" />
    );

  return (
    <section className="rounded-2xl bg-ink-900 p-5 ring-1 ring-white/5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-widest text-zinc-500">
            Provider Status
          </h2>
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            {statusIcon}
            {state === 'checking'
              ? 'Checking KitaWatch API…'
              : state === 'available'
                ? 'KitaWatch API reachable'
                : 'KitaWatch API unavailable'}
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={state === 'checking'}>
          <RefreshCw className={`h-3.5 w-3.5 ${state === 'checking' ? 'animate-spin' : ''}`} />
          {state === 'checking' ? 'Checking…' : 'Refresh'}
        </Button>
      </div>

      {state === 'unavailable' && (
        <p role="status" className="mt-3 text-xs text-rose-300">
          {error || 'The status request failed.'}
        </p>
      )}

      {state === 'available' && adapters.length > 0 && (
        <ul className="mt-4 space-y-2">
          {adapters.map(([name, adapter]) => {
            const configured = adapter.configured === true;
            const registered = adapter.registered === true;
            return (
              <li key={name} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="flex min-w-0 items-center gap-2 text-zinc-300">
                  {registered && configured ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  )}
                  <span className="truncate">{ADAPTER_LABELS[name] ?? name}</span>
                </span>
                <span className="text-xs text-zinc-500">
                  {registered ? 'Registered' : 'Not registered'}
                  {' · '}
                  {configured ? 'Configured' : 'Not configured'}
                </span>
                {adapter.reason && (
                  <span className="w-full text-right text-xs text-zinc-500">{adapter.reason}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {state === 'available' && adapters.length === 0 && (
        <p className="mt-3 text-xs text-zinc-500">
          The KitaWatch API responded, but it did not return adapter status information.
        </p>
      )}

      <p className="mt-4 text-xs text-zinc-600">
        {checkedAt ? `Last checked ${new Date(checkedAt).toLocaleTimeString()} · ` : ''}
        This endpoint reports adapter registration and configuration, not live provider availability or guaranteed playback.
      </p>
    </section>
  );
}
