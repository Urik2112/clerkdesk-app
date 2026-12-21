-- 0005: чат поддержки внутри Mini App, админ-центр (пользователи, поддержка, рассылка, журнал), фото профиля Telegram.
-- Накатывается после 0002–0004. Идемпотентна. Свои функции выдаёт роли clerkdesk_api сама (повторный запуск 0004 не нужен).
-- Кто админ, решает Edge Function по серверной настройке ADMIN_TELEGRAM_IDS; SQL-функции получают уже проверенный admin id.
begin;

alter table app.users add column if not exists photo_url text;

create table if not exists app.support_threads (
  user_telegram_id bigint primary key references app.users(telegram_id) on delete cascade,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  last_preview text not null default '',
  unread_admin integer not null default 0,
  unread_user integer not null default 0
);
create index if not exists support_threads_last_idx on app.support_threads (last_message_at desc);

create table if not exists app.support_messages (
  id bigserial primary key,
  user_telegram_id bigint not null references app.support_threads(user_telegram_id) on delete cascade,
  sender_telegram_id bigint not null,
  from_admin boolean not null,
  body text not null check (char_length(body) between 1 and 2000),
  client_key text check (client_key is null or char_length(client_key) between 8 and 80),
  created_at timestamptz not null default now()
);
create index if not exists support_messages_thread_idx on app.support_messages (user_telegram_id, id);
create unique index if not exists support_messages_key_uq on app.support_messages (user_telegram_id, sender_telegram_id, client_key) where client_key is not null;

