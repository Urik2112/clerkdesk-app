import { jwtVerify, SignJWT } from "npm:jose@5.9.6";
import type { Sql } from "./db.ts";
import { ApiError, clientIp, corsHeaders, jsonResponse, mapSqlError, readJsonBody } from "./http.ts";
import { ensureLimitedRole } from "./role-guard.ts";
import { sha256Hex, verifyInitData } from "./telegram.ts";
import { IDEM_RE, parseWorkspaceName, UUID_RE } from "./validate.ts";

export interface ApiConfig {
  botToken: string;
  jwtSecret: string;
  allowedOrigins: string[];
  sessionTtlSec: number;
  initDataMaxAgeSec: number;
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
    return r.s;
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
      ${u.username ?? null}::text, ${u.language_code ?? null}::text) as blocked`;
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

  async function route(req: Request, path: string, ip: string): Promise<Response> {
    const method = req.method;
    if (path === "/auth/telegram") {
      if (method !== "POST") throw new ApiError(405, "method_not_allowed");
      return await login(req, ip);
    }
    const { owner, jti } = await authenticate(req);
    await limit(sql, `u:req:${owner}`, 60, 120);
    const mutating = method !== "GET";
    if (mutating) await limit(sql, `u:mut:${owner}`, 60, 30);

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
