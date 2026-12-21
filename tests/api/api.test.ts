// Интеграционные тесты API и приёма событий бота: настоящие обработчики + настоящий PostgreSQL с миграциями 0001/0002.
// Запуск: TEST_DB_URL=postgres://... deno test -A tests/api/api.test.ts
import assert from "node:assert/strict";
import postgres from "npm:postgres@3.4.5";
import { createApiHandler } from "../../supabase/functions/_shared/api.ts";
import { createBotEventsHandler } from "../../supabase/functions/_shared/bot-events.ts";
import { hmacSha256, toHex } from "../../supabase/functions/_shared/telegram.ts";

const BOT_TOKEN = "123456:TEST-TOKEN-not-real";
const ORIGIN = "https://urik2112.github.io";
// API работает под отдельной ролью clerkdesk_api; admin — только для подготовки/проверки данных в тестах.
const sql = postgres(Deno.env.get("TEST_DB_URL") ?? "postgres://clerkdesk_api:apipw@localhost:5432/cd_test", { max: 2, prepare: false, onnotice: () => {} });
const admin = postgres(Deno.env.get("TEST_ADMIN_DB_URL") ?? "postgres://postgres:pg@localhost:5432/cd_test", { max: 1, prepare: false, onnotice: () => {} });
const ADMIN = 700000000 + (Date.now() % 100000000) + 900;
const notified: { chatId: number; text: string }[] = [];
const noDelivery = new Set<number>(); // пользователи, которым «Telegram» отказывает (бот заблокирован)
const cfg = {
  adminIds: new Set([ADMIN]),
  notify: (chatId: number, text: string) => { notified.push({ chatId, text }); return Promise.resolve(noDelivery.has(chatId) ? "blocked" as const : "ok" as const); },
  botToken: BOT_TOKEN, jwtSecret: "x".repeat(40), allowedOrigins: [ORIGIN],
  sessionTtlSec: 8 * 3600, initDataMaxAgeSec: 3600, loginReissueMax: 3, userLoginsPerMin: 1000,
};
const api = createApiHandler(sql, cfg);
const BASE = "https://x.supabase.co/functions/v1/api";
let ipCounter = 0;
const nextIp = () => `10.${(Date.now() >> 8) & 255}.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

async function signInit(user: Record<string, unknown>, opts: { token?: string; authDate?: number; extra?: string[][]; dropHash?: boolean; dupAuthDate?: boolean } = {}) {
  const authDate = opts.authDate ?? Math.floor(Date.now() / 1000);
  const f: string[][] = [["auth_date", String(authDate)], ["query_id", "AAH" + Math.random().toString(36).slice(2)], ["user", JSON.stringify(user)], ...(opts.extra ?? [])];
  const dcs = [...f].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = await hmacSha256("WebAppData", opts.token ?? BOT_TOKEN);
  const hash = toHex(await hmacSha256(secret, dcs));
  const p = new URLSearchParams(f);
  if (!opts.dropHash) p.set("hash", hash);
  if (opts.dupAuthDate) p.append("auth_date", String(authDate));
  return p.toString();
}

async function call(method: string, path: string, opts: { token?: string; body?: unknown; ip?: string; origin?: string | null; headers?: Record<string, string>; raw?: string } = {}) {
  const headers: Record<string, string> = { "cf-connecting-ip": opts.ip ?? nextIp(), ...(opts.headers ?? {}) };
  if (opts.origin !== null) headers["origin"] = opts.origin ?? ORIGIN;
  if (opts.token) headers["authorization"] = `Bearer ${opts.token}`;
  const raw = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  if (raw !== undefined) headers["content-type"] = "application/json";
  const res = await api(new Request(BASE + path, { method, headers, body: raw }));
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers, text };
}

const newSecret = () => toHex(crypto.getRandomValues(new Uint8Array(24)));
async function login(id: number, name = "User" + id, extra: Parameters<typeof signInit>[1] = {}) {
  const initData = await signInit({ id, first_name: name, language_code: "ru" }, extra);
  const clientSecret = newSecret();
  const r = await call("POST", "/auth/telegram", { body: { initData, clientSecret } });
  return { ...r, initData, clientSecret, token: r.json?.token as string };
}

const base = 700000000 + (Date.now() % 100000000);
const A = base + 1, B = base + 2;

Deno.test("вход: валидный initData создаёт пользователя и сессию", async () => {
  const r = await login(A, "Алиса");
  assert.equal(r.status, 200);
  assert.ok(r.token.split(".").length === 3);
  assert.equal(r.json.state.user.telegramId, A);
  assert.equal(r.json.state.user.firstName, "Алиса");
  assert.equal(r.json.state.preferences.interfaceStyle, null, "до первого выбора дизайн не задан");
  assert.deepEqual(r.json.state.workspaces, []);
  assert.equal(r.json.state.business.status, "unconfirmed");
});

Deno.test("вход: поддельные, чужие, просроченные и искажённые данные отклоняются", async () => {
  const good = await signInit({ id: A, first_name: "A" });
  const forged = good.replace(`%22id%22%3A${A}`, `%22id%22%3A${B}`);
  assert.notEqual(forged, good);
  const bad: Record<string, string> = {
    forged_user_id: forged,
    wrong_bot_token: await signInit({ id: A, first_name: "A" }, { token: "999:OTHER" }),
    expired: await signInit({ id: A, first_name: "A" }, { authDate: Math.floor(Date.now() / 1000) - 3601 }),
    from_future: await signInit({ id: A, first_name: "A" }, { authDate: Math.floor(Date.now() / 1000) + 600 }),
    no_hash: await signInit({ id: A, first_name: "A" }, { dropHash: true }),
    duplicate_param: await signInit({ id: A, first_name: "A" }, { dupAuthDate: true }),
    zero_id: await signInit({ id: 0, first_name: "A" }),
    string_id: await signInit({ id: "5", first_name: "A" }),
    no_first_name: await signInit({ id: A }),
    garbage: "hello",
    empty: "",
    huge: "a=" + "b".repeat(9000),
  };
  for (const [name, initData] of Object.entries(bad)) {
    const r = await call("POST", "/auth/telegram", { body: { initData, clientSecret: newSecret() } });
    assert.equal(r.status, 401, name);
    assert.equal(r.json.error.code, "invalid_auth", name);
  }
  assert.equal((await call("POST", "/auth/telegram", { body: { initData: 123 } })).status, 401);
  assert.equal((await call("POST", "/auth/telegram", { body: { telegramId: A } })).status, 401, "ID из тела не принимается");
  assert.equal((await call("GET", "/auth/telegram")).status, 405);
});

Deno.test("вход: Telegram ID из тела запроса и initDataUnsafe игнорируются", async () => {
  const initData = await signInit({ id: A, first_name: "A" });
  const r = await call("POST", "/auth/telegram", { body: { initData, clientSecret: newSecret(), telegramId: B, user: { id: B } } });
  assert.equal(r.status, 200);
  assert.equal(r.json.state.user.telegramId, A);
});

Deno.test("вход: initData выдаёт сессию один раз; повтор возможен только с тем же секретом клиента и отзывает прежнюю сессию", async () => {
  const first = await login(A);
  assert.equal(first.status, 200);
  const body = (clientSecret?: string) => ({ initData: first.initData, ...(clientSecret ? { clientSecret } : {}) });
  // злоумышленник с перехваченным initData, но без секрета клиента
  assert.equal((await call("POST", "/auth/telegram", { body: body() })).status, 401, "без секрета");
  const other = await call("POST", "/auth/telegram", { body: body(newSecret()) });
  assert.equal(other.status, 401); assert.equal(other.json.error.code, "reopen_required", "чужой секрет");
  assert.equal((await call("POST", "/auth/telegram", { body: { initData: first.initData, clientSecret: "short" } })).status, 401, "формат секрета");
  assert.equal((await call("GET", "/me", { token: first.token })).status, 200, "первая сессия не пострадала от чужих попыток");
  // восстановление после сетевого сбоя: тот же initData + тот же секрет
  const again = await call("POST", "/auth/telegram", { body: body(first.clientSecret) });
  assert.equal(again.status, 200);
  assert.equal((await call("GET", "/me", { token: again.json.token })).status, 200);
  assert.equal((await call("GET", "/me", { token: first.token })).status, 401, "прежняя сессия отозвана");
  // лимит повторов (в тесте 3)
  assert.equal((await call("POST", "/auth/telegram", { body: body(first.clientSecret) })).status, 200);
  assert.equal((await call("POST", "/auth/telegram", { body: body(first.clientSecret) })).status, 200);
  assert.equal((await call("POST", "/auth/telegram", { body: body(first.clientSecret) })).status, 401, "лимит повторов исчерпан");
  // срок initData по-прежнему ограничен
  const old = await signInit({ id: A, first_name: "A" }, { authDate: Math.floor(Date.now() / 1000) - 4000 });
  assert.equal((await call("POST", "/auth/telegram", { body: { initData: old, clientSecret: newSecret() } })).status, 401);
});

Deno.test("роль API: нет доступа к таблицам и админ-функциям; под суперпользователем функции отказываются работать", async () => {
  for (const q of [() => sql`select * from app.users limit 1`, () => sql`select * from app.sessions limit 1`,
    () => sql`update app.users set blocked = false`, () => sql`select app.set_user_blocked(1::bigint, true)`,
    () => sql`select app.create_session(1::bigint, 3600::int)`, () => sql`create table app.pwned(x int)`]) {
    await assert.rejects(async () => { await q(); }, /permission denied/i);
  }
  const unsafe = createApiHandler(admin, cfg);
  const lines: string[] = []; const oe = console.error; console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
  try {
    const res = await unsafe(new Request(BASE + "/me", { headers: { origin: ORIGIN, "cf-connecting-ip": nextIp() } }));
    assert.equal(res.status, 500);
    assert.equal((await res.json()).error.code, "internal");
    assert.ok(lines.some((l) => l.includes("role_guard_failed")));
    const bo = createBotEventsHandler(admin, { secret: SECRET, maxSkewSec: 300 });
    const r2 = await bo(new Request("https://x/bot-events", { method: "POST", body: "{}" }));
    assert.equal(r2.status, 500); await r2.body?.cancel();
  } finally { console.error = oe; }
});

Deno.test("сессия: без токена, с испорченным и с чужим токеном — 401", async () => {
  assert.equal((await call("GET", "/me")).status, 401);
  const { token } = await login(A);
  assert.equal((await call("GET", "/me", { token: token.slice(0, -3) + "abc" })).status, 401);
  assert.equal((await call("GET", "/me", { token: "a.b.c" + "x".repeat(20) })).status, 401);
  assert.equal((await call("GET", "/me", { token })).status, 200);
  // токен, подписанный другим секретом
  const other = createApiHandler(sql, { ...cfg, jwtSecret: "y".repeat(40) });
  const forged = await other(new Request(BASE + "/auth/telegram", { method: "POST", headers: { origin: ORIGIN, "cf-connecting-ip": nextIp() }, body: JSON.stringify({ initData: await signInit({ id: A, first_name: "A" }), clientSecret: newSecret() }) }));
  const ft = (await forged.json()).token;
  assert.equal((await call("GET", "/me", { token: ft })).status, 401, "подпись другим секретом");
});

Deno.test("сессия: срок JWT истекает; выход отзывает сессию", async () => {
  const { token } = await login(A);
  const later = createApiHandler(sql, { ...cfg, now: () => Math.floor(Date.now() / 1000) + 8 * 3600 + 120 });
  const res = await later(new Request(BASE + "/me", { headers: { authorization: `Bearer ${token}`, origin: ORIGIN, "cf-connecting-ip": nextIp() } }));
  assert.equal(res.status, 401);
  await res.body?.cancel();
  assert.equal((await call("POST", "/auth/logout", { token })).status, 200);
  assert.equal((await call("GET", "/me", { token })).status, 401, "после выхода токен недействителен");
});

Deno.test("блокировка: действующие сессии умирают, новый вход — 403", async () => {
  const C = base + 3;
  const { token } = await login(C);
  assert.equal((await call("GET", "/me", { token })).status, 200);
  await admin`select app.set_user_blocked(${C}::bigint, true)`;
  assert.equal((await call("GET", "/me", { token })).status, 401);
  const again = await login(C);
  assert.equal(again.status, 403);
  assert.equal(again.json.error.code, "blocked");
  await admin`select app.set_user_blocked(${C}::bigint, false)`;
  assert.equal((await login(C)).status, 200);
});

Deno.test("пространства: создание, идемпотентность, переименование, выбор, удаление", async () => {
  const { token } = await login(A);
  const key = "idem-" + crypto.randomUUID();
  const c1 = await call("POST", "/workspaces", { token, body: { name: "  Магазин " }, headers: { "idempotency-key": key } });
  assert.equal(c1.status, 201);
  const c2 = await call("POST", "/workspaces", { token, body: { name: "Магазин" }, headers: { "idempotency-key": key } });
  assert.equal(c2.json.workspaceId, c1.json.workspaceId, "повтор не создаёт дубль");
  const list = c2.json.state.workspaces.filter((w: { name: string }) => w.name === "Магазин");
  assert.equal(list.length, 1);
  const id = c1.json.workspaceId;
  const ren = await call("PATCH", `/workspaces/${id}`, { token, body: { name: "Магазин 2" } });
  assert.equal(ren.json.state.workspaces.find((w: { id: string }) => w.id === id).name, "Магазин 2");
  const sel = await call("POST", `/workspaces/${id}/select`, { token });
  assert.equal(sel.json.state.preferences.activeWorkspaceId, id);
  const del = await call("DELETE", `/workspaces/${id}`, { token });
  assert.equal(del.status, 200);
  assert.equal(del.json.state.workspaces.some((w: { id: string }) => w.id === id), false);
  assert.equal(del.json.state.preferences.activeWorkspaceId, null, "активное сброшено");
  assert.equal((await call("DELETE", `/workspaces/${id}`, { token })).status, 404, "повторное удаление");
});

Deno.test("пространства: валидация ввода", async () => {
  const { token } = await login(A);
  for (const name of ["", "   ", "x".repeat(61), "a\u0000b", "line\nbreak", 5, null, ["a"]]) {
    const r = await call("POST", "/workspaces", { token, body: { name } });
    assert.equal(r.status, 422, JSON.stringify(name));
  }
  assert.equal((await call("POST", "/workspaces", { token, body: { name: "ok" }, headers: { "idempotency-key": "short" } })).status, 422);
  assert.equal((await call("POST", "/workspaces", { token, raw: "{not json" })).status, 400);
  assert.equal((await call("POST", "/workspaces", { token, raw: "[1]" })).status, 400);
  assert.equal((await call("POST", "/workspaces", { token, raw: JSON.stringify({ name: "x", pad: "y".repeat(20000) }) })).status, 413);
  assert.equal((await call("PATCH", "/workspaces/not-a-uuid", { token, body: { name: "z" } })).status, 404);
  assert.equal((await call("PUT", "/workspaces", { token })).status, 404);
  assert.equal((await call("GET", "/nope", { token })).status, 404);
});

Deno.test("изоляция: пользователь B не читает, не меняет, не выбирает и не удаляет пространства A", async () => {
  const ta = (await login(A)).token, tb = (await login(B)).token;
  const wa = (await call("POST", "/workspaces", { token: ta, body: { name: "Секрет A" } })).json.workspaceId;
  const bState = (await call("GET", "/me", { token: tb })).json.state;
  assert.equal(bState.user.telegramId, B);
  assert.ok(!JSON.stringify(bState).includes("Секрет A"), "B не видит данные A");
  assert.equal((await call("PATCH", `/workspaces/${wa}`, { token: tb, body: { name: "взлом" } })).status, 404);
  assert.equal((await call("POST", `/workspaces/${wa}/select`, { token: tb })).status, 404);
  assert.equal((await call("DELETE", `/workspaces/${wa}`, { token: tb })).status, 404);
  const aState = (await call("GET", "/me", { token: ta })).json.state;
  assert.equal(aState.workspaces.find((w: { id: string }) => w.id === wa).name, "Секрет A", "данные A целы");
  // подмена owner в теле/заголовках не действует
  const r = await call("PATCH", `/workspaces/${wa}`, { token: tb, body: { name: "взлом", owner_telegram_id: A, telegramId: A }, headers: { "x-telegram-id": String(A) } });
  assert.equal(r.status, 404);
  await call("DELETE", `/workspaces/${wa}`, { token: ta });
});

Deno.test("настройки дизайна и темы", async () => {
  const { token } = await login(A);
  const ok = await call("PUT", "/preferences", { token, body: { interfaceStyle: "dashboard", theme: "light" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.state.preferences.interfaceStyle, "dashboard");
  assert.equal(ok.json.state.preferences.theme, "light");
  const glass = await call("PUT", "/preferences", { token, body: { interfaceStyle: "glass" } });
  assert.equal(glass.json.state.preferences.interfaceStyle, "glass");
  assert.equal((await call("PUT", "/preferences", { token, body: { interfaceStyle: "neon" } })).status, 422);
  assert.equal((await call("PUT", "/preferences", { token, body: { theme: "blue" } })).status, 422);
  assert.equal((await call("PUT", "/preferences", { token, body: {} })).status, 422);
  assert.equal((await call("PUT", "/preferences", { token, body: { theme: 5 } })).status, 422);
});

Deno.test("CORS: чужой Origin запрещён, свой разрешён, preflight работает", async () => {
  const evil = await call("POST", "/auth/telegram", { origin: "https://evil.example", body: { initData: "x" } });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get("access-control-allow-origin"), null);
  const ok = await call("POST", "/auth/telegram", { body: { initData: "x" } });
  assert.equal(ok.headers.get("access-control-allow-origin"), ORIGIN);
  const pre = await call("OPTIONS", "/workspaces");
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), ORIGIN);
});

Deno.test("лимит частоты работает через БД: 31-й запрос входа с одного IP — 429", async () => {
  const ip = nextIp();
  let last = 0;
  for (let i = 0; i < 31; i++) last = (await call("POST", "/auth/telegram", { ip, body: { initData: "x" } })).status;
  assert.equal(last, 429);
  // другой экземпляр обработчика с тем же БД-хранилищем видит тот же счётчик
  const second = createApiHandler(sql, cfg);
  const r = await second(new Request(BASE + "/auth/telegram", { method: "POST", headers: { origin: ORIGIN, "cf-connecting-ip": ip }, body: "{}" }));
  assert.equal(r.status, 429);
  assert.ok(r.headers.get("retry-after"));
  await r.body?.cancel();
});

Deno.test("внутренние ошибки БД не раскрываются клиенту", async () => {
  const broken = (() => { throw Object.assign(new Error('relation "app.secret_table" does not exist password=hunter2'), { code: "42P01" }); }) as unknown as typeof sql;
  const h = createApiHandler(broken, cfg);
  const logs: string[] = [];
  const orig = console.error; console.error = (...a: unknown[]) => { logs.push(a.join(" ")); };
  try {
    const res = await h(new Request(BASE + "/auth/telegram", { method: "POST", headers: { origin: ORIGIN }, body: JSON.stringify({ initData: "x" }) }));
    const text = await res.text();
    assert.equal(res.status, 500);
    assert.ok(!text.includes("secret_table") && !text.includes("hunter2"));
    assert.ok(logs.every((l) => !l.includes("hunter2") && !l.includes("secret_table")), "в логи не попадает сообщение БД");
  } finally { console.error = orig; }
});

Deno.test("логи не содержат initData и токены", async () => {
  const lines: string[] = [];
  const ow = console.warn; console.warn = (...a: unknown[]) => { lines.push(a.join(" ")); };
  try {
    const bad = await signInit({ id: A, first_name: "A" }, { token: "1:WRONG" });
    await call("POST", "/auth/telegram", { body: { initData: bad } });
  } finally { console.warn = ow; }
  assert.ok(lines.length > 0);
  assert.ok(lines.every((l) => !l.includes("hash=") && !l.includes("auth_date") && !l.includes(BOT_TOKEN)));
});

// ---------- события бота ----------
const SECRET = "s".repeat(40);
const bot = createBotEventsHandler(sql, { secret: SECRET, maxSkewSec: 300 });
async function sendEvent(payload: unknown, o: { ts?: number; secret?: string; tamper?: boolean; raw?: string } = {}) {
  const body = o.raw ?? JSON.stringify(payload);
  const ts = String(o.ts ?? Math.floor(Date.now() / 1000));
  const sig = toHex(await hmacSha256(o.secret ?? SECRET, `${ts}.${body}`));
  const res = await bot(new Request("https://x/functions/v1/bot-events", {
    method: "POST", headers: { "x-clerk-timestamp": ts, "x-clerk-signature": sig, "cf-connecting-ip": nextIp() },
    body: o.tamper ? body.replace("true", "false") : body,
  }));
  return { status: res.status, json: await res.json() };
}
let obsClock = Date.now() - 3_600_000;
const ev = (observedMs: number, enabled: boolean, rights: unknown = { can_reply: true }, userId = base + 50, updateId = Math.floor(Math.random() * 1e9) + 1) => ({
  event_id: `bc:${updateId}:${observedMs}:${userId}`, update_id: updateId, observed_ms: observedMs, type: "business_connection",
  connection: { id: "bc-" + userId, user: { id: userId, first_name: "Biz" }, user_chat_id: userId, date: 1700000000, is_enabled: enabled, rights },
});

Deno.test("бот: подпись, окно времени, повторная доставка, порядок по observed_ms, отключение, права, повторная синхронизация", async () => {
  const U = base + 50;
  const stateOf = async () => {
    const t = (await login(U)).token;
    return (await call("GET", "/me", { token: t })).json.state.business;
  };
  const t0 = obsClock;
  assert.equal((await sendEvent(ev(t0 + 1, true), { secret: "w".repeat(40) })).status, 401, "чужой секрет");
  assert.equal((await sendEvent(ev(t0 + 1, true), { tamper: true })).status, 401, "изменённое тело");
  assert.equal((await sendEvent(ev(t0 + 1, true), { ts: Math.floor(Date.now() / 1000) - 1000 })).status, 401, "старый timestamp");
  assert.equal((await sendEvent(ev(t0 + 1, true), { raw: "{bad" })).status, 400);
  assert.equal((await sendEvent({ type: "x" })).status, 400);
  assert.equal((await sendEvent(ev(t0 + 1, true, { can_reply: "yes" }))).status, 400, "права только boolean");
  const noObs = ev(t0 + 1, true) as Record<string, unknown>; delete noObs.observed_ms;
  assert.equal((await sendEvent(noObs)).status, 400, "observed_ms обязателен");
  assert.equal((await stateOf()).status, "unconfirmed", "до событий статус не подтверждён");

  const e1 = ev(t0 + 100, true);
  assert.deepEqual((await sendEvent(e1)).json, { result: "applied" });
  assert.deepEqual((await sendEvent(e1)).json, { result: "duplicate" }, "повторная доставка");
  assert.equal((await stateOf()).status, "connected");
  // update_id после недельной паузы может быть случайным и МЕНЬШЕ прежнего: решает время наблюдения, а не update_id
  const lowId = ev(t0 + 300, true, { can_reply: false }, U, 5);
  assert.deepEqual((await sendEvent(lowId)).json, { result: "applied" }, "свежее событие с меньшим update_id не отбрасывается");
  assert.equal((await stateOf()).rights.can_reply, false, "права обновлены");
  const highIdOld = ev(t0 + 200, false, {}, U, 999999999);
  assert.deepEqual((await sendEvent(highIdOld)).json, { result: "stale" }, "старое наблюдение с большим update_id игнорируется");
  assert.equal((await stateOf()).status, "connected");
  assert.deepEqual((await sendEvent(ev(t0 + 400, false, {}))).json, { result: "applied" });
  assert.equal((await stateOf()).status, "disconnected", "Telegram подтвердил отключение");
  // повторная синхронизация (новое наблюдение) обновляет уже записанный статус
  assert.deepEqual((await sendEvent(ev(t0 + 500, true, { can_reply: true, can_read_messages: true }))).json, { result: "applied" });
  const st = await stateOf();
  assert.equal(st.status, "connected"); assert.equal(st.rights.can_read_messages, true);
  // чужое подключение с тем же connection id отклоняется
  const clash = ev(t0 + 600, true, {}, base + 51); clash.connection.id = "bc-" + U;
  assert.deepEqual((await sendEvent(clash)).json, { result: "conflict" });
  obsClock = t0 + 1000;
});

Deno.test("лимит входов на пользователя: 11-й вход за минуту — 429", async () => {
  const strict = createApiHandler(sql, { ...cfg, userLoginsPerMin: 10 });
  const U = base + 70;
  let last = 0;
  for (let i = 0; i < 11; i++) {
    const initData = await signInit({ id: U, first_name: "L" });
    const res = await strict(new Request(BASE + "/auth/telegram", { method: "POST", headers: { origin: ORIGIN, "cf-connecting-ip": nextIp() }, body: JSON.stringify({ initData, clientSecret: newSecret() }) }));
    last = res.status; await res.body?.cancel();
  }
  assert.equal(last, 429);
});

// ---------- поддержка и админ-центр ----------
const key = () => "k-" + crypto.randomUUID();
const sup = (token: string, body: unknown, k = key()) => call("POST", "/support", { token, body: { body }, headers: { "idempotency-key": k } });

Deno.test("поддержка: отправка, идемпотентность, валидация, изоляция веток, уведомление админов один раз", async () => {
  const S1 = base + 301, S2 = base + 302;
  const t1 = (await login(S1, "Саша")).token, t2 = (await login(S2, "Маша")).token;
  notified.length = 0;
  const k = key();
  const m1 = await sup(t1, "  Не подключается бот ", k);
  assert.equal(m1.status, 201);
  assert.equal((await sup(t1, "Не подключается бот", k)).status, 200, "повтор с тем же ключом — без дубля");
  assert.equal((await sup(t1, "Ещё деталь")).status, 201);
  const list = (await call("GET", "/support", { token: t1 })).json.messages;
  assert.deepEqual(list.map((m: { body: string }) => m.body), ["Не подключается бот", "Ещё деталь"]);
  assert.equal(list[0].fromAdmin, false);
  assert.deepEqual((await call("GET", "/support", { token: t2 })).json.messages, [], "ветка другого пользователя пуста");
  const adminNotes = notified.filter((n) => n.chatId === ADMIN);
  assert.equal(adminNotes.length, 1, "админ уведомлён один раз, пока не прочитал");
  assert.ok(adminNotes[0].text.includes("Саша") && !adminNotes[0].text.includes(BOT_TOKEN));
  assert.equal((await call("GET", `/support?after=${list[0].id}`, { token: t1 })).json.messages.length, 1, "after");
  for (const bad of ["", "   ", "x".repeat(2001), "a\u0001b", 5, null]) assert.equal((await sup(t1, bad)).status, 422, JSON.stringify(bad));
  assert.equal((await call("POST", "/support", { token: t1, body: { body: "x" } })).status, 422, "ключ идемпотентности обязателен");
  assert.equal((await call("GET", "/support")).status, 401);
});

Deno.test("поддержка: не более 10 сообщений в минуту", async () => {
  const t = (await login(base + 303)).token;
  let last = 0;
  for (let i = 0; i < 11; i++) last = (await sup(t, "m" + i)).status;
  assert.equal(last, 429);
});

Deno.test("админ-центр: доступ только у ID из серверной настройки; без настройки закрыт", async () => {
  const user = (await login(base + 304)).token, adm = (await login(ADMIN, "Админ")).token;
  assert.equal((await call("GET", "/me", { token: user })).json.state.isAdmin, false);
  assert.equal((await call("GET", "/me", { token: adm })).json.state.isAdmin, true);
  for (const [m, p] of [["GET", "/admin/overview"], ["GET", "/admin/users"], ["GET", "/admin/support/threads"], ["GET", "/admin/audit"],
    ["GET", "/admin/broadcasts"], ["POST", "/admin/broadcasts"], ["POST", `/admin/users/${ADMIN}/block`], ["GET", `/admin/support/threads/${base + 301}`]]) {
    const r = await call(m, p, { token: user, body: m === "POST" ? { text: "x", blocked: true } : undefined });
    assert.equal(r.status, 403, m + " " + p);
  }
  assert.equal((await call("GET", "/admin/overview", { token: adm })).status, 200);
  const closed = createApiHandler(sql, { ...cfg, adminIds: new Set<number>() });
  const res = await closed(new Request(BASE + "/admin/overview", { headers: { authorization: `Bearer ${adm}`, origin: ORIGIN, "cf-connecting-ip": nextIp() } }));
  assert.equal(res.status, 403, "без ADMIN_TELEGRAM_IDS админ-доступ закрыт"); await res.body?.cancel();
});

Deno.test("админ-центр: обзор, поиск пользователей, блокировка, журнал", async () => {
  const V = base + 305;
  const vt = (await login(V, "Виктор")).token, adm = (await login(ADMIN, "Админ")).token;
  const ov = (await call("GET", "/admin/overview", { token: adm })).json.overview;
  assert.ok(ov.users >= 2 && typeof ov.supportUnreadThreads === "number");
  const found = (await call("GET", `/admin/users?q=${encodeURIComponent("Виктор")}`, { token: adm })).json;
  assert.equal(found.items.length, 1); assert.equal(found.items[0].telegramId, V); assert.equal(found.items[0].blocked, false);
  assert.equal((await call("GET", `/admin/users?q=${V}`, { token: adm })).json.items[0].telegramId, V);
  assert.equal((await call("GET", "/admin/users?q=%25", { token: adm })).json.items.length, 0, "% — не шаблон");
  assert.equal((await call("POST", `/admin/users/${ADMIN}/block`, { token: adm, body: { blocked: true } })).status, 403, "себя/админа блокировать нельзя");
  assert.equal((await call("POST", `/admin/users/${V}/block`, { token: adm, body: { blocked: "yes" } })).status, 422);
  assert.equal((await call("POST", `/admin/users/999999999999/block`, { token: adm, body: { blocked: true } })).status, 404);
  assert.equal((await call("POST", `/admin/users/${V}/block`, { token: adm, body: { blocked: true } })).status, 200);
  assert.equal((await call("GET", "/me", { token: vt })).status, 401, "сессия заблокированного умерла");
  assert.equal((await login(V)).status, 403);
  assert.equal((await call("POST", `/admin/users/${V}/block`, { token: adm, body: { blocked: false } })).status, 200);
  assert.equal((await login(V)).status, 200);
  const audit = (await call("GET", "/admin/audit", { token: adm })).json.items;
  assert.deepEqual(audit.slice(0, 2).map((a: { action: string }) => a.action), ["user_unblock", "user_block"]);
  assert.equal(audit[0].adminId, ADMIN);
});

Deno.test("админ-центр: ответ в поддержке, уведомление пользователя, чтение", async () => {
  const P = base + 306;
  const pt = (await login(P, "Полина")).token, adm = (await login(ADMIN, "Админ")).token;
  await sup(pt, "Помогите с Business");
  const threads = (await call("GET", "/admin/support/threads", { token: adm })).json.threads;
  const th = threads.find((x: { userId: number }) => x.userId === P);
  assert.ok(th && th.unread >= 1 && th.lastPreview.includes("Business"));
  const msgs = (await call("GET", `/admin/support/threads/${P}`, { token: adm })).json.messages;
  assert.equal(msgs.at(-1).body, "Помогите с Business");
  const after = (await call("GET", "/admin/support/threads", { token: adm })).json.threads.find((x: { userId: number }) => x.userId === P);
  assert.equal(after.unread, 0, "просмотр админом помечает прочитанным");
  notified.length = 0;
  const k = key();
  const rep = await call("POST", `/admin/support/threads/${P}`, { token: adm, body: { body: "Откройте вкладку Business" }, headers: { "idempotency-key": k } });
  assert.equal(rep.status, 201);
  assert.equal((await call("POST", `/admin/support/threads/${P}`, { token: adm, body: { body: "Откройте вкладку Business" }, headers: { "idempotency-key": k } })).status, 200);
  assert.equal(notified.filter((n) => n.chatId === P).length, 1, "пользователь уведомлён один раз");
  assert.equal((await call("GET", "/me", { token: pt })).json.state.supportUnread, 1, "бейдж непрочитанного");
  const mine = (await call("GET", "/support", { token: pt })).json.messages;
  assert.deepEqual(mine.map((m: { fromAdmin: boolean }) => m.fromAdmin), [false, true]);
  assert.equal((await call("GET", "/me", { token: pt })).json.state.supportUnread, 0);
  assert.equal((await call("POST", `/admin/support/threads/${P}`, { token: pt, body: { body: "я админ" }, headers: { "idempotency-key": key() } })).status, 403, "обычный пользователь не может отвечать от имени поддержки");
  assert.equal((await call("POST", `/admin/support/threads/${P}`, { token: adm, body: { body: "" }, headers: { "idempotency-key": key() } })).status, 422);
  assert.equal((await call("POST", `/admin/support/threads/999999999999`, { token: adm, body: { body: "x" }, headers: { "idempotency-key": key() } })).status, 404);
});

Deno.test("админ-центр: рассылка с прогрессом, пропуском заблокированных и защитой от параллельного запуска", async () => {
  const adm = (await login(ADMIN, "Админ")).token;
  const R1 = base + 307, R2 = base + 308;
  await login(R1, "Р1"); await login(R2, "Р2");
  noDelivery.add(R2); // Telegram отказывает: пользователь заблокировал бота
  notified.length = 0;
  const L = (await call("GET", "/admin/overview", { token: adm })).json.overview.users - (await call("GET", "/admin/overview", { token: adm })).json.overview.blockedUsers;
  assert.equal((await call("POST", "/admin/broadcasts", { token: adm, body: { text: "" } })).status, 422);
  assert.equal((await call("POST", "/admin/broadcasts", { token: adm, body: { text: "x".repeat(1501) } })).status, 422);
  const c = await call("POST", "/admin/broadcasts", { token: adm, body: { text: "Обновление ClerkDesk" } });
  assert.equal(c.status, 201); assert.ok(c.json.total >= 2);
  assert.equal((await call("POST", "/admin/broadcasts", { token: adm, body: { text: "ещё одна" } })).status, 409, "одновременно одна рассылка");
  let p = { status: "sending", sent: 0, failed: 0, total: 0 }, guard = 0;
  while (p.status !== "done" && guard++ < 20) p = (await call("POST", `/admin/broadcasts/${c.json.id}/batch`, { token: adm })).json.progress;
  assert.equal(p.status, "done");
  assert.equal(p.sent + p.failed, c.json.total, "каждому получателю одна попытка");
  assert.ok(p.failed >= 1 && p.sent >= 1);
  const got = notified.filter((n) => n.text === "Обновление ClerkDesk");
  assert.equal(new Set(got.map((n) => n.chatId)).size, got.length, "никому не отправлено дважды");
  assert.ok(got.some((n) => n.chatId === R1));
  assert.equal((await call("POST", `/admin/broadcasts/${c.json.id}/batch`, { token: adm })).json.progress.status, "done");
  assert.equal(notified.filter((n) => n.text === "Обновление ClerkDesk").length, got.length, "завершённая рассылка ничего не отправляет");
  const hist = (await call("GET", "/admin/broadcasts", { token: adm })).json.items;
  assert.equal(hist[0].id, c.json.id); assert.equal(hist[0].status, "done");
  assert.ok(L >= 0);
  noDelivery.delete(R2);
});

Deno.test("уведомитель Telegram: токен не попадает в логи, 403 = бот заблокирован, 429 повторяется один раз", async () => {
  const { createNotifier } = await import("../../supabase/functions/_shared/notify.ts");
  const calls: string[] = [];
  const f = ((url: string) => { calls.push(String(url)); return Promise.resolve(new Response(JSON.stringify({ ok: false }), { status: 403 })); }) as unknown as typeof fetch;
  const logs: string[] = []; const ow = console.warn; console.warn = (...a: unknown[]) => { logs.push(a.join(" ")); };
  try {
    assert.equal(await createNotifier("111:SECRET-TOKEN", "https://x/", f)(1, "hi"), "blocked");
    assert.ok(logs.length > 0 && logs.every((l) => !l.includes("SECRET-TOKEN")));
    let n = 0;
    const f429 = (() => Promise.resolve(++n === 1 ? new Response(JSON.stringify({ parameters: { retry_after: 0 } }), { status: 429 }) : new Response("{}", { status: 200 }))) as unknown as typeof fetch;
    assert.equal(await createNotifier("1:T", "https://x/", f429)(1, "hi"), "ok");
    assert.equal(n, 2);
  } finally { console.warn = ow; }
});

Deno.test("завершение", async () => { await sql.end(); await admin.end(); });
