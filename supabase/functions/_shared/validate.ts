// Проверка форматов входных данных.
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const IDEM_RE = /^[A-Za-z0-9_-]{8,80}$/;

/** Имя пространства: строка, NFC, обрезка пробелов, 1–60 символов, без управляющих символов. */
export function parseWorkspaceName(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 400) return null;
  const n = v.normalize("NFC").trim();
  if (n.length < 1 || [...n].length > 60) return null;
  // deno-lint-ignore no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(n)) return null;
  return n;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Права Business: объект из ≤32 пар «имя → boolean». */
export function sanitizeRights(v: unknown): Record<string, boolean> | null {
  if (!isPlainObject(v)) return null;
  const out: Record<string, boolean> = {};
  const keys = Object.keys(v);
  if (keys.length > 32) return null;
  for (const k of keys) {
    if (!/^[a-z0-9_]{1,64}$/.test(k) || typeof v[k] !== "boolean") return null;
    out[k] = v[k] as boolean;
  }
  return out;
}
