import { getSupport, sendSupport } from "./api";
import { Chat } from "./chat";
import type { Lang, T } from "./i18n";

/** Чат пользователя с поддержкой ClerkDesk внутри Mini App. Опрос раз в 5 с; ответ дополнительно приходит уведомлением бота. */
export function SupportScreen({ t, lang, onRead }: { t: T; lang: Lang; onRead: () => void }) {
  return (
    <main className="page chat-page">
      <h1>{t("supportTitle")}</h1>
      <p className="muted small">{t("supportSub")}</p>
      <Chat t={t} lang={lang} side="user" peer={null} load={getSupport} send={sendSupport} emptyText={t("supportEmpty")} onActivity={onRead} />
    </main>
  );
}
