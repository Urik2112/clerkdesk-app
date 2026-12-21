// Инструкция подключения — тексты и шаги идентичны инструкции в боте (bot.py: OB_STEPS, ob_home, OB_HELP, ob_connected, ob_disconnected).
// Для английского интерфейса дан перевод тех же текстов. Теги <b> и <code> отображаются компонентом Rich (без innerHTML).
import type { Lang } from "./i18n";

export const BOT_USER = "@clerkdesk_bot";
export type Platform = "ios" | "android";

interface Step { title: string; quote: string; copy: boolean }
interface Pack {
  homeTitle: string; homeSub: string; homeQuote: string; homeAsk: string;
  platforms: Record<Platform, { label: string; steps: Step[] }>;
  stepOf: (i: number, n: number, title: string) => string;
  onPlatform: (name: string) => string;
  copyBtn: string; copied: string; next: string; back: string; check: string; notFound: string; helpBtn: string;
  helpTitle: string; helpIntro: string; helpItems: string[]; helpFoot: string[];
  connectedTitle: string; connectedSub: string; connectedQuote: string; connectedFoot: string;
  disconnectedTitle: string; disconnectedSub: string; disconnectedQuote: string;
}

const ru: Pack = {
  homeTitle: "🔗 Подключи Clerk",
  homeSub: "Меньше минуты — и бот работает во всех личных чатах",
  homeQuote: "Clerk подключается через официальную «Автоматизацию чатов» Telegram: пароль и коды он не видит, а отключить можно в любой момент",
  homeAsk: "С какого устройства подключаешь?",
  platforms: {
    ios: { label: "iPhone", steps: [
      { title: "Мой профиль", quote: "Открой <b>Настройки</b> — вкладка внизу справа — и нажми «Мой профиль»", copy: false },
      { title: "Изм.", quote: "Нажми «Изм.» в правом верхнем углу", copy: false },
      { title: "Автоматизация чатов", quote: "Пролистай вниз и нажми «Автоматизация чатов»", copy: false },
      { title: "Имя бота", quote: `Нажми на поле «Ссылка или @имя бота» и вставь <code>${BOT_USER}</code> — скопировать можно кнопкой ниже`, copy: true },
      { title: "Добавить", quote: `Нажми «Добавить» у <b>Clerk</b> ${BOT_USER}. Оставь «Все личные чаты, кроме…» — так бот будет работать во всех переписках`, copy: false },
    ] },
    android: { label: "Android", steps: [
      { title: "Аккаунт", quote: "Открой <b>Настройки</b> — вкладка внизу — и нажми «Аккаунт»", copy: false },
      { title: "Автоматизация чатов", quote: "Пролистай вниз и нажми «Автоматизация чатов»", copy: false },
      { title: "Имя бота", quote: `Нажми на поле «Ссылка или @имя бота» и вставь <code>${BOT_USER}</code> — скопировать можно кнопкой ниже`, copy: true },
      { title: "Добавить", quote: `Нажми «Добавить» у <b>Clerk</b> ${BOT_USER} — он первый в списке, с нашей аватаркой. Похожие боты ниже — не мы, их не добавляй`, copy: false },
      { title: "Сохранить", quote: "Проверь, что выбрано «Все личные чаты, кроме…», и нажми галочку ✓ в правом верхнем углу", copy: false },
    ] },
  },
  stepOf: (i, n, t) => `🔗 Шаг ${i} из ${n} · ${t}`,
  onPlatform: (n) => `Подключение на ${n}`,
  copyBtn: `🔄 Скопировать ${BOT_USER}`, copied: "Скопировано", next: "Дальше", back: "← Назад",
  check: "🔄 Проверить подключение", notFound: "Подключение не найдено. Проверь шаги и нажми ещё раз.", helpBtn: "❓ Помощь",
  helpTitle: "❓ Помощь", helpIntro: "Бот не реагирует после подключения. Проверь:",
  helpItems: [
    `В «Автоматизации чатов» добавлен <b>Clerk</b> ${BOT_USER} (iPhone: Настройки → Мой профиль → Изм.; Android: Настройки → Аккаунт).`,
    "Выбрано «Все личные чаты, кроме…».",
    "В «Разрешения для бота» включены все права на сообщения.",
    "Удали бота из автоматизации и добавь заново.",
  ],
  helpFoot: ["Проверка прав: /status", "Команды пишутся в личном чате с собеседником, не в чате с ботом."],
  connectedTitle: "🔗 Clerk подключён", connectedSub: "Теперь бот работает во всех личных чатах",
  connectedQuote: "Напиши <code>.help</code> в любой переписке — там все команды",
  connectedFoot: "Если в каком-то чате бот молчит, открой «Автоматизацию чатов» и проверь, что выбрано «Все личные чаты, кроме…»",
  disconnectedTitle: "🔗 Clerk отключён", disconnectedSub: "Команды и уведомления об удалённых и изменённых сообщениях в чатах пока не работают",
  disconnectedQuote: "Все настройки, шаблоны и правила сохранены — подключи бота снова, и всё вернётся",
};

