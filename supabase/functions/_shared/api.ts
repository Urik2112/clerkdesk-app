import { jwtVerify, SignJWT } from "npm:jose@5.9.6";
import type { Sql } from "./db.ts";
import { ApiError, clientIp, corsHeaders, jsonResponse, mapSqlError, readJsonBody } from "./http.ts";
import { createNotifier, type Notifier } from "./notify.ts";
import { ensureLimitedRole } from "./role-guard.ts";
import { sha256Hex, verifyInitData } from "./telegram.ts";
import { IDEM_RE, parseWorkspaceName, UUID_RE } from "./validate.ts";

export interface ApiConfig {
  botToken: string;
  jwtSecret: string;
  allowedOrigins: string[];
  sessionTtlSec: number;
  initDataMaxAgeSec: number;
  adminIds: Set<number>; // Telegram ID администраторов из ADMIN_TELEGRAM_IDS; пусто — админ-доступ закрыт
  notify: Notifier; // отправка сообщений через Bot API
  loginReissueMax: number; // сколько раз можно повторно выдать сессию по тому же initData и тому же секрету клиента
  userLoginsPerMin?: number; // по умолчанию 10
  now?: () => number; // секунды Unix; для тестов
}

const ISSUER = "clerkdesk-api";
const AUDIENCE = "clerkdesk-app";
const enc = new TextEncoder();

export function configFromEnv(): ApiConfig {
  const secret = Deno.env.get("SESSION_JWT_SECRET") ?? "";
  if (secret.length < 32) throw new Error("SESSION_JWT_SECRET must be >= 32 chars");
  return {
    botToken: Deno.env.get("BOT_TOKEN") ?? "",
    jwtSecret: secret,
    allowedOrigins: (Deno.env.get("ALLOWED_ORIGINS") ?? "https://urik2112.github.io")
      .split(",").map((s) => s.trim()).filter(Boolean),
    sessionTtlSec: 8 * 3600,
    initDataMaxAgeSec: 3600,
    adminIds: new Set((Deno.env.get("ADMIN_TELEGRAM_IDS") ?? "").split(",").map((x) => x.trim()).filter((x) => /^\d{1,15}$/.test(x)).map(Number)),
    notify: createNotifier(Deno.env.get("BOT_TOKEN") ?? "", Deno.env.get("APP_URL") ?? "https://urik2112.github.io/clerkdesk-app/"),
    loginReissueMax: 5,
  };
}

async function limit(sql: Sql, key: string, windowSec: number, max: number) {
  const [r] = await sql`select app.rate_limit_hit(${key}::text, ${windowSec}::int, ${max}::int) as ok`;
  if (!r.ok) throw new ApiError(429, "rate_limited", windowSec);
}

