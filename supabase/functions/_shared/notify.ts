// Отправка сообщений через Telegram Bot API (уведомления о поддержке и рассылка). Токен нигде не логируется.
export type SendResult = "ok" | "blocked" | "failed";
export type Notifier = (chatId: number, text: string, withButton?: boolean) => Promise<SendResult>;

export function createNotifier(botToken: string, appUrl: string, fetchFn: typeof fetch = fetch): Notifier {
  async function once(chatId: number, text: string, withButton: boolean): Promise<{ r: SendResult; retryAfter?: number }> {
    try {
      const res = await fetchFn(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          chat_id: chatId,
          text: text.slice(0, 4000),
          link_preview_options: { is_disabled: true },
          ...(withButton ? { reply_markup: { inline_keyboard: [[{ text: "Открыть ClerkDesk", web_app: { url: appUrl } }]] } } : {}),
        }),
      });
      if (res.ok) { await res.body?.cancel(); return { r: "ok" }; }
      let retryAfter: number | undefined;
      try { retryAfter = (await res.json())?.parameters?.retry_after; } catch { /* нет тела */ }
      console.warn(JSON.stringify({ evt: "telegram_send_failed", status: res.status }));
      return { r: res.status === 403 || res.status === 400 ? "blocked" : "failed", retryAfter };
    } catch (e) {
      console.warn(JSON.stringify({ evt: "telegram_send_error", name: (e as Error)?.name }));
      return { r: "failed" };
    }
  }
  return async (chatId, text, withButton = true) => {
    let a = await once(chatId, text, withButton);
    if (a.r === "failed" && typeof a.retryAfter === "number" && a.retryAfter <= 3) {
      await new Promise((ok) => setTimeout(ok, a.retryAfter! * 1000 + 100));
      a = await once(chatId, text, withButton);
    }
    return a.r;
  };
}
