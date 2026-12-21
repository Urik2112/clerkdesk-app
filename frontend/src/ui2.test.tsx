// @vitest-environment jsdom
// UI-тесты вкладок Business, Поддержка и Админ с подменённым API.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";

/* eslint-disable @typescript-eslint/no-explicit-any */
let db: any; let msgs: any[]; let sentKeys: string[]; let copied: string[];
const base = (admin: boolean, business = "unconfirmed") => ({
  user: { telegramId: 1, firstName: "Аня", lastName: null, username: null, languageCode: "ru", photoUrl: null },
  preferences: { interfaceStyle: "glass", theme: "dark", activeWorkspaceId: null }, workspaces: [],
  business: { status: business }, supportUnread: 0, isAdmin: admin,
});
function mock(admin: boolean, business = "unconfirmed") {
  db = base(admin, business); msgs = []; sentKeys = []; copied = [];
  (window as any).Telegram = { WebApp: { initData: "x=1", initDataUnsafe: { user: { language_code: "ru" } }, ready() {}, expand() {} } };
  window.HTMLMediaElement.prototype.play = (() => Promise.resolve()) as any;
  globalThis.fetch = vi.fn(async (url: string, init: any) => {
    const u = new URL(url); const p = u.pathname.replace("/functions/v1/api", ""); const m = init.method;
    const j = (o: any, status = 200) => new Response(JSON.stringify(o), { status });
    if (p === "/auth/telegram") return j({ token: "t", state: db });
    if (p === "/me") return j({ state: db });
    if (p === "/support" && m === "GET") return j({ messages: msgs.filter((x) => x.id > Number(u.searchParams.get("after") ?? 0)) });
    if (p === "/support" && m === "POST") {
      sentKeys.push(init.headers["Idempotency-Key"]);
      msgs.push({ id: msgs.length + 1, fromAdmin: false, body: JSON.parse(init.body).body, createdAt: new Date().toISOString() });
      return j({ id: msgs.length }, 201);
    }
    if (p === "/admin/overview") return j({ overview: { users: 7, blockedUsers: 1, newUsers7d: 3, workspaces: 9, businessConnected: 2, businessDisconnected: 1, supportUnreadThreads: 4 } });
    if (p === "/admin/users") return j({ items: [{ telegramId: 55, firstName: "Пётр", lastName: null, username: "petr", photoUrl: null, blocked: false, createdAt: "", lastSeenAt: new Date().toISOString(), workspaces: 2, business: "connected" }], hasMore: false, adminIds: [1] });
    if (p === "/admin/users/55/block") return j({ ok: true });
    if (p === "/admin/broadcasts") return j({ items: [] });
    return j({ error: { code: "not_found" } }, 404);
  }) as any;
}
beforeEach(() => cleanup());

describe("Business", () => {
  it("пошаговая инструкция как в боте: iPhone → 5 шагов → копирование → проверка", async () => {
    mock(false);
    const u = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (s: string) => { copied.push(s); });
    render(<App />);
    await screen.findByText("Рабочие пространства");
    await u.click(screen.getByText("Business"));
    expect(screen.getByText("Статус не подтверждён")).toBeTruthy();
    expect(screen.getByText("🔗 Подключи Clerk")).toBeTruthy();
    await u.click(screen.getByText("iPhone"));
    expect(screen.getByText("🔗 Шаг 1 из 5 · Мой профиль")).toBeTruthy();
    expect(screen.getByText("Подключение на iPhone")).toBeTruthy();
    for (let i = 0; i < 3; i++) await u.click(screen.getByText("Дальше"));
    expect(screen.getByText("🔗 Шаг 4 из 5 · Имя бота")).toBeTruthy();
    await u.click(screen.getByText("🔄 Скопировать @clerkdesk_bot"));
    expect(copied).toEqual(["@clerkdesk_bot"]);
    await u.click(screen.getByText("Дальше"));
    expect(screen.queryByText("Дальше")).toBeNull();
    await u.click(screen.getByText("🔄 Проверить подключение"));
    await screen.findByText("Подключение не найдено. Проверь шаги и нажми ещё раз.");
    await u.click(screen.getByText("← Назад")); await u.click(screen.getByText("← Назад")); await u.click(screen.getByText("← Назад")); await u.click(screen.getByText("← Назад")); await u.click(screen.getByText("← Назад"));
    await u.click(screen.getByText("Android"));
    expect(screen.getByText("🔗 Шаг 1 из 5 · Аккаунт")).toBeTruthy();
    await u.click(screen.getByText("← Назад"));
    await u.click(screen.getByText("❓ Помощь"));
    expect(screen.getByText(/Бот не реагирует после подключения/)).toBeTruthy();
  });
  it("подтверждённое подключение показывает панель из бота; отключение — своё сообщение", async () => {
    mock(false, "connected"); db.business.confirmedAt = new Date().toISOString(); db.business.rights = { can_reply: true };
    const u = userEvent.setup(); render(<App />);
    await screen.findByText("Рабочие пространства"); await u.click(screen.getByText("Business"));
    expect(screen.getByText("🔗 Clerk подключён")).toBeTruthy();
    expect(screen.getByText("Отвечать на сообщения")).toBeTruthy();
    cleanup(); mock(false, "disconnected"); db.business.confirmedAt = new Date().toISOString();
    render(<App />); await screen.findByText("Рабочие пространства"); await userEvent.setup().click(screen.getByText("Business"));
    expect(screen.getByText("🔗 Clerk отключён")).toBeTruthy();
    expect(screen.getByText("🔗 Подключи Clerk")).toBeTruthy();
  });
});

describe("Поддержка", () => {
  it("отправка сообщения с ключом идемпотентности; сообщение появляется в чате", async () => {
    mock(false);
    const u = userEvent.setup(); render(<App />);
    await screen.findByText("Рабочие пространства");
    await u.click(screen.getAllByText("Поддержка")[0]);
    await screen.findByText("Поддержка ClerkDesk");
    await screen.findByText("Сообщений пока нет. Опишите вопрос или проблему.");
    await u.type(screen.getByLabelText("Сообщение…"), "Не работает бот");
    await u.click(screen.getByText("Отправить"));
    await screen.findByText("Не работает бот");
    expect(sentKeys.length).toBe(1); expect(sentKeys[0]).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
    expect(screen.queryByText("Админ")).toBeNull();
  });
});

describe("Админ-центр", () => {
  it("виден только админу: обзор, пользователи, подтверждение блокировки", async () => {
    mock(true);
    const u = userEvent.setup(); render(<App />);
    await screen.findByText("Рабочие пространства");
    await u.click(screen.getByText("Админ"));
    await screen.findByText("Админ-центр");
    await screen.findByText("Диалогов с новыми сообщениями");
    expect(screen.getByText("7")).toBeTruthy();
    await u.click(screen.getByRole("tab", { name: "Пользователи" }));
    await screen.findByText("Пётр");
    await u.click(screen.getByText("Заблокировать"));
    const dlg = await screen.findByRole("alertdialog");
    await u.click(within(dlg).getByText("Заблокировать"));
    await waitFor(() => expect(screen.getByText("Разблокировать")).toBeTruthy());
    await u.click(screen.getByRole("tab", { name: "Рассылка" }));
    await u.type(screen.getByLabelText("Текст рассылки"), "Привет");
    await u.click(screen.getByText("Отправить рассылку"));
    expect(screen.getByText(/Нажмите ещё раз — отправить/)).toBeTruthy();
  });
});
