export class ApiError extends Error {
  constructor(public status: number, public code: string, public retryAfter?: number) {
    super(code);
  }
}

export const MAX_BODY_BYTES = 16 * 1024;

export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  if (origin && allowed.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Max-Age": "600",
      "Vary": "Origin",
    };
  }
  return { "Vary": "Origin" };
}

export function jsonResponse(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extra,
    },
  });
}

export async function readJsonBody(req: Request): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY_BYTES) throw new ApiError(413, "payload_too_large");
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > MAX_BODY_BYTES) throw new ApiError(413, "payload_too_large");
  if (buf.byteLength === 0) return {};
  try {
    const v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf));
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "invalid_json");
  }
}

export function clientIp(req: Request): string {
  const h = req.headers;
  const ip = h.get("cf-connecting-ip") ?? h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? "unknown";
  return ip.trim().slice(0, 64) || "unknown";
}

// Коды ошибок, которые разрешено вернуть клиенту из SQL-функций (остальное — 500 без деталей).
const SQL_CODES: Record<string, { status: number; codes: string[] }> = {
  CD403: { status: 403, codes: ["forbidden", "blocked"] },
  CD404: { status: 404, codes: ["not_found"] },
  CD409: { status: 409, codes: ["limit_reached", "idempotency_conflict", "broadcast_in_progress"] },
  CD422: { status: 422, codes: ["invalid_name", "invalid_style", "invalid_theme", "invalid_idempotency_key", "bad_args", "invalid_message", "no_recipients"] },
};

export function mapSqlError(e: unknown): ApiError | null {
  const err = e as { code?: string; message?: string };
  const m = err?.code ? SQL_CODES[err.code] : undefined;
  if (m && err.message && m.codes.includes(err.message)) return new ApiError(m.status, err.message);
  return null;
}
