// Минимальные типы Telegram WebApp, которые использует приложение.
interface TgWebApp {
  initData: string;
  initDataUnsafe?: { user?: { language_code?: string } };
  ready(): void;
  expand(): void;
  openTelegramLink?(url: string): void;
  setHeaderColor?(c: string): void;
  setBackgroundColor?(c: string): void;
  disableVerticalSwipes?(): void;
  isVersionAtLeast?(v: string): boolean;
}
declare global {
  interface Window {
    Telegram?: { WebApp?: TgWebApp };
  }
}

export const BOT_URL = "https://t.me/clerkdesk_bot";

export function getTg(): TgWebApp | null {
  return window.Telegram?.WebApp ?? null;
}

/** initData используется только для серверной проверки; initDataUnsafe — лишь для выбора языка интерфейса. */
export function getInitData(): string {
  return getTg()?.initData ?? "";
}

export function telegramLanguage(): string | undefined {
  return getTg()?.initDataUnsafe?.user?.language_code;
}

export function initTelegram(): void {
  const tg = getTg();
  if (!tg) return;
  try { tg.ready(); } catch { /* старый клиент */ }
  try { tg.expand(); } catch { /* ignore */ }
  try { tg.disableVerticalSwipes?.(); } catch { /* ignore */ }
}

export function paintTelegram(bg: string): void {
  const tg = getTg();
  try { tg?.setHeaderColor?.(bg); tg?.setBackgroundColor?.(bg); } catch { /* ignore */ }
}

export function openSupport(): void {
  const tg = getTg();
  if (tg?.openTelegramLink) tg.openTelegramLink(BOT_URL);
  else window.open(BOT_URL, "_blank", "noopener,noreferrer");
}
