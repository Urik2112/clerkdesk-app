# Инструкция: GitHub и Supabase Dashboard

Порядок важен. Пока не сделан шаг 3, вход в приложение не заработает.

## 1. Сверка базы (Supabase → SQL Editor)
1. Откройте проект `clerkdesk-app` → **SQL Editor** → New query.
2. Вставьте содержимое `supabase/preflight/check_0001.sql` → Run. Запрос только читает.
3. Сверьте с ожиданиями в комментариях файла (5 таблиц в `app`, версия PostgreSQL 15+, `telegram_date`/`confirmed_at` — `timestamptz`, у `user_preferences.theme` ограничение not null).
   При расхождении не запускайте шаг 2, передайте результат разработчику.

## 2. Миграции 0002, 0003, 0004 (строго по порядку)
В SQL Editor выполняйте по одному файлу: `0002_stage1_api.sql`, затем `0003_login_binding_event_order.sql`, затем `0004_api_role.sql`.
Если по какой-то причине заново запускаете 0002 или 0003 — после этого заново запустите 0004 (она возвращает права функций).
Проверка: `select version from app.schema_migrations order by 1;` → `0001_foundation`, `0002_stage1_api`, `0003_login_binding_event_order`, `0004_api_role`.

## 3. Роль базы для функций, секреты и деплой
1. Роль `clerkdesk_api` создана миграцией 0004 без входа и без доступа к таблицам (только вызов нужных функций). Задайте пароль: сгенерируйте
   `select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');` и выполните
   `alter role clerkdesk_api with login password 'СГЕНЕРИРОВАННАЯ_СТРОКА';` (только буквы и цифры — экранировать в адресе не придётся).
2. Строка подключения: Supabase → **Connect** → **Transaction pooler**. Скопируйте адрес вида `postgresql://postgres.yxexqrreoxjrxvsfzpxv:[YOUR-PASSWORD]@<хост пулера>:6543/postgres`
   и замените имя `postgres.yxexqrreoxjrxvsfzpxv` на `clerkdesk_api.yxexqrreoxjrxvsfzpxv`, а `[YOUR-PASSWORD]` — на пароль роли. Хост пулера берите из Dashboard, не угадывайте.
3. Сгенерируйте ещё два секрета тем же запросом (для `SESSION_JWT_SECRET` и `BOT_EVENTS_SECRET`). Не публикуйте их.
4. Supabase → **Edge Functions → Secrets** → добавьте `APP_DB_URL` (строка из пункта 2), `BOT_TOKEN`, `SESSION_JWT_SECRET`, `BOT_EVENTS_SECRET`.
   Без `APP_DB_URL` функции не запустятся: перехода на роль `postgres` нет. Если подключиться удалось не ролью `clerkdesk_api` (или у роли есть лишние права), функции отвечают 500, а в логах функции видно `role_guard_failed`.
5. Деплой функций `api` и `bot-events`:
   - GitHub → Settings → Secrets and variables → Actions → New secret `SUPABASE_ACCESS_TOKEN` (Supabase → Account → Access Tokens → Generate).
   - GitHub → Actions → **Deploy Supabase functions** → Run workflow. Этот workflow не запускался в проверке; при ошибке пришлите лог.
6. Проверка: `https://yxexqrreoxjrxvsfzpxv.supabase.co/functions/v1/api/me` должен вернуть JSON с `"code":"session_invalid"` (статус 401). Ответ 500 означает проблему с `APP_DB_URL`/ролью — смотрите логи функции.

## 4. Frontend на GitHub Pages
1. Загрузите файлы проекта в репозиторий `clerkdesk-app` (ветка `main`): GitHub → Add file → Upload files (папки переносятся перетаскиванием; `node_modules` и `dist` не нужны).
2. GitHub → Settings → **Pages** → Source: **GitHub Actions**.
3. (Необязательно) Settings → Secrets and variables → Actions → Variables → `VITE_API_URL`; если не задана, используется адрес проекта `clerkdesk-app`. Дождитесь зелёного workflow **Deploy frontend to GitHub Pages**. Адрес: `https://urik2112.github.io/clerkdesk-app/`.
4. Откройте адрес в обычном браузере: должна появиться страница с кнопкой перехода в Telegram (вход вне Telegram не реализован).

## 5. Запуск из Telegram
BotFather → `/mybots` → бот → Bot Settings → **Menu Button** → URL `https://urik2112.github.io/clerkdesk-app/`.
Откройте бота в Telegram и нажмите кнопку меню.

## 6. Блокировка пользователя (SQL Editor)
Заблокировать: `select app.set_user_blocked(123456789, true);` — сессии отзываются сразу.
Разблокировать: `select app.set_user_blocked(123456789, false);`

## 7. Изменение бота (только после согласования)
См. `bot-integration/CHANGES.md`. Не развёртывалось.
