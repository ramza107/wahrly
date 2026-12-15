-- Wahrly Supabase schema + Row Level Security
-- Run this in the Supabase SQL editor (full apply on new projects).
-- Existing projects: also run migrations/20261215_security.sql

create extension if not exists "pgcrypto";

create table if not exists public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text,
  created_at timestamptz not null default now()
);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  title text not null,
  description text,
  date date,
  time text,
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  completed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  task_id uuid references public.tasks (id) on delete set null,
  title text not null,
  scheduled_for timestamptz not null,
  completed boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists tasks_user_date_idx on public.tasks (user_id, date);
create index if not exists reminders_user_scheduled_idx on public.reminders (user_id, scheduled_for);

alter table public.users enable row level security;
alter table public.tasks enable row level security;
alter table public.reminders enable row level security;

drop policy if exists "Users can read own profile" on public.users;
create policy "Users can read own profile"
  on public.users for select
  using (auth.uid() = id);

drop policy if exists "Users can update own profile" on public.users;
create policy "Users can update own profile"
  on public.users for update
  using (auth.uid() = id);

drop policy if exists "Users can insert own profile" on public.users;
create policy "Users can insert own profile"
  on public.users for insert
  with check (auth.uid() = id);

drop policy if exists "Users manage own tasks" on public.tasks;
create policy "Users manage own tasks"
  on public.tasks for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage own reminders" on public.reminders;
create policy "Users manage own reminders"
  on public.reminders for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.users (id, email, name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', null))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists tasks_set_updated_at on public.tasks;
create trigger tasks_set_updated_at
  before update on public.tasks
  for each row execute procedure public.set_updated_at();

-- Google Calendar OAuth tokens (server writes via service role only)
create table if not exists public.email_connections (
  user_id uuid primary key references public.users (id) on delete cascade,
  provider text not null default 'google' check (provider in ('google', 'gmail')),
  email text not null,
  access_token text not null,
  refresh_token text not null,
  expiry_date bigint,
  updated_at timestamptz not null default now()
);

alter table public.email_connections enable row level security;

-- Clients must NOT read raw tokens. Drop any broad select policy.
drop policy if exists "Users can read own email connection meta" on public.email_connections;
drop policy if exists "Users can delete own email connection" on public.email_connections;

-- Meta view without secrets (for optional client status UI)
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

drop policy if exists "Users can delete own email connection" on public.email_connections;
create policy "Users can delete own email connection"
  on public.email_connections for delete
  using (auth.uid() = user_id);

-- Expo push tokens
create table if not exists public.push_tokens (
  user_id uuid primary key references public.users (id) on delete cascade,
  token text not null,
  updated_at timestamptz not null default now()
);

alter table public.push_tokens enable row level security;

-- Server-side Pro entitlement (never trust client is_pro)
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

-- Durable AI usage counters (service role writes)
create table if not exists public.api_usage_daily (
  user_id uuid not null references public.users (id) on delete cascade,
  day date not null,
  chat_count int not null default 0,
  voice_count int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

alter table public.api_usage_daily enable row level security;

-- Pro spaces cloud backup (bills / shopping / invest / body)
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
