-- 0003: (а) одноразовая выдача сессии по initData с восстановлением, привязанным к секрету клиента;
--       (б) порядок Business-событий по времени наблюдения ботом (observed_ms), а не по update_id.
-- Почему не update_id: по документации Bot API, если обновлений не было неделю, следующий update_id выбирается
-- случайно, то есть не обязан расти. Идемпотентна. Накатывается после 0002.
begin;

alter table app.auth_uses add column if not exists secret_hash text;
alter table app.auth_uses add column if not exists session_jti uuid;
alter table app.business_connections add column if not exists last_observed_ms bigint;


-- 'new' — первая выдача; 'reissue' — повтор с тем же секретом клиента (потерян ответ/перезагрузка страницы);
-- 'rejected' — другой/отсутствующий секрет или исчерпан лимит повторов. Сам initData без секрета сессию не выдаёт.
create or replace function app.claim_login(p_digest text, p_secret_hash text, p_expires timestamptz, p_max_reissue integer)
returns text language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare r app.auth_uses;
begin
  if p_digest is null or p_secret_hash is null or p_digest !~ '^[0-9a-f]{64}$' or p_secret_hash !~ '^[0-9a-f]{64}$'
     or p_max_reissue < 0 then
    raise exception 'bad_args' using errcode = 'CD422';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cd:login:' || p_digest, 0));
  select * into r from app.auth_uses where digest = p_digest;
  if not found then
    insert into app.auth_uses (digest, uses, expires_at, secret_hash) values (p_digest, 1, p_expires, p_secret_hash);
    return 'new';
  end if;
  if r.secret_hash is distinct from p_secret_hash or r.uses >= 1 + p_max_reissue then return 'rejected'; end if;
  update app.auth_uses set uses = uses + 1 where digest = p_digest;
  return 'reissue';
end $$;

-- Создаёт сессию и отзывает предыдущую сессию, выданную по тому же initData.
create or replace function app.create_login_session(p_owner bigint, p_ttl_seconds integer, p_digest text)
returns table (o_jti uuid, o_expires timestamptz)
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare s record; prev uuid;
begin
  select session_jti into prev from app.auth_uses where digest = p_digest for update;
  if not found then
    raise exception 'forbidden' using errcode = 'CD403';
  end if;
  select * into s from app.create_session(p_owner, p_ttl_seconds);
  if prev is not null then
    update app.sessions set revoked_at = now() where jti = prev and owner_telegram_id = p_owner and revoked_at is null;
  end if;
  update app.auth_uses set session_jti = s.o_jti where digest = p_digest;
  return query select s.o_jti, s.o_expires;
end $$;

-- Порядок: более позднее наблюдение (observed_ms, время бота) побеждает; равное применяется; более раннее — stale.
-- Результат: applied | duplicate | stale | conflict.
create or replace function app.apply_business_event(
  p_event_id text, p_observed_ms bigint, p_conn_id text, p_user_id bigint, p_first text, p_last text,
  p_username text, p_chat_id bigint, p_date bigint, p_enabled boolean, p_rights jsonb) returns text
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare cur app.business_connections; ins integer; now_ms bigint; obs bigint;
begin
  if p_user_id is null or p_user_id <= 0 or p_observed_ms is null
     or p_observed_ms < 1000000000000 or p_observed_ms > 4102444800000
     or p_conn_id is null or char_length(btrim(p_conn_id)) not between 1 and 200
     or p_enabled is null or p_rights is null or jsonb_typeof(p_rights) <> 'object'
     or p_date is null or p_date <= 0 or p_date > 4102444800 then
    raise exception 'bad_args' using errcode = 'CD422';
  end if;
  now_ms := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  obs := least(p_observed_ms, now_ms);  -- часы бота «в будущем» не должны навсегда блокировать свежие события
  perform pg_advisory_xact_lock(hashtextextended('cd:biz:' || p_user_id::text, 0));
  insert into app.business_events (event_id) values (p_event_id) on conflict do nothing;
  get diagnostics ins = row_count;
  if ins = 0 then return 'duplicate'; end if;
  if exists (select 1 from app.business_connections
              where telegram_connection_id = p_conn_id and owner_telegram_id <> p_user_id) then
    return 'conflict';
  end if;
  insert into app.users (telegram_id, first_name, last_name, username)
  values (p_user_id, coalesce(nullif(btrim(p_first), ''), 'User'), nullif(btrim(p_last), ''), nullif(btrim(p_username), ''))
  on conflict (telegram_id) do nothing;
  insert into app.user_preferences (owner_telegram_id, theme) values (p_user_id, 'dark') on conflict do nothing;
  select * into cur from app.business_connections where owner_telegram_id = p_user_id;
  if found then
    if cur.enabled and cur.telegram_connection_id <> p_conn_id and not p_enabled then
      return 'stale';
    end if;
    if cur.last_observed_ms is not null and cur.last_observed_ms > obs then return 'stale'; end if;
  end if;
  insert into app.business_connections as b
    (owner_telegram_id, telegram_connection_id, user_chat_id, enabled, rights, telegram_date, confirmed_at, updated_at, last_observed_ms)
  values (p_user_id, p_conn_id, p_chat_id, p_enabled, p_rights, to_timestamp(p_date), now(), now(), obs)
  on conflict (owner_telegram_id) do update set
    telegram_connection_id = excluded.telegram_connection_id, user_chat_id = excluded.user_chat_id,
    enabled = excluded.enabled, rights = excluded.rights, telegram_date = excluded.telegram_date,
    confirmed_at = now(), updated_at = now(), last_observed_ms = excluded.last_observed_ms;
  return 'applied';
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'app'::regnamespace loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

insert into app.schema_migrations (version) values ('0003_login_binding_event_order') on conflict do nothing;
commit;
