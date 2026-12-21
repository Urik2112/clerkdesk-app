#!/usr/bin/env bash
# Полный локальный прогон. Нужны: PostgreSQL 15+, Deno 2, Node 20+, (для bot-теста) Python 3.12 + aiogram/asyncpg/aiohttp.
# Переменные: PGURL (суперпользователь, по умолчанию postgres://postgres:pg@localhost:5432), BOT_DIR (каталог бота) — необязательно.
set -euo pipefail
cd "$(dirname "$0")"
PGURL="${PGURL:-postgres://postgres:pg@localhost:5432}"
psql "$PGURL/postgres" -q -c 'drop database if exists cd_test' -c 'create database cd_test'
for f in tests/db/0001_foundation_reference.sql supabase/migrations/0002_stage1_api.sql supabase/migrations/0003_login_binding_event_order.sql supabase/migrations/0004_api_role.sql supabase/migrations/0005_support_admin.sql supabase/migrations/0002_stage1_api.sql supabase/migrations/0003_login_binding_event_order.sql supabase/migrations/0004_api_role.sql supabase/migrations/0005_support_admin.sql; do
  psql "$PGURL/cd_test" -q -v ON_ERROR_STOP=1 -f "$f" 2> >(grep -v NOTICE >&2)
done
psql "$PGURL/cd_test" -q -v ON_ERROR_STOP=1 -f tests/db/stage1.test.sql
psql "$PGURL/cd_test" -q -v ON_ERROR_STOP=1 -f tests/db/stage2.test.sql
# тестовый пароль роли API (в проекте пароль задаётся вручную, см. docs/INSTRUCTION_RU.md)
psql "$PGURL/cd_test" -q -c "alter role clerkdesk_api with login password 'apipw'"
API_URL="${PGURL/\/\/postgres:pg@/\/\/clerkdesk_api:apipw@}"

(cd supabase && deno check functions/api/index.ts functions/bot-events/index.ts)
TEST_DB_URL="$API_URL/cd_test" TEST_ADMIN_DB_URL="$PGURL/cd_test" deno test -A tests/unit tests/api
(cd frontend && npm ci && npm run build && npm test)
echo "ALL LOCAL TESTS PASSED"