const en: Pack = {
  homeTitle: "🔗 Connect Clerk",
  homeSub: "Under a minute — and the bot works in all your private chats",
  homeQuote: "Clerk connects through Telegram's official “Chat Automation”: it never sees your password or codes, and you can disconnect at any time",
  homeAsk: "Which device are you connecting from?",
  platforms: {
    ios: { label: "iPhone", steps: [
      { title: "My Profile", quote: "Open <b>Settings</b> — the tab at the bottom right — and tap “My Profile”", copy: false },
      { title: "Edit", quote: "Tap “Edit” in the top right corner", copy: false },
      { title: "Chat Automation", quote: "Scroll down and tap “Chat Automation”", copy: false },
      { title: "Bot name", quote: `Tap the “Link or @bot name” field and paste <code>${BOT_USER}</code> — you can copy it with the button below`, copy: true },
      { title: "Add", quote: `Tap “Add” next to <b>Clerk</b> ${BOT_USER}. Keep “All private chats except…” — then the bot works in all conversations`, copy: false },
    ] },
    android: { label: "Android", steps: [
      { title: "Account", quote: "Open <b>Settings</b> — the tab at the bottom — and tap “Account”", copy: false },
      { title: "Chat Automation", quote: "Scroll down and tap “Chat Automation”", copy: false },
      { title: "Bot name", quote: `Tap the “Link or @bot name” field and paste <code>${BOT_USER}</code> — you can copy it with the button below`, copy: true },
      { title: "Add", quote: `Tap “Add” next to <b>Clerk</b> ${BOT_USER} — it is first in the list, with our avatar. Similar bots below are not us, do not add them`, copy: false },
      { title: "Save", quote: "Make sure “All private chats except…” is selected and tap the ✓ in the top right corner", copy: false },
    ] },
  },
  stepOf: (i, n, t) => `🔗 Step ${i} of ${n} · ${t}`,
  onPlatform: (n) => `Connecting on ${n}`,
  copyBtn: `🔄 Copy ${BOT_USER}`, copied: "Copied", next: "Next", back: "← Back",
  check: "🔄 Check connection", notFound: "Connection not found. Check the steps and tap again.", helpBtn: "❓ Help",
  helpTitle: "❓ Help", helpIntro: "The bot does not respond after connecting. Check:",
  helpItems: [
    `<b>Clerk</b> ${BOT_USER} is added in “Chat Automation” (iPhone: Settings → My Profile → Edit; Android: Settings → Account).`,
    "“All private chats except…” is selected.",
    "All message permissions are enabled in “Bot permissions”.",
    "Remove the bot from the automation and add it again.",
  ],
  helpFoot: ["Check permissions: /status", "Commands are written in a private chat with the other person, not in the chat with the bot."],
  connectedTitle: "🔗 Clerk is connected", connectedSub: "The bot now works in all your private chats",
  connectedQuote: "Type <code>.help</code> in any conversation — all commands are there",
  connectedFoot: "If the bot is silent in some chat, open “Chat Automation” and check that “All private chats except…” is selected",
  disconnectedTitle: "🔗 Clerk is disconnected", disconnectedSub: "Commands and notifications about deleted and edited messages in chats are not working for now",
  disconnectedQuote: "All settings, templates and rules are saved — connect the bot again and everything returns",
};

export const OB: Record<Lang, Pack> = { ru, en };
export const mediaFile = (plat: Platform, i: number) => `onboarding/${plat}_${i + 1}.mp4`;
