-- Поддержка, админ-функции, рассылка, фото профиля. Требует применённых 0001–0005.
\set ON_ERROR_STOP on
begin;
do $$
declare
  u1 bigint := 5001; u2 bigint := 5002; u3 bigint := 5003; adm bigint := 5900;
  r record; j jsonb; m text; bid bigint; ids jsonb; i int;
begin
  -- фото профиля: только адреса аватарок Telegram
  perform app.login_user(u1, 'Анна', 'К', 'anna_k', 'ru', 'https://t.me/i/userpic/320/abc_DEF-1.jpg');
  perform app.login_user(u2, 'Борис', null, 'boris', 'en', 'https://evil.example/x.jpg');
  perform app.login_user(u3, 'Вера', null, null, 'ru', null);
  assert (select photo_url from app.users where telegram_id = u1) = 'https://t.me/i/userpic/320/abc_DEF-1.jpg';
  assert (select photo_url from app.users where telegram_id = u2) is null, 'foreign photo url rejected';
  perform app.login_user(adm, 'Admin', null, 'adm', 'ru', null);

  -- поддержка: сообщение пользователя
  select * into r from app.support_send(u1, u1, false, '  Привет, не работает бот  ', 'key-user-0001');
  assert r.o_notify and not r.o_duplicate, 'first message notifies admins';
  select * into r from app.support_send(u1, u1, false, 'Привет, не работает бот', 'key-user-0001');
  assert r.o_duplicate, 'same key = duplicate';
  assert (select count(*) from app.support_messages where user_telegram_id = u1) = 1, 'no duplicate row';
  select * into r from app.support_send(u1, u1, false, 'Ещё вопрос', 'key-user-0002');
  assert not r.o_notify, 'second unread message does not notify again';
  assert (select unread_admin from app.support_threads where user_telegram_id = u1) = 2;
  foreach m in array array[''::text, '   ', repeat('x', 2001), E'a\u0001b'] loop
    begin perform app.support_send(u1, u1, false, m, 'key-bad-00001'); assert false, 'must reject'; exception when sqlstate 'CD422' then null; end;
  end loop;
  begin perform app.support_send(u1, u1, false, 'x', 'short'); assert false; exception when sqlstate 'CD422' then null; end;
  begin perform app.support_send(999999, 999999, false, 'x', 'key-ghost-001'); assert false; exception when sqlstate 'CD404' then null; end;

  -- чтение: у каждого пользователя своя ветка
  assert jsonb_array_length(app.support_messages_get(u2, 0, false)) = 0, 'u2 does not see u1 thread';
  j := app.support_messages_get(u1, 0, true);
  assert jsonb_array_length(j) = 2 and (j->0->>'body') = 'Привет, не работает бот' and (j->0->>'fromAdmin')::boolean = false;
  assert (select unread_admin from app.support_threads where user_telegram_id = u1) = 0, 'admin view marks read';

  -- ответ админа
  select * into r from app.support_send(u1, adm, true, 'Здравствуйте! Уточните, пожалуйста.', 'key-adm-00001');
  assert r.o_notify, 'user notified on first unread reply';
  assert (app.get_state(u1)->>'supportUnread')::int = 1;
  j := app.support_messages_get(u1, (select min(id) from app.support_messages where user_telegram_id = u1), false);
  assert jsonb_array_length(j) = 2 and (j->1->>'fromAdmin')::boolean, 'after filter + admin flag';
  assert (app.get_state(u1)->>'supportUnread')::int = 0, 'user view marks read';
  assert (app.get_state(u1)->'user'->>'photoUrl') like 'https://t.me/i/userpic/%';
  -- заблокированный пользователь писать не может, админ ему отвечать может
  perform app.set_user_blocked(u3, true);
  begin perform app.support_send(u3, u3, false, 'hi', 'key-blk-00001'); assert false; exception when sqlstate 'CD403' then null; end;
  perform app.set_user_blocked(u3, false);
  assert jsonb_array_length(app.admin_threads(50)) = 1 and (app.admin_threads(50)->0->>'userId')::bigint = u1;

  -- список пользователей: поиск, пагинация, спецсимволы не работают как шаблон
  assert (app.admin_users('5002', 0, 20)->'items'->0->>'username') = 'boris', 'search by id';
  assert (app.admin_users('@ANNA', 0, 20)->'items'->0->>'telegramId')::bigint = u1, 'search by username, case-insensitive';
  assert (app.admin_users('вер', 0, 20)->'items'->0->>'telegramId')::bigint = u3, 'search by name';
  assert jsonb_array_length(app.admin_users('%', 0, 20)->'items') = 0, 'percent is literal';
  assert jsonb_array_length(app.admin_users('a_n', 0, 20)->'items') = 0, 'underscore is literal (not a wildcard)';
  j := app.admin_users('', 0, 2);
  assert jsonb_array_length(j->'items') = 2 and (j->>'hasMore')::boolean, 'pagination';
  j := app.admin_users('', (j->'items'->1->>'telegramId')::bigint, 2);
  assert jsonb_array_length(j->'items') >= 1;

  -- блокировка админом: себя нельзя, журнал пишется
  begin perform app.admin_set_blocked(adm, adm, true); assert false; exception when sqlstate 'CD403' then null; end;
  begin perform app.admin_set_blocked(adm, 424242, true); assert false; exception when sqlstate 'CD404' then null; end;
  assert app.admin_set_blocked(adm, u2, true);
  assert (select blocked from app.users where telegram_id = u2);
  assert (app.admin_audit_list(10, null)->0->>'action') = 'user_block' and (app.admin_audit_list(10, null)->0->>'targetId')::bigint = u2;
  assert app.admin_set_blocked(adm, u2, false);

  -- обзор: реальные числа
  j := app.admin_overview();
  assert (j->>'users')::int = (select count(*) from app.users) and (j->>'supportUnreadThreads')::int = 0;

  -- рассылка
  delete from app.broadcasts;
  perform app.set_user_blocked(u3, true);
  select * into r from app.broadcast_create(adm, 'Тест рассылки');
  bid := r.o_id;
  assert r.o_total = (select count(*) from app.users where not blocked), 'blocked excluded from total';
  begin perform app.broadcast_create(adm, 'ещё'); assert false; exception when sqlstate 'CD409' then null; end;
  begin perform app.broadcast_create(adm, ''); assert false; exception when sqlstate 'CD422' then null; end;
  ids := app.broadcast_take_batch(bid, 2)->'ids';
  assert jsonb_array_length(ids) = 2;
  assert not ids @> to_jsonb(u3), 'blocked user not in batch';
  j := app.broadcast_record(bid, 1, 1);
  assert (j->>'sent')::int = 1 and (j->>'failed')::int = 1;
  i := 0;
  loop
    j := app.broadcast_take_batch(bid, 2);
    exit when jsonb_array_length(j->'ids') = 0;
    assert not (j->'ids') @> (ids->0) , 'cursor moves forward, no repeats';
    i := i + 1; assert i < 20;
  end loop;
  assert (j->>'status') = 'done' and (select status from app.broadcasts where id = bid) = 'done';
  assert jsonb_array_length(app.broadcast_take_batch(bid, 5)->'ids') = 0, 'finished broadcast gives nothing';
  assert (app.admin_audit_list(5, null)->0->>'action') = 'broadcast_done';
  assert jsonb_array_length(app.broadcast_list(5)) = 1;
  assert (select count(*) from app.admin_audit_list(100, null) a, jsonb_array_elements(a) e) >= 3;
end $$;
rollback;

do $$
declare t text;
begin
  foreach t in array array['support_threads','support_messages','admin_audit','broadcasts'] loop
    assert (select relrowsecurity from pg_class where oid = ('app.' || t)::regclass), 'RLS off ' || t;
    assert not has_table_privilege('clerkdesk_api', 'app.' || t, 'select') and not has_table_privilege('anon', 'app.' || t, 'select')
       and not has_table_privilege('authenticated', 'app.' || t, 'select'), 'table exposed ' || t;
  end loop;
  assert has_function_privilege('clerkdesk_api', 'app.support_send(bigint,bigint,boolean,text,text)', 'execute');
  assert has_function_privilege('clerkdesk_api', 'app.broadcast_take_batch(bigint,integer)', 'execute');
  assert not has_function_privilege('anon', 'app.admin_users(text,bigint,integer)', 'execute');
  assert not has_function_privilege('clerkdesk_api', 'app.set_user_blocked(bigint,boolean)', 'execute');
  assert (select bool_and(prosecdef) from pg_proc where pronamespace = 'app'::regnamespace), 'all functions security definer';
end $$;
select 'DB STAGE2 TESTS PASSED' as result;
