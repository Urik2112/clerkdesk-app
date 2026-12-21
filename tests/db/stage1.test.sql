-- Проверки миграции и функций на тестовой базе. Любой сбой assert прерывает выполнение (ON_ERROR_STOP).
\set ON_ERROR_STOP on
begin;
do $$
declare
  a bigint := 1001; b bigint := 1002; wa app.workspaces; wb app.workspaces; wa2 app.workspaces;
  s record; ok boolean; st jsonb; r text; code text; i int; d1 text; s1 text; s2 text; j1 uuid; j2 uuid;
begin
  perform app.login_user(a, 'Alice', null, 'alice', 'ru', null);
  perform app.login_user(b, 'Bob', 'B', null, 'en', null);
  assert (select interface_style from app.user_preferences where owner_telegram_id = a) is null, 'style must be NULL before first choice';

  -- создание; первое пространство становится активным
  wa := app.create_workspace(a, '  Работа  ', 'idem-key-0001');
  assert wa.name = 'Работа', 'name trimmed';
  assert (select active_workspace_id from app.user_preferences where owner_telegram_id = a) = wa.id, 'first workspace is active';
  -- повтор того же запроса не создаёт дубль
  assert (app.create_workspace(a, 'Работа', 'idem-key-0001')).id = wa.id, 'idempotent create';
  assert (select count(*) from app.workspaces where owner_telegram_id = a) = 1, 'no duplicate';
  wb := app.create_workspace(b, 'Bobs', null);

  -- валидация имени
  foreach r in array array['', '   ', repeat('x', 61), E'bad\nname'] loop
    begin perform app.create_workspace(a, r, null); assert false, 'must reject name'; 
    exception when sqlstate 'CD422' then null; end;
  end loop;
  perform app.create_workspace(a, repeat('я', 60), null); -- ровно 60 допустимо

  -- изоляция владельцев: B не может трогать пространство A, и наоборот
  begin perform app.rename_workspace(b, wa.id, 'hacked'); assert false; exception when sqlstate 'CD404' then null; end;
  begin perform app.delete_workspace(b, wa.id); assert false; exception when sqlstate 'CD404' then null; end;
  begin perform app.select_workspace(b, wa.id); assert false; exception when sqlstate 'CD404' then null; end;
  begin perform app.select_workspace(a, wb.id); assert false; exception when sqlstate 'CD404' then null; end;
  assert (select name from app.workspaces where id = wa.id) = 'Работа', 'A data untouched';
  assert (select active_workspace_id from app.user_preferences where owner_telegram_id = b) = wb.id, 'B active untouched';
  -- состояние содержит только свои данные
  st := app.get_state(b);
  assert jsonb_array_length(st->'workspaces') = 1 and (st->'workspaces'->0->>'id')::uuid = wb.id, 'state isolation';

  -- выбор/переименование/удаление своего
  wa2 := app.create_workspace(a, 'Второе', null);
  perform app.select_workspace(a, wa2.id);
  assert (select active_workspace_id from app.user_preferences where owner_telegram_id = a) = wa2.id;
  assert (app.rename_workspace(a, wa2.id, 'Личное')).name = 'Личное';
  perform app.delete_workspace(a, wa2.id);
  assert (select active_workspace_id from app.user_preferences where owner_telegram_id = a) is null, 'active nulled on delete';
  begin perform app.delete_workspace(a, wa2.id); assert false; exception when sqlstate 'CD404' then null; end;
  -- повтор ключа после удаления не воскрешает пространство
  perform app.create_workspace(a, 'Tmp', 'idem-key-0002');
  perform app.delete_workspace(a, (select id from app.workspaces where owner_telegram_id = a and name = 'Tmp'));
  begin perform app.create_workspace(a, 'Tmp', 'idem-key-0002'); assert false; exception when sqlstate 'CD409' then null; end;

  -- технический предел
  delete from app.workspaces where owner_telegram_id = b;
  for i in 1..20 loop perform app.create_workspace(b, 'w' || i, null); end loop;
  begin perform app.create_workspace(b, 'w21', null); assert false; exception when sqlstate 'CD409' then null; end;

  -- настройки
  perform app.set_preferences(a, 'dashboard', 'light');
  assert (select interface_style || theme from app.user_preferences where owner_telegram_id = a) = 'dashboardlight';
  begin perform app.set_preferences(a, 'neon', null); assert false; exception when sqlstate 'CD422' then null; end;
  begin perform app.set_preferences(a, null, 'blue'); assert false; exception when sqlstate 'CD422' then null; end;

  -- сессии, блокировка, срок
  select * into s from app.create_session(a, 3600);
  assert app.session_is_valid(s.o_jti, a), 'valid session';
  assert not app.session_is_valid(s.o_jti, b), 'session bound to owner';
  update app.sessions set expires_at = now() - interval '1 second' where jti = s.o_jti;
  assert not app.session_is_valid(s.o_jti, a), 'expired session';
  select * into s from app.create_session(a, 3600);
  perform app.revoke_session(s.o_jti, a);
  assert not app.session_is_valid(s.o_jti, a), 'revoked session';
  select * into s from app.create_session(a, 3600);
  assert app.set_user_blocked(a, true);
  assert not app.session_is_valid(s.o_jti, a), 'blocked user: session dead';
  begin perform app.create_session(a, 3600); assert false; exception when sqlstate 'CD403' then null; end;
  begin perform app.create_workspace(a, 'x', null); assert false; exception when sqlstate 'CD403' then null; end;
  assert app.login_user(a, 'Alice2', null, null, 'ru', null) = true, 'login keeps blocked flag';
  assert app.set_user_blocked(a, false);
  for i in 1..12 loop perform app.create_session(b, 3600); end loop;
  assert (select count(*) from app.sessions where owner_telegram_id = b) = 10, 'max 10 sessions';

  -- rate limit
  for i in 1..5 loop assert app.rate_limit_hit('t:x', 3600, 5), 'within limit'; end loop;
  assert not app.rate_limit_hit('t:x', 3600, 5), 'over limit';
  assert app.rate_limit_hit('t:y', 3600, 5), 'other key independent';

  -- одноразовая выдача сессии по initData + восстановление по секрету клиента
  d1 := repeat('a', 64); s1 := repeat('1', 64); s2 := repeat('2', 64);
  assert app.claim_login(d1, s1, now() + interval '1 hour', 2) = 'new';
  select * into s from app.create_login_session(b, 3600, d1); j1 := s.o_jti;
  assert app.session_is_valid(j1, b);
  assert app.claim_login(d1, s2, now() + interval '1 hour', 2) = 'rejected', 'other secret rejected';
  assert app.claim_login(d1, s1, now() + interval '1 hour', 2) = 'reissue', 'same secret recovers';
  select * into s from app.create_login_session(b, 3600, d1); j2 := s.o_jti;
  assert not app.session_is_valid(j1, b), 'previous session revoked on reissue';
  assert app.session_is_valid(j2, b);
  assert app.claim_login(d1, s1, now() + interval '1 hour', 2) = 'reissue';
  assert app.claim_login(d1, s1, now() + interval '1 hour', 2) = 'rejected', 'reissue cap';

  -- Business-события: порядок по observed_ms, update_id не используется
  assert app.apply_business_event('e1', 1700000001000, 'conn-A', 2001, 'Carol', null, null, 2001, 1700000000, true, '{"can_reply":true}') = 'applied';
  assert app.get_state(2001)->'business'->>'status' = 'connected';
  assert app.apply_business_event('e1', 1700000001000, 'conn-A', 2001, 'Carol', null, null, 2001, 1700000000, true, '{"can_reply":true}') = 'duplicate', 'redelivery';
  assert app.apply_business_event('e0', 1700000000500, 'conn-A', 2001, 'Carol', null, null, 2001, 1700000000, false, '{}') = 'stale', 'older observation ignored';
  assert app.get_state(2001)->'business'->>'status' = 'connected', 'stale did not change state';
  assert app.apply_business_event('e2', 1700000002000, 'conn-A', 2001, 'Carol', null, null, 2001, 1700000000, true, '{"can_reply":false}') = 'applied';
  assert (app.get_state(2001)->'business'->'rights'->>'can_reply') = 'false', 'rights updated';
  assert app.apply_business_event('e2b', 1700000002000, 'conn-A', 2001, 'Carol', null, null, 2001, 1700000000, true, '{"can_reply":true}') = 'applied', 'equal time applies';
  assert app.apply_business_event('e3', 1700000003000, 'conn-A', 2001, 'Carol', null, null, 2001, 1700000000, false, '{}') = 'applied';
  assert app.get_state(2001)->'business'->>'status' = 'disconnected', 'confirmed disconnect';
  -- повторная синхронизация обновляет уже записанный статус (свежее наблюдение)
  assert app.apply_business_event('s1', 1700000004000, 'conn-A', 2001, 'Carol', null, null, 2001, 1700000000, true, '{"can_reply":true,"can_read_messages":true}') = 'applied';
  assert app.get_state(2001)->'business'->>'status' = 'connected' and (app.get_state(2001)->'business'->'rights'->>'can_read_messages') = 'true', 'resync updates';
  -- время «из будущего» ограничивается временем сервера и не блокирует следующие события
  assert app.apply_business_event('f1', 4000000000000, 'conn-A', 2001, 'Carol', null, null, 2001, 1700000000, false, '{}') = 'applied';
  assert (select last_observed_ms from app.business_connections where owner_telegram_id = 2001) <= floor(extract(epoch from clock_timestamp()) * 1000), 'future clamped';
  assert app.get_state(a)->'business'->>'status' = 'unconfirmed', 'no row = unconfirmed';
  assert app.apply_business_event('e4', 1700000005000, 'conn-A', 2002, 'Dan', null, null, 2002, 1700000000, true, '{}') = 'conflict', 'connection id owned by another user';
  assert (select owner_telegram_id from app.business_connections where telegram_connection_id = 'conn-A') = 2001;
  begin perform app.apply_business_event('e5', 1700000006000, 'c', 2003, 'x', null, null, 1, 1700000000, true, '[]'::jsonb); assert false; exception when sqlstate 'CD422' then null; end;
  begin perform app.apply_business_event('e6', 5, 'c', 2003, 'x', null, null, 1, 1700000000, true, '{}'::jsonb); assert false; exception when sqlstate 'CD422' then null; end;
