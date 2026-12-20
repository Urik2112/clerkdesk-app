-- ТОЛЬКО ДЛЯ ТЕСТОВОЙ БАЗЫ. Реконструкция уже применённой 0001_foundation по описанию из ТЗ.
-- Реальный файл 0001 у меня не было возможности сверить: перед применением 0002 выполните supabase/preflight/check_0001.sql.
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create extension if not exists pgcrypto;
create schema if not exists app;

create table app.users (
  telegram_id bigint primary key check (telegram_id > 0),
  first_name text not null,
  last_name text, username text, language_code text,
  blocked boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create table app.workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_telegram_id bigint not null references app.users(telegram_id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  avatar_url text,
  automations_paused boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_telegram_id, id)
);
create index workspaces_owner_created_idx on app.workspaces (owner_telegram_id, created_at);
create table app.user_preferences (
  owner_telegram_id bigint primary key references app.users(telegram_id) on delete cascade,
  active_workspace_id uuid,
  interface_style text check (interface_style in ('glass','dashboard')),
  theme text not null default 'dark' check (theme in ('dark','light')),
  updated_at timestamptz not null default now(),
  foreign key (owner_telegram_id, active_workspace_id)
    references app.workspaces (owner_telegram_id, id) on delete set null (active_workspace_id)
);
create table app.business_connections (
  owner_telegram_id bigint primary key references app.users(telegram_id) on delete cascade,
  telegram_connection_id text not null unique check (char_length(btrim(telegram_connection_id)) > 0),
  user_chat_id bigint,
  enabled boolean not null default false,
  rights jsonb not null default '{}'::jsonb check (jsonb_typeof(rights) = 'object'),
  telegram_date timestamptz,
  confirmed_at timestamptz,
  updated_at timestamptz not null default now()
);
create table app.schema_migrations (version text primary key, applied_at timestamptz not null default now());
insert into app.schema_migrations(version) values ('0001_foundation');

alter table app.users enable row level security;
alter table app.workspaces enable row level security;
alter table app.user_preferences enable row level security;
alter table app.business_connections enable row level security;
alter table app.schema_migrations enable row level security;
revoke all on schema app from public, anon, authenticated;
revoke all on all tables in schema app from public, anon, authenticated;
grant usage on schema app to service_role;
grant select, insert, update, delete on app.users, app.workspaces, app.user_preferences, app.business_connections to service_role;
