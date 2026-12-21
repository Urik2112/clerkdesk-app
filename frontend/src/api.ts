import type { AdminUser, AppState, AuditItem, BroadcastInfo, ChatMessage, InterfaceStyle, Overview, Theme, Thread } from "./types";

// Публичный адрес API (не секрет). Можно переопределить переменной VITE_API_URL при сборке.
// Пустая переменная (репозиторная vars.VITE_API_URL не задана) тоже даёт значение по умолчанию.
const API_URL: string =
  ((import.meta.env.VITE_API_URL as string | undefined) ?? "").trim().replace(/\/+$/, "") ||
  "https://yxexqrreoxjrxvsfzpxv.supabase.co/functions/v1/api";

export class ApiFail extends Error {
  constructor(public code: string, public status: number) {
    super(code);
  }
}

// Токен сессии хранится только в памяти страницы (не в localStorage).
let token: string | null = null;
let reauth: (() => Promise<void>) | null = null;
export function setReauth(fn: () => Promise<void>) { reauth = fn; }

async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const h: Record<string, string> = { ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (token) h["Authorization"] = `Bearer ${token}`;
    const res = await fetch(API_URL + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal });
    let json: { error?: { code?: string } } & Record<string, unknown> = {};
    try { json = await res.json(); } catch { /* пустой ответ */ }
    if (!res.ok) throw new ApiFail(json.error?.code ?? "internal", res.status);
    return json;
  } catch (e) {
    if (e instanceof ApiFail) throw e;
    throw new ApiFail("network", 0);
  } finally {
    clearTimeout(timer);
  }
}

async function req(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
  try {
    return await raw(method, path, body, headers);
  } catch (e) {
    if (e instanceof ApiFail && e.status === 401 && e.code === "session_invalid" && reauth) {
      await reauth(); // один повторный вход по initData, затем повтор запроса
      return await raw(method, path, body, headers);
    }
    throw e;
  }
}

/** Секрет клиента: случайная строка, привязывающая выданную по initData сессию к этой странице.
 *  Хранится в sessionStorage (переживает перезагрузку страницы, но не новое открытие Mini App). Сервер выдаёт сессию по
 *  одному initData один раз; повтор (потерян ответ, перезагрузка) возможен только с тем же секретом. */
function clientSecretFor(initData: string): string {
  let h = 5381;
  for (let i = 0; i < initData.length; i++) h = ((h << 5) + h + initData.charCodeAt(i)) | 0;
  const key = `cd:ls:${initData.length}:${(h >>> 0).toString(36)}`;
  try {
    const v = sessionStorage.getItem(key);
    if (v && /^[A-Za-z0-9_-]{32,128}$/.test(v)) return v;
  } catch { /* хранилище недоступно */ }
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const v = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  try { sessionStorage.setItem(key, v); } catch { /* ignore */ }
  return v;
}

export async function loginTelegram(initData: string): Promise<AppState> {
  token = null;
  const r = await raw("POST", "/auth/telegram", { initData, clientSecret: clientSecretFor(initData) });
  token = r.token as string;
  return r.state as AppState;
}

export const getMe = async () => (await req("GET", "/me")).state as AppState;
export const createWorkspace = async (name: string, idem: string) =>
  (await req("POST", "/workspaces", { name }, { "Idempotency-Key": idem })).state as AppState;
export const renameWorkspace = async (id: string, name: string) =>
  (await req("PATCH", `/workspaces/${id}`, { name })).state as AppState;
export const deleteWorkspace = async (id: string) => (await req("DELETE", `/workspaces/${id}`)).state as AppState;
export const selectWorkspace = async (id: string) => (await req("POST", `/workspaces/${id}/select`)).state as AppState;
export const setPreferences = async (p: { interfaceStyle?: InterfaceStyle; theme?: Theme }) =>
  (await req("PUT", "/preferences", p)).state as AppState;

/* ---------- поддержка ---------- */
export const getSupport = async (after = 0) => (await req("GET", `/support?after=${after}`)).messages as ChatMessage[];
export const sendSupport = async (body: string, key: string) => { await req("POST", "/support", { body }, { "Idempotency-Key": key }); };

/* ---------- админ-центр ---------- */
export const adminOverview = async () => (await req("GET", "/admin/overview")).overview as Overview;
export const adminUsers = async (q: string, after = 0) =>
  (await req("GET", `/admin/users?q=${encodeURIComponent(q)}&after=${after}`)) as unknown as { items: AdminUser[]; hasMore: boolean; adminIds: number[] };
export const adminBlock = async (id: number, blocked: boolean) => { await req("POST", `/admin/users/${id}/block`, { blocked }); };
export const adminThreads = async () => (await req("GET", "/admin/support/threads")).threads as Thread[];
export const adminThread = async (id: number, after = 0) => (await req("GET", `/admin/support/threads/${id}?after=${after}`)).messages as ChatMessage[];
export const adminReply = async (id: number, body: string, key: string) => { await req("POST", `/admin/support/threads/${id}`, { body }, { "Idempotency-Key": key }); };
export const adminAudit = async (before = 0) => (await req("GET", `/admin/audit${before ? `?before=${before}` : ""}`)).items as AuditItem[];
export const adminBroadcasts = async () => (await req("GET", "/admin/broadcasts")).items as BroadcastInfo[];
export const adminBroadcastCreate = async (text: string) => (await req("POST", "/admin/broadcasts", { text })) as unknown as { id: number; total: number };
export const adminBroadcastBatch = async (id: number) =>
  (await req("POST", `/admin/broadcasts/${id}/batch`)).progress as { id: number; total: number; sent: number; failed: number; status: "sending" | "done" };
