-- 0002_stage1_api: серверные таблицы и функции этапа 1 поверх 0001_foundation (схема app).
-- Не пересоздаёт и не меняет таблицы 0001.
-- Идемпотентна: повторный запуск безопасен. Все объекты закрыты от anon/authenticated.
-- ВАЖНО: функции не проверяют «кто вызывает» — их вызывает только Edge Function, которая сама
-- проверяет сессию и передаёт owner из подписанного токена. Браузеру доступ к схеме app закрыт.
begin;

-- Серверные сессии: JWT проверяется подписью, а отзыв/блокировка/срок — по этой таблице.
create table if not exists app.sessions (
  jti uuid primary key default gen_random_uuid(),
  owner_telegram_id bigint not null references app.users(telegram_id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists sessions_owner_idx on app.sessions (owner_telegram_id, created_at desc);
create index if not exists sessions_expires_idx on app.sessions (expires_at);

-- Учёт использований initData (хранится только SHA-256 от hash, не сам initData).
create table if not exists app.auth_uses (
  digest text primary key check (char_length(digest) = 64),
  uses integer not null default 1,
  expires_at timestamptz not null
);
create index if not exists auth_uses_expires_idx on app.auth_uses (expires_at);

-- Лимиты частоты, общие для всех экземпляров Edge Functions.
create table if not exists app.rate_limits (
  key text not null check (char_length(key) between 1 and 200),
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);
create index if not exists rate_limits_window_idx on app.rate_limits (window_start);

-- Защита создания от повторной отправки одного и того же запроса.
create table if not exists app.idempotency_keys (
  owner_telegram_id bigint not null references app.users(telegram_id) on delete cascade,
  idem_key text not null check (char_length(idem_key) between 8 and 80),
  workspace_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (owner_telegram_id, idem_key)
);

-- Дедупликация событий от бота (функция приёма — в 0003).
create table if not exists app.business_events (
  event_id text primary key check (char_length(event_id) between 1 and 200),
  received_at timestamptz not null default now()
);

alter table app.sessions enable row level security;
alter table app.auth_uses enable row level security;
alter table app.rate_limits enable row level security;
alter table app.idempotency_keys enable row level security;
alter table app.business_events enable row level security;

revoke all on app.sessions, app.auth_uses, app.rate_limits, app.idempotency_keys, app.business_events
  from public, anon, authenticated;
grant usage on schema app to service_role;
grant select, insert, update, delete on
  app.sessions, app.auth_uses, app.rate_limits, app.idempotency_keys, app.business_events to service_role;

-- ---------- обслуживание ----------
create or replace function app.cd_cleanup() returns void
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
begin
  delete from app.sessions where expires_at < now() - interval '1 day' or revoked_at < now() - interval '1 day';
  delete from app.auth_uses where expires_at < now();
  delete from app.rate_limits where window_start < now() - interval '1 day';
  delete from app.idempotency_keys where created_at < now() - interval '1 day';
  delete from app.business_events where received_at < now() - interval '30 days';
end $$;

create or replace function app.rate_limit_hit(p_key text, p_window_seconds integer, p_max integer) returns boolean
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare ws timestamptz; c integer;
begin
  if p_key is null or p_window_seconds < 1 or p_max < 1 then
    raise exception 'bad_args' using errcode = 'CD422';
  end if;
  ws := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into app.rate_limits as r (key, window_start, hits) values (left(p_key, 200), ws, 1)
  on conflict (key, window_start) do update set hits = r.hits + 1
  returning r.hits into c;
  return c <= p_max;
end $$;

-- ---------- пользователь и сессии ----------
-- Возвращает blocked. Флаг blocked этой функцией никогда не меняется.
create or replace function app.login_user(p_id bigint, p_first text, p_last text, p_username text, p_lang text) returns boolean
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare b boolean;
begin
  if p_id is null or p_id <= 0 then raise exception 'bad_args' using errcode = 'CD422'; end if;
  insert into app.users as u (telegram_id, first_name, last_name, username, language_code, last_seen_at)
  values (p_id, coalesce(nullif(btrim(p_first), ''), 'User'), nullif(btrim(p_last), ''),
          nullif(btrim(p_username), ''), nullif(btrim(p_lang), ''), now())
  on conflict (telegram_id) do update set
    first_name = excluded.first_name, last_name = excluded.last_name, username = excluded.username,
    language_code = excluded.language_code, last_seen_at = now();
  insert into app.user_preferences (owner_telegram_id, theme) values (p_id, 'dark') on conflict do nothing;
  select blocked into b from app.users where telegram_id = p_id;
  return b;
end $$;

create or replace function app.create_session(p_owner bigint, p_ttl_seconds integer)
returns table (o_jti uuid, o_expires timestamptz)
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare j uuid; e timestamptz;
begin
  if p_ttl_seconds < 60 or p_ttl_seconds > 86400 then raise exception 'bad_args' using errcode = 'CD422'; end if;
  if exists (select 1 from app.users where telegram_id = p_owner and blocked) then
    raise exception 'blocked' using errcode = 'CD403';
  end if;
  e := now() + make_interval(secs => p_ttl_seconds);
  insert into app.sessions (owner_telegram_id, created_at, expires_at) values (p_owner, clock_timestamp(), e) returning jti into j;
  -- не более 10 живых сессий на пользователя
  -- новая сессия никогда не удаляется; из остальных оставляем 9 самых свежих
  delete from app.sessions s where s.owner_telegram_id = p_owner and s.jti <> j and s.jti not in (
    select jti from app.sessions where owner_telegram_id = p_owner and jti <> j order by created_at desc, jti limit 9);
  return query select j, e;
end $$;

create or replace function app.session_is_valid(p_jti uuid, p_owner bigint) returns boolean
language sql stable set search_path = pg_catalog, app, pg_temp as $$
  select exists (
    select 1 from app.sessions s join app.users u on u.telegram_id = s.owner_telegram_id
    where s.jti = p_jti and s.owner_telegram_id = p_owner
      and s.revoked_at is null and s.expires_at > now() and not u.blocked);
$$;

create or replace function app.revoke_session(p_jti uuid, p_owner bigint) returns void
language sql set search_path = pg_catalog, app, pg_temp as $$
  update app.sessions set revoked_at = now() where jti = p_jti and owner_telegram_id = p_owner and revoked_at is null;
$$;

-- Серверная блокировка: ставит флаг и отзывает все сессии. Вызывается из SQL Editor (и позже из админки).
create or replace function app.set_user_blocked(p_id bigint, p_blocked boolean) returns boolean
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
begin
  update app.users set blocked = p_blocked where telegram_id = p_id;
  if not found then return false; end if;
  if p_blocked then
    update app.sessions set revoked_at = now() where owner_telegram_id = p_id and revoked_at is null;
  end if;
  return true;
end $$;

-- ---------- рабочие пространства (всё с проверкой владельца) ----------
-- Технический предел против злоупотреблений; это НЕ тарифная квота (квоты ТЗ пока не определены).
create or replace function app.create_workspace(p_owner bigint, p_name text, p_idem text) returns app.workspaces
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare n text := btrim(p_name); w app.workspaces; c integer; existing uuid;
begin
  if n is null or char_length(n) not between 1 and 60 or n ~ '[[:cntrl:]]' then
    raise exception 'invalid_name' using errcode = 'CD422';
  end if;
  if p_idem is not null and char_length(p_idem) not between 8 and 80 then
    raise exception 'invalid_idempotency_key' using errcode = 'CD422';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cd:ws:' || p_owner::text, 0));
  if not exists (select 1 from app.users where telegram_id = p_owner and not blocked) then
    raise exception 'forbidden' using errcode = 'CD403';
  end if;
  if p_idem is not null then
    select workspace_id into existing from app.idempotency_keys where owner_telegram_id = p_owner and idem_key = p_idem;
    if found then
      select * into w from app.workspaces where id = existing and owner_telegram_id = p_owner;
      if found then return w; end if;
      raise exception 'idempotency_conflict' using errcode = 'CD409';
    end if;
  end if;
  select count(*) into c from app.workspaces where owner_telegram_id = p_owner;
  if c >= 20 then raise exception 'limit_reached' using errcode = 'CD409'; end if;
  insert into app.workspaces (owner_telegram_id, name) values (p_owner, n) returning * into w;
  if p_idem is not null then
    insert into app.idempotency_keys (owner_telegram_id, idem_key, workspace_id) values (p_owner, p_idem, w.id);
  end if;
  update app.user_preferences set active_workspace_id = w.id, updated_at = now()
   where owner_telegram_id = p_owner and active_workspace_id is null;
  return w;
end $$;

create or replace function app.rename_workspace(p_owner bigint, p_id uuid, p_name text) returns app.workspaces
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare n text := btrim(p_name); w app.workspaces;
begin
  if n is null or char_length(n) not between 1 and 60 or n ~ '[[:cntrl:]]' then
    raise exception 'invalid_name' using errcode = 'CD422';
  end if;
  update app.workspaces set name = n, updated_at = now()
   where id = p_id and owner_telegram_id = p_owner returning * into w;
  if not found then raise exception 'not_found' using errcode = 'CD404'; end if;
  return w;
end $$;

create or replace function app.delete_workspace(p_owner bigint, p_id uuid) returns boolean
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('cd:ws:' || p_owner::text, 0));
  delete from app.workspaces where id = p_id and owner_telegram_id = p_owner;
  if not found then raise exception 'not_found' using errcode = 'CD404'; end if;
  return true;
end $$;

create or replace function app.select_workspace(p_owner bigint, p_id uuid) returns void
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
begin
  if not exists (select 1 from app.workspaces where id = p_id and owner_telegram_id = p_owner) then
    raise exception 'not_found' using errcode = 'CD404';
  end if;
  update app.user_preferences set active_workspace_id = p_id, updated_at = now() where owner_telegram_id = p_owner;
end $$;

create or replace function app.set_preferences(p_owner bigint, p_style text, p_theme text) returns void
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
begin
  if p_style is not null and p_style not in ('glass', 'dashboard') then raise exception 'invalid_style' using errcode = 'CD422'; end if;
  if p_theme is not null and p_theme not in ('dark', 'light') then raise exception 'invalid_theme' using errcode = 'CD422'; end if;
  update app.user_preferences
     set interface_style = coalesce(p_style, interface_style), theme = coalesce(p_theme, theme), updated_at = now()
   where owner_telegram_id = p_owner;
end $$;

create or replace function app.get_state(p_owner bigint) returns jsonb
language sql stable set search_path = pg_catalog, app, pg_temp as $$
  select jsonb_build_object(
    'user', (select jsonb_build_object('telegramId', u.telegram_id, 'firstName', u.first_name,
                'lastName', u.last_name, 'username', u.username, 'languageCode', u.language_code)
             from app.users u where u.telegram_id = p_owner),
    'preferences', (select jsonb_build_object('interfaceStyle', p.interface_style, 'theme', p.theme,
                'activeWorkspaceId', p.active_workspace_id)
             from app.user_preferences p where p.owner_telegram_id = p_owner),
    'workspaces', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name,
                'automationsPaused', w.automations_paused, 'createdAt', w.created_at) order by w.created_at, w.id)
             from app.workspaces w where w.owner_telegram_id = p_owner), '[]'::jsonb),
    'business', coalesce((select jsonb_build_object(
                'status', case when b.enabled then 'connected' else 'disconnected' end,
                'rights', b.rights, 'confirmedAt', b.confirmed_at)
             from app.business_connections b where b.owner_telegram_id = p_owner),
             jsonb_build_object('status', 'unconfirmed')));
$$;

-- Доступ к функциям только у service_role.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'app'::regnamespace loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

insert into app.schema_migrations (version) values ('0002_stage1_api') on conflict do nothing;
commit;
