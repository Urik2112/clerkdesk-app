// Проверка Telegram Mini App initData. Без внешних зависимостей (только Web Crypto) — одинаково работает в Deno и Node.
// Алгоритм по документации Telegram: secret = HMAC_SHA256(key="WebAppData", msg=BOT_TOKEN);
// hash = HMAC_SHA256(key=secret, msg=data_check_string), где data_check_string — все поля кроме hash,
// отсортированные по имени, в виде key=value через \n. Срок auth_date документацией не задан — задаём сами.

export interface TgUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  photo_url?: string;
}

export type VerifyResult =
  | { ok: true; user: TgUser; authDate: number; hash: string }
  | { ok: false; reason: string };

const enc = new TextEncoder();
const MAX_INIT_DATA_LEN = 8192;
const MAX_PARAMS = 30;

export function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

export async function hmacSha256(key: Uint8Array | string, msg: string): Promise<Uint8Array> {
  const raw = typeof key === "string" ? enc.encode(key) : key;
  const k = await crypto.subtle.importKey("raw", raw as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}

export async function sha256Hex(msg: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(msg))));
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function cap(v: unknown, max: number): string | undefined {
  return typeof v === "string" && v.length <= max ? v : undefined;
}

export async function verifyInitData(
  raw: unknown,
  botToken: string,
  opts: { maxAgeSec: number; nowSec: number },
): Promise<VerifyResult> {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_INIT_DATA_LEN) {
    return { ok: false, reason: "format" };
  }
  if (!botToken) return { ok: false, reason: "server_config" };

  const fields = new Map<string, string>();
  let count = 0;
  for (const [k, v] of new URLSearchParams(raw)) {
    if (++count > MAX_PARAMS || fields.has(k)) return { ok: false, reason: "duplicate_or_too_many" };
    fields.set(k, v);
  }
  const hash = fields.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: "hash_format" };
  fields.delete("hash");

  const dataCheckString = [...fields.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = await hmacSha256("WebAppData", botToken);
  const expected = toHex(await hmacSha256(secret, dataCheckString));
  if (!timingSafeEqualHex(expected, hash)) return { ok: false, reason: "bad_signature" };

  const ad = fields.get("auth_date");
  if (!ad || !/^\d{1,12}$/.test(ad)) return { ok: false, reason: "auth_date" };
  const authDate = Number(ad);
  if (opts.nowSec - authDate > opts.maxAgeSec) return { ok: false, reason: "expired" };
  if (authDate - opts.nowSec > 60) return { ok: false, reason: "from_future" };

  const userRaw = fields.get("user");
  if (!userRaw || userRaw.length > 2048) return { ok: false, reason: "no_user" };
  let u: Record<string, unknown>;
  try {
    const parsed = JSON.parse(userRaw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
    u = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "user_json" };
  }
  const id = u.id;
  const first = cap(u.first_name, 256);
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || first === undefined) {
    return { ok: false, reason: "user_fields" };
  }
  return {
    ok: true,
    authDate,
    hash,
    user: {
      id,
      first_name: first,
      last_name: cap(u.last_name, 256),
      username: cap(u.username, 64),
      language_code: cap(u.language_code, 16),
      photo_url: cap(u.photo_url, 256),
    },
  };
}