export function createApiHandler(sql: Sql, cfg: ApiConfig) {
  const key = enc.encode(cfg.jwtSecret);
  const nowSec = () => (cfg.now ? cfg.now() : Math.floor(Date.now() / 1000));

  async function authenticate(req: Request): Promise<{ owner: number; jti: string }> {
    const h = req.headers.get("authorization") ?? "";
    const m = /^Bearer ([A-Za-z0-9._-]{20,2048})$/.exec(h);
    if (!m) throw new ApiError(401, "session_invalid");
    try {
      const { payload } = await jwtVerify(m[1], key, {
        issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS256"], currentDate: new Date(nowSec() * 1000),
      });
      const sub = String(payload.sub ?? "");
      const jti = String(payload.jti ?? "");
      if (!/^\d{1,15}$/.test(sub) || !UUID_RE.test(jti)) throw new Error("claims");
      const owner = Number(sub);
      const [r] = await sql`select app.session_is_valid(${jti}::uuid, ${owner}::bigint) as ok`;
      if (!r.ok) throw new Error("revoked");
      return { owner, jti };
    } catch {
      throw new ApiError(401, "session_invalid");
    }
  }

  async function state(owner: number) {
    const [r] = await sql`select app.get_state(${owner}::bigint) as s`;
    return { ...r.s, isAdmin: cfg.adminIds.has(owner) };
  }

  async function login(req: Request, ip: string) {
    await limit(sql, `ip:auth:${ip}`, 60, 30);
    const body = await readJsonBody(req);
    const v = await verifyInitData(body.initData, cfg.botToken, { maxAgeSec: cfg.initDataMaxAgeSec, nowSec: nowSec() });
    if (!v.ok) {
      console.warn(JSON.stringify({ evt: "login_rejected", reason: v.reason }));
      throw new ApiError(v.reason === "server_config" ? 500 : 401, v.reason === "server_config" ? "internal" : "invalid_auth");
    }
    // Одноразовая выдача: первый вход фиксирует секрет клиента (случайная строка, созданная страницей).
    // Повтор с тем же initData возможен только с тем же секретом (потерян ответ, перезагрузка) и отзывает прежнюю сессию.
    const secret = body.clientSecret;
    if (typeof secret !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(secret)) throw new ApiError(401, "invalid_auth");
    const digest = await sha256Hex(v.hash);
    const [claim] = await sql`select app.claim_login(${digest}::text, ${await sha256Hex(secret)}::text,
      ${new Date((v.authDate + cfg.initDataMaxAgeSec) * 1000)}::timestamptz, ${cfg.loginReissueMax}::int) as r`;
    if (claim.r === "rejected") {
      console.warn(JSON.stringify({ evt: "login_rejected", reason: "initdata_already_used" }));
      throw new ApiError(401, "reopen_required");
    }
    await limit(sql, `u:login:${v.user.id}`, 60, cfg.userLoginsPerMin ?? 10);
    const u = v.user;
    const [b] = await sql`select app.login_user(${u.id}::bigint, ${u.first_name}::text, ${u.last_name ?? null}::text,
      ${u.username ?? null}::text, ${u.language_code ?? null}::text, ${u.photo_url ?? null}::text) as blocked`;
    if (b.blocked) throw new ApiError(403, "blocked");
    const [s] = await sql`select * from app.create_login_session(${u.id}::bigint, ${cfg.sessionTtlSec}::int, ${digest}::text)`;
    const iat = nowSec();
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(ISSUER).setAudience(AUDIENCE).setSubject(String(u.id)).setJti(s.o_jti)
      .setIssuedAt(iat).setExpirationTime(iat + cfg.sessionTtlSec).sign(key);
    if (Math.floor(Math.random() * 20) === 0) await sql`select app.cd_cleanup()`;
    return jsonResponse({ token, expiresAt: new Date((iat + cfg.sessionTtlSec) * 1000).toISOString(), state: await state(u.id) }, 200);
  }

  const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  const intParam = (v: string | null) => (v !== null && /^\d{1,15}$/.test(v) ? Number(v) : 0);
  const messageBody = async (req: Request) => {
    const b = (await readJsonBody(req)).body;
    if (typeof b !== "string" || b.length > 4000) throw new ApiError(422, "invalid_message");
    return b.normalize("NFC");
  };
  const idemKey = (req: Request) => {
    const k = req.headers.get("idempotency-key");
    if (k === null || !IDEM_RE.test(k)) throw new ApiError(422, "invalid_idempotency_key");
    return k;
  };
  const displayName = async (id: number) => {
    const [u] = await sql`select app.get_state(${id}::bigint) as s`;
    const x = u?.s?.user;
    return x ? `${x.firstName}${x.username ? " @" + x.username : ""}` : String(id);
  };

  // Поддержка (чат пользователя) и админ-центр. Владелец всегда берётся из сессии; админ — из серверной настройки.
  async function supportAdminRoute(req: Request, path: string, method: string, owner: number): Promise<Response> {
    const url = new URL(req.url);
    if (path === "/support") {
      if (method === "GET") {
        const [r] = await sql`select app.support_messages_get(${owner}::bigint, ${intParam(url.searchParams.get("after"))}::bigint, false) as m`;
        return jsonResponse({ messages: r.m }, 200);
      }
      if (method !== "POST") throw new ApiError(405, "method_not_allowed");
      await limit(sql, `u:sup:m:${owner}`, 60, 10);
      await limit(sql, `u:sup:h:${owner}`, 3600, 40);
      const body = await messageBody(req);
      const [r] = await sql`select * from app.support_send(${owner}::bigint, ${owner}::bigint, false, ${body}::text, ${idemKey(req)}::text)`;
      if (r.o_notify && !r.o_duplicate && cfg.adminIds.size > 0) {
        const text = `Новое сообщение в поддержке ClerkDesk\n${await displayName(owner)} (ID ${owner}):\n${body.slice(0, 300)}`;
        await Promise.allSettled([...cfg.adminIds].map((a) => cfg.notify(a, text, true)));
      }
      return jsonResponse({ id: Number(r.o_id), duplicate: r.o_duplicate }, r.o_duplicate ? 200 : 201);
    }

    // ---- админ-центр ----
    const admin = owner;
    if (path === "/admin/overview" && method === "GET") {
      const [r] = await sql`select app.admin_overview() as o`;
      return jsonResponse({ overview: r.o }, 200);
    }
    if (path === "/admin/users" && method === "GET") {
      const q = (url.searchParams.get("q") ?? "").slice(0, 64);
      const [r] = await sql`select app.admin_users(${q}::text, ${intParam(url.searchParams.get("after"))}::bigint, 20::int) as u`;
      return jsonResponse({ ...r.u, adminIds: [...cfg.adminIds] }, 200);
    }
    const blk = /^\/admin\/users\/(\d{1,15})\/block$/.exec(path);
    if (blk && method === "POST") {
      const target = Number(blk[1]);
      const b = await readJsonBody(req);
      if (typeof b.blocked !== "boolean") throw new ApiError(422, "bad_args");
      if (cfg.adminIds.has(target)) throw new ApiError(403, "forbidden"); // администраторов блокировать нельзя
      await sql`select app.admin_set_blocked(${admin}::bigint, ${target}::bigint, ${b.blocked}::boolean)`;
      return jsonResponse({ ok: true }, 200);
    }
    if (path === "/admin/support/threads" && method === "GET") {
      const [r] = await sql`select app.admin_threads(50::int) as t`;
      return jsonResponse({ threads: r.t }, 200);
    }
    const th = /^\/admin\/support\/threads\/(\d{1,15})$/.exec(path);
    if (th) {
      const uid = Number(th[1]);
      if (method === "GET") {
        const [r] = await sql`select app.support_messages_get(${uid}::bigint, ${intParam(url.searchParams.get("after"))}::bigint, true) as m`;
        return jsonResponse({ messages: r.m }, 200);
      }
      if (method === "POST") {
        await limit(sql, `u:sup:adm:${admin}`, 60, 60);
        const body = await messageBody(req);
        const [r] = await sql`select * from app.support_send(${uid}::bigint, ${admin}::bigint, true, ${body}::text, ${idemKey(req)}::text)`;
        if (!r.o_duplicate) {
          await sql`select app.admin_audit_add(${admin}::bigint, 'support_reply', ${uid}::bigint, ${sql.json({ messageId: Number(r.o_id) })}::jsonb)`;
          if (r.o_notify) await cfg.notify(uid, "Поддержка ClerkDesk ответила на ваше сообщение. Откройте приложение, раздел «Поддержка».", true);
        }
        return jsonResponse({ id: Number(r.o_id), duplicate: r.o_duplicate }, r.o_duplicate ? 200 : 201);
      }
      throw new ApiError(405, "method_not_allowed");
    }
    if (path === "/admin/audit" && method === "GET") {
      const before = intParam(url.searchParams.get("before"));
      const [r] = await sql`select app.admin_audit_list(50::int, ${before || null}::bigint) as a`;
      return jsonResponse({ items: r.a }, 200);
    }
    if (path === "/admin/broadcasts" && method === "GET") {
      const [r] = await sql`select app.broadcast_list(10::int) as b`;
      return jsonResponse({ items: r.b }, 200);
    }
    if (path === "/admin/broadcasts" && method === "POST") {
      await limit(sql, `u:bc:create:${admin}`, 3600, 10);
      const b = (await readJsonBody(req)).text;
      if (typeof b !== "string" || b.length > 1500) throw new ApiError(422, "invalid_message");
      const [r] = await sql`select * from app.broadcast_create(${admin}::bigint, ${b.normalize("NFC")}::text)`;
      return jsonResponse({ id: Number(r.o_id), total: r.o_total }, 201);
    }
    const bc = /^\/admin\/broadcasts\/(\d{1,15})\/batch$/.exec(path);
    if (bc && method === "POST") {
      const id = Number(bc[1]);
      const [t] = await sql`select app.broadcast_take_batch(${id}::bigint, 20::int) as t`;
      const ids: number[] = t.t.ids;
      let sent = 0, failed = 0;
      for (const uid of ids) {
        const r = await cfg.notify(uid, t.t.body, true);
        if (r === "ok") sent++; else failed++;
        await sleep(40); // ~25 сообщений/с, ниже лимита Telegram
      }
      const [p] = await sql`select app.broadcast_record(${id}::bigint, ${sent}::int, ${failed}::int) as p`;
      return jsonResponse({ progress: { ...p.p, status: t.t.status === "done" ? "done" : p.p.status } }, 200);
    }
    throw new ApiError(404, "not_found");
  }

  async function route(req: Request, path: string, ip: string): Promise<Response> {
    const method = req.method;
    if (path === "/auth/telegram") {
      if (method !== "POST") throw new ApiError(405, "method_not_allowed");
      return await login(req, ip);
    }
    const { owner, jti } = await authenticate(req);
    const adminRoute = path === "/admin" || path.startsWith("/admin/");
    if (adminRoute && !cfg.adminIds.has(owner)) throw new ApiError(403, "forbidden"); // админ определяется только серверной настройкой
    await limit(sql, `u:req:${owner}`, 60, 120);
    const mutating = method !== "GET";
    if (adminRoute) await limit(sql, `u:adm:${owner}`, 60, 300);
    else if (mutating && path !== "/support") await limit(sql, `u:mut:${owner}`, 60, 30);
    if (path === "/support" || adminRoute) return await supportAdminRoute(req, path, method, owner);

    if (path === "/me" && method === "GET") return jsonResponse({ state: await state(owner) }, 200);

    if (path === "/auth/logout" && method === "POST") {
      await sql`select app.revoke_session(${jti}::uuid, ${owner}::bigint)`;
      return jsonResponse({ ok: true }, 200);
    }

    if (path === "/workspaces" && method === "POST") {
      const body = await readJsonBody(req);
      const name = parseWorkspaceName(body.name);
      if (name === null) throw new ApiError(422, "invalid_name");
      const idem = req.headers.get("idempotency-key");
      if (idem !== null && !IDEM_RE.test(idem)) throw new ApiError(422, "invalid_idempotency_key");
      const [w] = await sql`select id, name from app.create_workspace(${owner}::bigint, ${name}::text, ${idem}::text)`;
      return jsonResponse({ workspaceId: w.id, state: await state(owner) }, 201);
    }

    const ws = /^\/workspaces\/([^/]+)(\/select)?$/.exec(path);
    if (ws) {
      const id = ws[1];
      if (!UUID_RE.test(id)) throw new ApiError(404, "not_found");
      if (ws[2]) {
        if (method !== "POST") throw new ApiError(405, "method_not_allowed");
        await sql`select app.select_workspace(${owner}::bigint, ${id}::uuid)`;
        return jsonResponse({ state: await state(owner) }, 200);
      }
      if (method === "PATCH") {
        const name = parseWorkspaceName((await readJsonBody(req)).name);
        if (name === null) throw new ApiError(422, "invalid_name");
        await sql`select id from app.rename_workspace(${owner}::bigint, ${id}::uuid, ${name}::text)`;
        return jsonResponse({ state: await state(owner) }, 200);
      }
      if (method === "DELETE") {
        await sql`select app.delete_workspace(${owner}::bigint, ${id}::uuid)`;
        return jsonResponse({ state: await state(owner) }, 200);
      }
      throw new ApiError(405, "method_not_allowed");
    }

    if (path === "/preferences" && method === "PUT") {
      const b = await readJsonBody(req);
      const style = b.interfaceStyle ?? null;
      const theme = b.theme ?? null;
      if ((style !== null && typeof style !== "string") || (theme !== null && typeof theme !== "string") || (style === null && theme === null)) {
        throw new ApiError(422, "bad_args");
      }
      await sql`select app.set_preferences(${owner}::bigint, ${style}::text, ${theme}::text)`;
      return jsonResponse({ state: await state(owner) }, 200);
    }

    throw new ApiError(404, "not_found");
  }

  return async function handler(req: Request): Promise<Response> {
    const rid = crypto.randomUUID();
    const origin = req.headers.get("origin");
    const cors = corsHeaders(origin, cfg.allowedOrigins);
    const respond = (r: Response) => {
      for (const [k, v] of Object.entries({ ...cors, "X-Request-Id": rid })) r.headers.set(k, v);
      return r;
    };
    try {
      if (req.method === "OPTIONS") return respond(new Response(null, { status: 204 }));
      if (origin && !cfg.allowedOrigins.includes(origin)) throw new ApiError(403, "origin_not_allowed");
      await ensureLimitedRole(sql);
      const path = new URL(req.url).pathname.replace(/^\/(functions\/v1\/)?api/, "").replace(/\/+$/, "") || "/";
      return respond(await route(req, path, clientIp(req)));
    } catch (e) {
      if (e instanceof ApiError) {
        const extra: Record<string, string> = e.retryAfter ? { "Retry-After": String(e.retryAfter) } : {};
        return respond(jsonResponse({ error: { code: e.code, requestId: rid } }, e.status, extra));
      }
      const mapped = mapSqlError(e);
      if (mapped) return respond(jsonResponse({ error: { code: mapped.code, requestId: rid } }, mapped.status));
      // во внутренних ошибках логируем только тип и код, без сообщений БД, токенов и initData
      console.error(JSON.stringify({ evt: "internal", rid, code: (e as { code?: string })?.code ?? null, name: (e as Error)?.name }));
      return respond(jsonResponse({ error: { code: "internal", requestId: rid } }, 500));
    }
  };
}
