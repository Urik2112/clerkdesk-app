# ClerkDesk Mini App

Starter implementation targeting GitHub Pages (static frontend) and Supabase (Postgres + Edge Functions). The existing Telegram bot is a separate service.

## First deployment

1. Create a Supabase project and set the Edge Function secrets `BOT_TOKEN` (the ClerkDesk bot token) and `SESSION_SECRET` (a long random secret, at least 32 characters).
2. Apply `supabase/migrations/0001_app_foundation.sql` in the Supabase SQL Editor.
3. Deploy the `api` Edge Function in `supabase/functions/api` and set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as function secrets.
4. Configure the Supabase Edge Function URL in `VITE_API_URL` for the frontend build.
5. Build the frontend (`npm install`, `npm run build` in `frontend`) and publish the contents of `frontend/dist` to GitHub Pages. Configure the repository Pages source to GitHub Actions.

The anon key is intended for browser use; the service role key and bot token must never be placed in frontend variables. Authentication requires Telegram's real `initData`; opening outside Telegram currently shows an explanatory screen.

## Current scope

Telegram initData verification (including age and signature checks), signed short-lived app session, user provisioning, and owner-checked workspace list/create/rename/delete. No billing, automation execution, AI provider settings, or business connection status is faked. Apply the migration only to a newly selected Supabase project; it creates an `app` schema and does not alter bot tables.

## GitHub Pages configuration

Use the included workflow. In GitHub repository Settings → Secrets and variables → Actions, add `VITE_API_URL`. Set the Vite base path in `frontend/vite.config.ts` to the repository name before publishing a project Pages site; for a custom domain keep `/`.