create table if not exists app.admin_audit (
  id bigserial primary key,
  admin_telegram_id bigint not null,
  action text not null check (char_length(action) between 1 and 64),
  target_telegram_id bigint,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_created_idx on app.admin_audit (id desc);

create table if not exists app.broadcasts (
  id bigserial primary key,
  admin_telegram_id bigint not null,
  body text not null check (char_length(body) between 1 and 1000),
  status text not null default 'sending' check (status in ('sending', 'done')),
  total integer not null check (total >= 0),
  sent integer not null default 0,
  failed integer not null default 0,
  cursor_telegram_id bigint not null default 0,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

alter table app.support_threads enable row level security;
alter table app.support_messages enable row level security;
alter table app.admin_audit enable row level security;
alter table app.broadcasts enable row level security;
revoke all on app.support_threads, app.support_messages, app.admin_audit, app.broadcasts from public, anon, authenticated, clerkdesk_api;
revoke all on sequence app.support_messages_id_seq, app.admin_audit_id_seq, app.broadcasts_id_seq from public, anon, authenticated, clerkdesk_api;
grant select, insert, update, delete on app.support_threads, app.support_messages, app.admin_audit, app.broadcasts to service_role;
grant usage on sequence app.support_messages_id_seq, app.admin_audit_id_seq, app.broadcasts_id_seq to service_role;

-- ---------- пользователь: добавлено фото профиля Telegram ----------
-- Keep the five-argument overload for existing Edge Function during rolling deployment.
create or replace function app.login_user(p_id bigint, p_first text, p_last text, p_username text, p_lang text, p_photo text) returns boolean
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare b boolean; ph text;
begin
  if p_id is null or p_id <= 0 then raise exception 'bad_args' using errcode = 'CD422'; end if;
  -- принимаем только адрес аватарки Telegram (формат t.me/i/userpic/...), иначе NULL
  ph := case when p_photo ~ '^https://t\.me/i/userpic/[0-9]{2,4}/[A-Za-z0-9_-]{1,128}\.(jpg|jpeg|png|svg)$' then p_photo else null end;
  insert into app.users as u (telegram_id, first_name, last_name, username, language_code, photo_url, last_seen_at)
  values (p_id, coalesce(nullif(btrim(p_first), ''), 'User'), nullif(btrim(p_last), ''),
          nullif(btrim(p_username), ''), nullif(btrim(p_lang), ''), ph, now())
  on conflict (telegram_id) do update set
    first_name = excluded.first_name, last_name = excluded.last_name, username = excluded.username,
    language_code = excluded.language_code, photo_url = excluded.photo_url, last_seen_at = now();
  insert into app.user_preferences (owner_telegram_id, theme) values (p_id, 'dark') on conflict do nothing;
  select blocked into b from app.users where telegram_id = p_id;
  return b;
end $$;

create or replace function app.get_state(p_owner bigint) returns jsonb
language sql stable set search_path = pg_catalog, app, pg_temp as $$
  select jsonb_build_object(
    'user', (select jsonb_build_object('telegramId', u.telegram_id, 'firstName', u.first_name,
                'lastName', u.last_name, 'username', u.username, 'languageCode', u.language_code, 'photoUrl', u.photo_url)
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
             jsonb_build_object('status', 'unconfirmed')),
    'supportUnread', coalesce((select t.unread_user from app.support_threads t where t.user_telegram_id = p_owner), 0));
$$;

-- ---------- поддержка ----------
-- Отправка сообщения в ветку пользователя p_user. Пользователь пишет в свою ветку (p_sender = p_user);
-- админ отвечает в ветку p_user (p_sender = id админа, p_from_admin = true). Повтор с тем же ключом не создаёт дубль.
create or replace function app.support_send(p_user bigint, p_sender bigint, p_from_admin boolean, p_body text, p_key text)
returns table (o_id bigint, o_notify boolean, o_duplicate boolean)
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare b text := btrim(p_body); t app.support_threads; mid bigint; notify boolean;
begin
  if b is null or char_length(b) not between 1 and 2000 or regexp_replace(b, E'[\\n\\r\\t]', '', 'g') ~ '[[:cntrl:]]' then
    raise exception 'invalid_message' using errcode = 'CD422';
  end if;
  if p_key is null or char_length(p_key) not between 8 and 80 then
    raise exception 'invalid_idempotency_key' using errcode = 'CD422';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cd:sup:' || p_user::text, 0));
  if not exists (select 1 from app.users where telegram_id = p_user) then
    raise exception 'not_found' using errcode = 'CD404';
  end if;
  if not p_from_admin and exists (select 1 from app.users where telegram_id = p_user and blocked) then
    raise exception 'forbidden' using errcode = 'CD403';
  end if;
  select m.id into mid from app.support_messages m
   where m.user_telegram_id = p_user and m.sender_telegram_id = p_sender and m.client_key = p_key;
  if found then return query select mid, false, true; return; end if;
  insert into app.support_threads (user_telegram_id) values (p_user) on conflict do nothing;
  select * into t from app.support_threads where user_telegram_id = p_user;
  insert into app.support_messages (user_telegram_id, sender_telegram_id, from_admin, body, client_key)
  values (p_user, p_sender, p_from_admin, b, p_key) returning id into mid;
  if p_from_admin then
    notify := t.unread_user = 0;
    update app.support_threads set last_message_at = now(), last_preview = left(b, 120), unread_user = unread_user + 1, unread_admin = 0
     where user_telegram_id = p_user;
  else
    notify := t.unread_admin = 0;
    update app.support_threads set last_message_at = now(), last_preview = left(b, 120), unread_admin = unread_admin + 1
     where user_telegram_id = p_user;
  end if;
  return query select mid, notify, false;
end $$;

-- Сообщения ветки (последние 100 или новее p_after). Просмотр помечает ветку прочитанной для просматривающей стороны.
create or replace function app.support_messages_get(p_user bigint, p_after bigint, p_as_admin boolean) returns jsonb
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare r jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'fromAdmin', x.from_admin, 'body', x.body, 'createdAt', x.created_at) order by x.id), '[]'::jsonb)
    into r from (select m.* from app.support_messages m where m.user_telegram_id = p_user and m.id > coalesce(p_after, 0)
                 order by m.id desc limit 100) x;
  if p_as_admin then
    update app.support_threads set unread_admin = 0 where user_telegram_id = p_user and unread_admin <> 0;
  else
    update app.support_threads set unread_user = 0 where user_telegram_id = p_user and unread_user <> 0;
  end if;
  return r;
end $$;

-- ---------- админ-центр ----------
create or replace function app.admin_audit_add(p_admin bigint, p_action text, p_target bigint, p_details jsonb) returns void
language sql set search_path = pg_catalog, app, pg_temp as $$
  insert into app.admin_audit (admin_telegram_id, action, target_telegram_id, details)
  values (p_admin, left(p_action, 64), p_target, coalesce(p_details, '{}'::jsonb));
