# ClerkDesk Mini App — этап 1 (фундамент)

Telegram Mini App для ClerkDesk. Frontend: GitHub Pages (`/clerkdesk-app/`). Backend: Supabase Edge Functions + PostgreSQL (схема `app`).
Действующий Telegram Business-бот остаётся отдельным приложением (Render + Neon).

```
frontend/                 Vite + React + TypeScript (сборка → GitHub Pages)
supabase/migrations/      0002–0005 (поверх применённой 0001_foundation): API, привязка входа/порядок событий, роль clerkdesk_api, поддержка и админ-центр
supabase/preflight/       check_0001.sql — сверка реальной схемы перед 0002
supabase/functions/       api (вход, сессии, пространства, настройки), bot-events (события от бота), _shared
bot-integration/          изменения бота (отдельный пакет для ревью, не развёрнуты)
tests/                    db (SQL), api+unit (Deno), bot (E2E, Python)
docs/                     INSTRUCTION_RU.md, ENV.md, REPORT.md
run-tests.sh              полный локальный прогон
```

Состав этапа 1: вход через Telegram, сессии, блокировка, рабочие пространства (создание/выбор/переименование/удаление), выбор дизайна и темы,
RU/EN, раздел Telegram Business со статусом и инструкцией как в боте, чат поддержки, админ-центр. Остальные модули ТЗ **не реализованы** (см. `docs/REPORT.md`).