end $$;
rollback;

-- Права и RLS (вне транзакции с данными)
do $$
declare t text; r text;
begin
  for t in select relname from pg_class where relnamespace = 'app'::regnamespace and relkind = 'r' loop
    assert (select relrowsecurity from pg_class where oid = ('app.' || t)::regclass), 'RLS off on ' || t;
    foreach r in array array['anon', 'authenticated'] loop
      assert not has_table_privilege(r, 'app.' || t, 'select'), r || ' can read ' || t;
      assert not has_table_privilege(r, 'app.' || t, 'insert'), r || ' can write ' || t;
    end loop;
  end loop;
  assert not has_schema_privilege('anon', 'app', 'usage') and not has_schema_privilege('authenticated', 'app', 'usage');
  assert not has_function_privilege('anon', 'app.create_workspace(bigint,text,text)', 'execute');
  assert not has_function_privilege('authenticated', 'app.apply_business_event(text,bigint,text,bigint,text,text,text,bigint,bigint,boolean,jsonb)', 'execute');
  assert has_function_privilege('service_role', 'app.create_workspace(bigint,text,text)', 'execute');
  -- роль API: только EXECUTE на разрешённые функции, без доступа к таблицам
  for t in select relname from pg_class where relnamespace = 'app'::regnamespace and relkind in ('r', 'S') loop
    assert not has_table_privilege('clerkdesk_api', 'app.' || t, 'select') and not has_table_privilege('clerkdesk_api', 'app.' || t, 'insert')
       and not has_table_privilege('clerkdesk_api', 'app.' || t, 'update') and not has_table_privilege('clerkdesk_api', 'app.' || t, 'delete'), 'api role has table access: ' || t;
  end loop;
  assert has_function_privilege('clerkdesk_api', 'app.create_workspace(bigint,text,text)', 'execute');
  assert has_function_privilege('clerkdesk_api', 'app.claim_login(text,text,timestamptz,integer)', 'execute');
  assert not has_function_privilege('clerkdesk_api', 'app.set_user_blocked(bigint,boolean)', 'execute'), 'admin function exposed';
  assert not has_function_privilege('clerkdesk_api', 'app.create_session(bigint,integer)', 'execute'), 'internal function exposed';
  assert not (select rolsuper or rolbypassrls or rolcreaterole or rolcreatedb from pg_roles where rolname = 'clerkdesk_api');
  assert (select bool_and(prosecdef) from pg_proc where pronamespace = 'app'::regnamespace), 'all app functions are security definer';
  assert not has_function_privilege('anon', 'app.claim_login(text,text,timestamptz,integer)', 'execute');
  assert (select count(*) from app.schema_migrations where version in ('0001_foundation', '0002_stage1_api', '0003_login_binding_event_order', '0004_api_role', '0005_support_admin')) = 5;
end $$;
select 'DB TESTS PASSED' as result;