$$;

create or replace function app.admin_audit_list(p_limit integer, p_before bigint) returns jsonb
language sql stable set search_path = pg_catalog, app, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'adminId', a.admin_telegram_id, 'action', a.action,
           'targetId', a.target_telegram_id, 'details', a.details, 'createdAt', a.created_at) order by a.id desc), '[]'::jsonb)
  from (select * from app.admin_audit where p_before is null or id < p_before order by id desc limit least(greatest(p_limit, 1), 100)) a;
$$;

create or replace function app.admin_overview() returns jsonb
language sql stable set search_path = pg_catalog, app, pg_temp as $$
  select jsonb_build_object(
    'users', (select count(*) from app.users),
    'blockedUsers', (select count(*) from app.users where blocked),
    'newUsers7d', (select count(*) from app.users where created_at > now() - interval '7 days'),
    'workspaces', (select count(*) from app.workspaces),
    'businessConnected', (select count(*) from app.business_connections where enabled),
    'businessDisconnected', (select count(*) from app.business_connections where not enabled),
    'supportUnreadThreads', (select count(*) from app.support_threads where unread_admin > 0));
$$;

create or replace function app.admin_users(p_q text, p_after bigint, p_limit integer) returns jsonb
language plpgsql stable set search_path = pg_catalog, app, pg_temp as $$
declare q text := lower(left(regexp_replace(btrim(coalesce(p_q, '')), '^@', ''), 64)); lim integer := least(greatest(p_limit, 1), 50); r jsonb; n integer;
begin
  with page as (
    select u.* from app.users u
    where u.telegram_id > coalesce(p_after, 0)
      and (q = '' or u.telegram_id::text = q
           or position(q in lower(coalesce(u.username, ''))) > 0
           or position(q in lower(u.first_name || ' ' || coalesce(u.last_name, ''))) > 0)
    order by u.telegram_id limit lim + 1)
  select count(*), coalesce(jsonb_agg(jsonb_build_object(
      'telegramId', p.telegram_id, 'firstName', p.first_name, 'lastName', p.last_name, 'username', p.username,
      'photoUrl', p.photo_url, 'blocked', p.blocked, 'createdAt', p.created_at, 'lastSeenAt', p.last_seen_at,
      'workspaces', (select count(*) from app.workspaces w where w.owner_telegram_id = p.telegram_id),
      'business', coalesce((select case when b.enabled then 'connected' else 'disconnected' end
                              from app.business_connections b where b.owner_telegram_id = p.telegram_id), 'unconfirmed')
    ) order by p.telegram_id) filter (where p.telegram_id in (select telegram_id from page order by telegram_id limit lim)), '[]'::jsonb)
    into n, r from page p;
  return jsonb_build_object('items', r, 'hasMore', n > lim);
end $$;

create or replace function app.admin_set_blocked(p_admin bigint, p_target bigint, p_blocked boolean) returns boolean
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
begin
  if p_admin = p_target then raise exception 'forbidden' using errcode = 'CD403'; end if;
  if not app.set_user_blocked(p_target, p_blocked) then raise exception 'not_found' using errcode = 'CD404'; end if;
  perform app.admin_audit_add(p_admin, case when p_blocked then 'user_block' else 'user_unblock' end, p_target, '{}'::jsonb);
  return true;
end $$;

create or replace function app.admin_threads(p_limit integer) returns jsonb
language sql stable set search_path = pg_catalog, app, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('userId', u.telegram_id, 'firstName', u.first_name, 'lastName', u.last_name,
           'username', u.username, 'photoUrl', u.photo_url, 'blocked', u.blocked, 'lastPreview', t.last_preview,
           'lastMessageAt', t.last_message_at, 'unread', t.unread_admin) order by t.last_message_at desc), '[]'::jsonb)
  from (select * from app.support_threads order by last_message_at desc limit least(greatest(p_limit, 1), 100)) t
  join app.users u on u.telegram_id = t.user_telegram_id;
$$;

