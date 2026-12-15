-- Security harden migration for existing Wahrly Supabase projects.
-- Run in SQL editor after deploy.

-- Allow Calendar provider value the server actually writes
alter table public.email_connections drop constraint if exists email_connections_provider_check;
alter table public.email_connections
  add constraint email_connections_provider_check
  check (provider in ('google', 'gmail'));

alter table public.email_connections
  alter column provider set default 'google';

-- Stop exposing OAuth tokens to the anon/authenticated clients
drop policy if exists "Users can read own email connection meta" on public.email_connections;

create or replace view public.email_connections_meta
with (security_invoker = true)
as
select
  user_id,
  provider,
  email,
  expiry_date,
  updated_at
from public.email_connections;

grant select on public.email_connections_meta to authenticated;

create table if not exists public.pro_entitlements (
  user_id uuid primary key references public.users (id) on delete cascade,
  product_id text not null,
  active boolean not null default false,
  source text not null default 'store',
  transaction_id text,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.pro_entitlements enable row level security;

drop policy if exists "Users read own pro entitlement" on public.pro_entitlements;
create policy "Users read own pro entitlement"
  on public.pro_entitlements for select
  using (auth.uid() = user_id);

create table if not exists public.api_usage_daily (
  user_id uuid not null references public.users (id) on delete cascade,
  day date not null,
  chat_count int not null default 0,
  voice_count int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

alter table public.api_usage_daily enable row level security;

create table if not exists public.user_space (
  user_id uuid primary key references public.users (id) on delete cascade,
  bills jsonb not null default '[]'::jsonb,
  shopping jsonb not null default '[]'::jsonb,
  investments jsonb not null default '[]'::jsonb,
  body_entries jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_space enable row level security;

drop policy if exists "Users manage own space" on public.user_space;
create policy "Users manage own space"
  on public.user_space for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Normalize any legacy gmail rows that are actually Calendar grants
update public.email_connections set provider = 'google' where provider = 'gmail';
