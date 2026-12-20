-- Только чтение. Выполните в Supabase SQL Editor ПЕРЕД миграцией 0002.
-- Результат (все строки) пришлите разработчику, если что-то не совпадает с ожиданиями ниже.
-- Ожидается: 5 таблиц в app; у user_preferences — колонки interface_style (NULL допустим), theme (not null);
-- business_connections.telegram_date и confirmed_at — timestamptz; user_chat_id — bigint; PostgreSQL 15+.
select 'version' as what, current_setting('server_version') as value
union all
select 'column', table_name || '.' || column_name || ' ' || data_type || case when is_nullable='NO' then ' not null' else '' end
         || coalesce(' default ' || column_default, '')
from information_schema.columns where table_schema = 'app' order by 1, 2;

select 'fk' as what, conrelid::regclass::text || ': ' || pg_get_constraintdef(oid) as value
from pg_constraint where connamespace = 'app'::regnamespace and contype in ('f','u','c') order by 2;

select 'rls' as what, relname || ' rls=' || relrowsecurity as value
from pg_class where relnamespace = 'app'::regnamespace and relkind = 'r' order by 2;

select 'migration' as what, version as value from app.schema_migrations order by 2;
