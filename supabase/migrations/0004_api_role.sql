-- 0004: отдельная роль clerkdesk_api с минимальными правами для Edge Functions.
-- Роль НЕ имеет доступа к таблицам: только EXECUTE на перечисленные функции. Функции становятся SECURITY DEFINER
-- (выполняются с правами владельца, search_path у каждой зафиксирован). Функция app.set_user_blocked роли недоступна.
-- Роль создаётся без входа: пароль и LOGIN задаются отдельной командой (см. docs/INSTRUCTION_RU.md). Пароль в репозитории не хранится.
-- Запускать последней, после 0002 и 0003. Идемпотентна.
begin;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'clerkdesk_api') then
    create role clerkdesk_api nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls connection limit 20;
  end if;
end $$;

alter role clerkdesk_api set statement_timeout = '10s';
alter role clerkdesk_api set idle_in_transaction_session_timeout = '10s';

revoke all on all tables in schema app from clerkdesk_api;
revoke all on all sequences in schema app from clerkdesk_api;
revoke create on schema public from clerkdesk_api;
grant usage on schema app to clerkdesk_api;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname as name from pg_proc p where p.pronamespace = 'app'::regnamespace loop
    execute format('alter function %s security definer', f.sig);
    execute format('revoke all on function %s from clerkdesk_api', f.sig);
    if f.name in ('rate_limit_hit', 'claim_login', 'login_user', 'create_login_session', 'session_is_valid',
                  'revoke_session', 'create_workspace', 'rename_workspace', 'delete_workspace', 'select_workspace',
                  'set_preferences', 'get_state', 'apply_business_event', 'cd_cleanup') then
      execute format('grant execute on function %s to clerkdesk_api', f.sig);
    end if;
  end loop;
end $$;

insert into app.schema_migrations (version) values ('0004_api_role') on conflict do nothing;
commit;
