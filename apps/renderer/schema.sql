-- Personal studio: server-only durable cloud jobs. No client policies/grants.
create table if not exists public.lyric_video_exports (
  id uuid primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  state text not null check (state in ('uploading','submitting','submission_unknown','queued','running','cancelling','complete','failed','cancelled')),
  snapshot jsonb not null,
  nonce uuid not null,
  slug text not null unique,
  version integer,
  session_id bigint,
  cancel_requested boolean not null default false,
  progress jsonb not null default '{}'::jsonb,
  report jsonb,
  error text
);
create unique index if not exists lyric_video_exports_one_active
  on public.lyric_video_exports ((true))
  where state in ('uploading','submitting','submission_unknown','queued','running','cancelling');
alter table public.lyric_video_exports enable row level security;
revoke all on public.lyric_video_exports from public, anon, authenticated;
grant select, insert, update, delete on public.lyric_video_exports to service_role;
comment on table public.lyric_video_exports is 'Private personal lyric studio export queue; accessed only by authenticated server routes.';
select relname, relrowsecurity from pg_class
where oid='public.lyric_video_exports'::regclass;
