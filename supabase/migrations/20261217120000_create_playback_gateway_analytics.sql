-- Private metadata-only request analytics for the KitaWatch gateway.
-- No raw URLs, hostnames, DNS answers, IP addresses, tokens, referers,
-- cookies, authorization headers, or response bodies are stored.

create table if not exists public.playback_gateway_events (
  request_id uuid primary key,
  occurred_at timestamptz not null default now(),
  method text not null check (method in ('GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE', 'PATCH')),
  endpoint text not null check (endpoint in ('playback', 'health', 'ready', 'root', 'other')),
  client_type text not null check (client_type in ('desktop', 'web', 'unknown')),
  http_status integer not null check (http_status between 100 and 599),
  upstream_status integer check (upstream_status between 100 and 599),
  error_code text,
  duration_ms integer not null check (duration_ms >= 0)
);

create index if not exists playback_gateway_events_occurred_at_idx
  on public.playback_gateway_events (occurred_at desc);
create index if not exists playback_gateway_events_client_time_idx
  on public.playback_gateway_events (client_type, occurred_at desc);
create index if not exists playback_gateway_events_status_time_idx
  on public.playback_gateway_events (http_status, occurred_at desc);

alter table public.playback_gateway_events enable row level security;
revoke all on table public.playback_gateway_events from public, anon, authenticated;
grant insert, select, delete on table public.playback_gateway_events to service_role;

comment on table public.playback_gateway_events is
  'Private metadata-only gateway request telemetry. Retention and access are server-managed.';