-- ---------- рассылка ----------
create or replace function app.broadcast_create(p_admin bigint, p_body text) returns table (o_id bigint, o_total integer)
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare b text := btrim(p_body); n integer; i bigint;
begin
  if b is null or char_length(b) not between 1 and 1000 or regexp_replace(b, E'[\\n\\r\\t]', '', 'g') ~ '[[:cntrl:]]' then
    raise exception 'invalid_message' using errcode = 'CD422';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cd:broadcast', 0));
  if exists (select 1 from app.broadcasts where status = 'sending' and created_at > now() - interval '6 hours') then
    raise exception 'broadcast_in_progress' using errcode = 'CD409';
  end if;
  select count(*) into n from app.users where not blocked;
  if n = 0 then raise exception 'no_recipients' using errcode = 'CD422'; end if;
  insert into app.broadcasts (admin_telegram_id, body, total) values (p_admin, b, n) returning id into i;
  perform app.admin_audit_add(p_admin, 'broadcast_create', null, jsonb_build_object('broadcastId', i, 'total', n));
  return query select i, n;
end $$;

-- Выдаёт следующих получателей и сразу сдвигает курсор (доставка «не более одного раза»: при сбое между выдачей и отправкой пакет не повторяется).
create or replace function app.broadcast_take_batch(p_id bigint, p_limit integer) returns jsonb
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare b app.broadcasts; ids bigint[];
begin
  select * into b from app.broadcasts where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'CD404'; end if;
  if b.status <> 'sending' then
    return jsonb_build_object('ids', '[]'::jsonb, 'body', b.body, 'status', b.status);
  end if;
  select coalesce(array_agg(x.telegram_id order by x.telegram_id), '{}') into ids from (
    select telegram_id from app.users where telegram_id > b.cursor_telegram_id and not blocked
    order by telegram_id limit least(greatest(p_limit, 1), 30)) x;
  if cardinality(ids) = 0 then
    update app.broadcasts set status = 'done', finished_at = now() where id = p_id;
    perform app.admin_audit_add(b.admin_telegram_id, 'broadcast_done', null,
      jsonb_build_object('broadcastId', p_id, 'sent', b.sent, 'failed', b.failed));
    return jsonb_build_object('ids', '[]'::jsonb, 'body', b.body, 'status', 'done');
  end if;
  update app.broadcasts set cursor_telegram_id = ids[cardinality(ids)] where id = p_id;
  return jsonb_build_object('ids', to_jsonb(ids), 'body', b.body, 'status', 'sending');
end $$;

create or replace function app.broadcast_record(p_id bigint, p_sent integer, p_failed integer) returns jsonb
language plpgsql set search_path = pg_catalog, app, pg_temp as $$
declare b app.broadcasts;
begin
  update app.broadcasts set sent = sent + greatest(p_sent, 0), failed = failed + greatest(p_failed, 0)
   where id = p_id returning * into b;
  if not found then raise exception 'not_found' using errcode = 'CD404'; end if;
  return jsonb_build_object('id', b.id, 'total', b.total, 'sent', b.sent, 'failed', b.failed, 'status', b.status);
end $$;

create or replace function app.broadcast_list(p_limit integer) returns jsonb
language sql stable set search_path = pg_catalog, app, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'adminId', b.admin_telegram_id, 'body', b.body, 'status', b.status,
           'total', b.total, 'sent', b.sent, 'failed', b.failed, 'createdAt', b.created_at) order by b.id desc), '[]'::jsonb)
  from (select * from app.broadcasts order by id desc limit least(greatest(p_limit, 1), 50)) b;
$$;

-- Доступы функций этой миграции.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname as name from pg_proc p where p.pronamespace = 'app'::regnamespace
           and p.proname in ('login_user', 'get_state', 'support_send', 'support_messages_get', 'admin_audit_add', 'admin_audit_list',
                             'admin_overview', 'admin_users', 'admin_set_blocked', 'admin_threads', 'broadcast_create',
                             'broadcast_take_batch', 'broadcast_record', 'broadcast_list') loop
    execute format('alter function %s security definer', f.sig);
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role, clerkdesk_api', f.sig);
  end loop;
end $$;

insert into app.schema_migrations (version) values ('0005_support_admin') on conflict do nothing;
commit;
