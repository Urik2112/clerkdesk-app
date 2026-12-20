import type { Sql } from "./db.ts";
import { ensureLimitedRole } from "./role-guard.ts";
import { ApiError, clientIp, jsonResponse, mapSqlError, MAX_BODY_BYTES } from "./http.ts";
import { hmacSha256, timingSafeEqualHex, toHex } from "./telegram.ts";
import { isPlainObject, sanitizeRights } from "./validate.ts";

export interface BotEventsConfig {
  secret: string;
  maxSkewSec: number;
  now?: () => number;
}

export function botEventsConfigFromEnv(): BotEventsConfig {
  const secret = Deno.env.get("BOT_EVENTS_SECRET") ?? "";
  if (secret.length < 32) throw new Error("BOT_EVENTS_SECRET must be >= 32 chars");
  return { secret, maxSkewSec: 300 };
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);

/** Приём подписанных событий от бота: подпись HMAC-SHA256 над «timestamp.body», окно времени, дедупликация по event_id.
 *  Порядок определяет observed_ms (по Bot API update_id после недельной паузы может быть выбран случайно). */
export function createBotEventsHandler(sql: Sql, cfg: BotEventsConfig) {
  const nowSec = () => (cfg.now ? cfg.now() : Math.floor(Date.now() / 1000));
  return async function handler(req: Request): Promise<Response> {
    const rid = crypto.randomUUID();
    try {
      if (req.method !== "POST") throw new ApiError(405, "method_not_allowed");
      await ensureLimitedRole(sql);
      const [rl] = await sql`select app.rate_limit_hit(${"ip:bot:" + clientIp(req)}::text, 60::int, 300::int) as ok`;
      if (!rl.ok) throw new ApiError(429, "rate_limited", 60);

      const len = Number(req.headers.get("content-length") ?? "0");
      if (len > MAX_BODY_BYTES) throw new ApiError(413, "payload_too_large");
      const buf = new Uint8Array(await req.arrayBuffer());
      if (buf.byteLength > MAX_BODY_BYTES || buf.byteLength === 0) throw new ApiError(413, "payload_too_large");
      const rawBody = new TextDecoder().decode(buf);

      const ts = req.headers.get("x-clerk-timestamp") ?? "";
      const sig = (req.headers.get("x-clerk-signature") ?? "").toLowerCase();
      if (!/^\d{9,12}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) throw new ApiError(401, "invalid_signature");
      if (Math.abs(nowSec() - Number(ts)) > cfg.maxSkewSec) throw new ApiError(401, "invalid_signature");
      const expected = toHex(await hmacSha256(cfg.secret, `${ts}.${rawBody}`));
      if (!timingSafeEqualHex(expected, sig)) throw new ApiError(401, "invalid_signature");

      let ev: unknown;
      try { ev = JSON.parse(rawBody); } catch { throw new ApiError(400, "invalid_json"); }
      if (!isPlainObject(ev) || ev.type !== "business_connection" || !isPlainObject(ev.connection)) {
        throw new ApiError(400, "invalid_event");
      }
      const c = ev.connection;
      const user = isPlainObject(c.user) ? c.user : null;
      const eventId = str(ev.event_id, 200);
      const observedMs = int(ev.observed_ms); // время наблюдения состояния ботом; update_id для порядка не используется
      const connId = str(c.id, 200);
      const userId = user ? int(user.id) : null;
      const chatId = int(c.user_chat_id);
      const date = int(c.date);
      const rights = sanitizeRights(c.rights ?? {});
      if (!eventId || !observedMs || !connId || !userId || !chatId || !date || typeof c.is_enabled !== "boolean" || !rights || !user) {
        throw new ApiError(400, "invalid_event");
      }
      const first = str(user.first_name, 256) ?? "";
      const last = str(user.last_name, 256);
      const uname = str(user.username, 64);
      const [r] = await sql`select app.apply_business_event(${eventId}::text, ${observedMs}::bigint, ${connId}::text,
        ${userId}::bigint, ${first}::text, ${last}::text, ${uname}::text, ${chatId}::bigint, ${date}::bigint,
        ${c.is_enabled}::boolean, ${sql.json(rights)}::jsonb) as result`;
      return jsonResponse({ result: r.result }, 200);
    } catch (e) {
      if (e instanceof ApiError) {
        return jsonResponse({ error: { code: e.code, requestId: rid } }, e.status, e.retryAfter ? { "Retry-After": String(e.retryAfter) } : {});
      }
      const mapped = mapSqlError(e);
      if (mapped) return jsonResponse({ error: { code: mapped.code, requestId: rid } }, mapped.status);
      console.error(JSON.stringify({ evt: "bot_events_internal", rid, code: (e as { code?: string })?.code ?? null }));
      return jsonResponse({ error: { code: "internal", requestId: rid } }, 500);
    }
  };
}
