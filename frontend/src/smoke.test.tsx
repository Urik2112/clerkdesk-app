// @vitest-environment jsdom
// Дымовой UI-тест с подменённым API: вход → выбор дизайна → создание → удаление с подтверждением → Business.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";

let db: any; // eslint-disable-line
const mkState = () => ({ user: { telegramId: 1, firstName: "A", lastName: null, username: null, languageCode: "ru" },
  preferences: { interfaceStyle: null, theme: "dark", activeWorkspaceId: null }, workspaces: [], business: { status: "unconfirmed" } });
beforeEach(() => {
  cleanup(); db = mkState();
  (window as any).Telegram = { WebApp: { initData: "x=1", initDataUnsafe: { user: { language_code: "ru" } }, ready() {}, expand() {} } };
  globalThis.fetch = vi.fn(async (url: string, init: any) => {
    const p = new URL(url).pathname.replace("/functions/v1/api", ""); const m = init.method;
    const body = init.body ? JSON.parse(init.body) : {};
    let status = 200; let extra: any = {};
    if (p === "/auth/telegram") { extra = { token: "t" }; (globalThis as any).__secrets = [...((globalThis as any).__secrets ?? []), body.clientSecret]; }
    else if (p === "/preferences") Object.assign(db.preferences, body);
    else if (p === "/workspaces" && m === "POST") { db.workspaces.push({ id: "11111111-1111-1111-1111-111111111111", name: body.name, automationsPaused: false, createdAt: "" }); db.preferences.activeWorkspaceId = db.workspaces[0].id; status = 201; }
    else if (m === "DELETE") { db.workspaces = []; db.preferences.activeWorkspaceId = null; }
    return new Response(JSON.stringify({ ...extra, state: structuredClone(db) }), { status });
  }) as any;
});
describe("smoke", () => {
  it("login → выбор дизайна → создание → удаление с подтверждением → Business", async () => {
    const u = userEvent.setup();
    render(<App />);
    await screen.findByText("Выберите оформление");
    expect((globalThis as any).__secrets.at(-1)).toMatch(/^[0-9a-f]{48}$/);
    await u.click(screen.getByText("ClerkDesk Dashboard").closest("button")!);
    await screen.findByText("Рабочие пространства");
    expect(document.documentElement.dataset.style).toBe("dashboard");
    expect(screen.getByText("Пока нет рабочих пространств")).toBeTruthy();
    await u.click(screen.getByText("+ Создать пространство"));
    const dlg = await screen.findByRole("dialog");
    await u.type(screen.getByLabelText(/Название/), "Магазин");
    await u.click(screen.getByText("Создать", { selector: "button[type=submit]" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getAllByText("Магазин").length).toBeGreaterThan(0);
    await u.click(screen.getByText("Удалить"));
    const alert = await screen.findByRole("alertdialog");
    expect(alert.textContent).toContain("«Магазин»");
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await u.click(screen.getByText("Удалить"));
    await u.click(await screen.findByText("Удалить", { selector: ".btn.danger" }));
    await screen.findByText("Пока нет рабочих пространств");
    await u.click(screen.getByText("Business"));
    expect(screen.getByText("Статус не подтверждён")).toBeTruthy();
  });
  it("вне Telegram показывает переход в Telegram", async () => {
    (window as any).Telegram = undefined;
    render(<App />);
    const a = await screen.findByText(/Open @clerkdesk_bot|Открыть @clerkdesk_bot/);
    expect(a.getAttribute("href")).toBe("https://t.me/clerkdesk_bot");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
