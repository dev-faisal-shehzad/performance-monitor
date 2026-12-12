-- performance-monitor receiver schema for Supabase (Postgres).
-- Run this once in Supabase → SQL Editor. Then create a PRIVATE Storage bucket
-- named 'screenshots' (Storage → New bucket, Public = off).
--
-- These tables are written only by the serverless receiver using the SERVICE
-- ROLE key (which bypasses RLS), and are never exposed to the browser directly,
-- so Row Level Security policies are not required here. Leave RLS enabled
-- (Supabase default) with no policies: anon/auth keys get no access, the service
-- role still does.
--
-- Supabase Realtime: agents subscribe to the commands table via WebSocket so
-- commands arrive instantly instead of being polled. Enable it with:
--   ALTER PUBLICATION supabase_realtime ADD TABLE commands;
-- (included at the bottom of this file)

create table if not exists events (
  uuid        text primary key,              -- device-generated; upsert by this = idempotent
  device_id   text,
  type        text,
  captured_at timestamptz,
  payload     jsonb,
  received_at timestamptz not null default now()
);
create index if not exists idx_events_received  on events (received_at desc);
create index if not exists idx_events_type      on events (type);
create index if not exists idx_events_device    on events (device_id);
create index if not exists idx_events_asset     on events ((payload->>'assetUuid'));

create table if not exists assets (
  uuid         text primary key,
  device_id    text,
  kind         text,
  sha256       text,
  bytes        integer,
  storage_path text,                         -- path inside the 'screenshots' bucket
  received_at  timestamptz not null default now()
);

-- One row per machine reporting into this system. Upserted on every ingest from
-- the deviceId/deviceLabel the agent sends, so several machines share one system.
create table if not exists devices (
  device_id  text primary key,
  label      text,
  platform   text,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);

create table if not exists commands (
  id         bigint generated always as identity primary key,
  device_id  text,
  type       text,
  payload    jsonb,                            -- e.g. { uuid } for delete-asset
  status     text not null default 'pending',
  created_at timestamptz not null default now(),
  acked_at   timestamptz
);
-- Existing deployments predate the payload column.
alter table commands add column if not exists payload jsonb;
create index if not exists idx_commands_pending on commands (status, device_id);

-- Aggregates the dashboard reads (keeps handler code simple).
create or replace view event_type_counts as
  select type, count(*)::int as n from events group by type order by n desc;

create or replace view device_summary as
  select device_id, count(*)::int as n, max(received_at) as last
  from events group by device_id;

create or replace view asset_summary as
  select count(*)::int as n, coalesce(sum(bytes), 0)::bigint as bytes from assets;

-- Machines with their activity rollup, for the dashboard's Machines view.
create or replace view device_list as
  select d.device_id, d.label, d.platform, d.first_seen, d.last_seen,
         coalesce(e.n, 0)::int as events, e.last_event
  from devices d
  left join (
    select device_id, count(*)::int as n, max(received_at) as last_event
    from events group by device_id
  ) e on e.device_id = d.device_id
  order by d.last_seen desc nulls last;

-- Dynamic server config: values here override process.env at runtime.
-- SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must always stay in env (bootstrap).
create table if not exists app_config (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

-- -------------------------------------------------------------------------
-- Supabase Realtime: agents hold an open WebSocket to Supabase and receive
-- commands instantly when a row is inserted (instead of polling every 2s).
-- The publishable (anon) key is safe to put in the agent config — it only
-- allows the agent to subscribe to its own device_id rows.
-- -------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'commands'
  ) then
    alter publication supabase_realtime add table commands;
  end if;
end $$;
