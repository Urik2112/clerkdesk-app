# Переменные окружения

| Переменная | Где задать | Секретная | Назначение |
|---|---|---|---|
| `BOT_TOKEN` | Supabase → Edge Functions → Secrets | **Да** | Проверка подписи Telegram initData. Тот же токен, что у бота. |
| `SESSION_JWT_SECRET` | Supabase → Edge Functions → Secrets | **Да** | Подпись сессионных JWT. Не короче 32 символов, случайная. |
| `BOT_EVENTS_SECRET` | Supabase → Edge Functions → Secrets | **Да** | HMAC-подпись событий от бота. Не короче 32 символов. |
| `ADMIN_TELEGRAM_IDS` | Supabase → Edge Functions → Secrets | Нет (но это права доступа) | Telegram ID администраторов через запятую. Пусто — админ-доступ закрыт. |
| `APP_URL` | Supabase → Edge Functions → Secrets | Нет | Необязательно. Адрес Mini App для кнопки в уведомлениях. По умолчанию `https://urik2112.github.io/clerkdesk-app/`. |
| `ALLOWED_ORIGINS` | Supabase → Edge Functions → Secrets | Нет | Разрешённые Origin через запятую. По умолчанию `https://urik2112.github.io`. |
| `APP_DB_URL` | Supabase → Edge Functions → Secrets | **Да** | **Обязательна.** Строка подключения роли `clerkdesk_api` (пулер, порт 6543). Резервного перехода на `SUPABASE_DB_URL`/`postgres` нет. |
| `CLERKDESK_EVENTS_URL` | Render → Environment (бот) | Нет | `https://yxexqrreoxjrxvsfzpxv.supabase.co/functions/v1/bot-events` |
| `CLERKDESK_EVENTS_SECRET` | Render → Environment (бот) | **Да** | То же значение, что `BOT_EVENTS_SECRET`. |
| `SUPABASE_ACCESS_TOKEN` | GitHub → Settings → Secrets → Actions | **Да** | Только для ручного workflow деплоя функций. |
| `VITE_API_URL` | GitHub → Settings → Secrets and variables → Actions → **Variables** (необязательно) | Нет | Адрес API при сборке; workflow передаёт `vars.VITE_API_URL`. Пусто — используется публичный URL проекта. |

Не хранить в frontend, GitHub и ZIP: `BOT_TOKEN`, `service_role`, `SESSION_JWT_SECRET`, `BOT_EVENTS_SECRET`, строки подключения к БД. В проекте их нет (проверено поиском по репозиторию и сборке).
`BOT_TOKEN` и ключи ИИ нигде не запрашиваются в этом проекте, кроме `BOT_TOKEN` в Secrets Supabase.
Ключ `anon` Supabase не нужен и не используется.
