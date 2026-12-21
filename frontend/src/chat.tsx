import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFail } from "./api";
import { Avatar } from "./components";
import { errorText, type Lang, type T } from "./i18n";
import type { ChatMessage, PersonLite } from "./types";

const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : "k" + Math.random().toString(36).slice(2) + Date.now().toString(36);

interface Pending { key: string; body: string; failed: boolean }

interface ChatProps {
  t: T;
  lang: Lang;
  side: "user" | "admin"; // чьи сообщения справа
  peer: (PersonLite & { id: number }) | null; // собеседник (для админа — пользователь)
  load: (after: number) => Promise<ChatMessage[]>;
  send: (body: string, key: string) => Promise<void>;
  emptyText: string;
  onActivity?: () => void;
}

/** Чат без разделителей по датам: у сообщений только время. Новые сообщения подтягиваются опросом раз в 5 секунд. */
export function Chat({ t, lang, side, peer, load, send, emptyText, onActivity }: ChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastId = useRef(0);
  const stick = useRef(true);
  const keyRef = useRef(newKey());
  const busy = useRef(false);

  const poll = useCallback(async () => {
    try {
      const fresh = await load(lastId.current);
      if (fresh.length) {
        lastId.current = Math.max(lastId.current, ...fresh.map((m) => m.id));
        setMessages((old) => {
          const have = new Set(old.map((m) => m.id));
          return [...old, ...fresh.filter((m) => !have.has(m.id))];
        });
        onActivity?.();
      }
      setLoaded(true);
    } catch (e) {
      setLoaded(true);
      if (e instanceof ApiFail && e.code !== "network") setErr(errorText(t, e.code));
    }
  }, [load, onActivity, t]);

  useEffect(() => {
    void poll();
    const id = window.setInterval(() => { if (document.visibilityState === "visible") void poll(); }, 5000);
    return () => window.clearInterval(id);
  }, [poll]);

  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, pending]);

  const submit = async () => {
    const body = (pending?.failed ? pending.body : text).trim();
    if (!body || busy.current) return;
    busy.current = true; setErr(null);
    setPending({ key: keyRef.current, body, failed: false });
    stick.current = true;
    try {
      await send(body, keyRef.current);
      keyRef.current = newKey();
      setText(""); setPending(null);
      await poll();
    } catch (e) {
      setPending({ key: keyRef.current, body, failed: true });
      setErr(errorText(t, e instanceof ApiFail ? e.code : "internal"));
    } finally { busy.current = false; }
  };

  const fmt = (iso: string) => new Date(iso).toLocaleTimeString(lang === "ru" ? "ru-RU" : "en-GB", { hour: "2-digit", minute: "2-digit" });
  const mineFlag = side === "admin";

  return (
    <div className="chat">
      <div className="chat-list" ref={listRef} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {loaded && messages.length === 0 && !pending && <p className="muted center-text">{emptyText}</p>}
        {messages.map((m) => {
          const own = m.fromAdmin === mineFlag;
          return (
            <div key={m.id} className={`msg ${own ? "own" : "other"}`}>
              {!own && (side === "user"
                ? <span className="avatar fallback support-av" aria-hidden="true">C</span>
                : <Avatar person={peer} id={peer?.id ?? 0} size={30} />)}
              <div className="bubble">
                {!own && side === "user" && <span className="who">{t("supportAuthor")}</span>}
                <span className="body">{m.body}</span>
                <time dateTime={m.createdAt}>{fmt(m.createdAt)}</time>
              </div>
            </div>
          );
        })}
        {pending && (
          <div className="msg own">
            <div className={`bubble ${pending.failed ? "failed" : "sending"}`}>
              <span className="body">{pending.body}</span>
              <time>{pending.failed ? t("msgFailed") : t("msgPending")}</time>
            </div>
          </div>
        )}
      </div>
      <p className="error" role="alert">{err}</p>
      <div className="composer">
        <textarea
          rows={1} value={pending?.failed ? pending.body : text} maxLength={2000} placeholder={t("supportPlaceholder")} aria-label={t("supportPlaceholder")}
          onChange={(e) => { setText(e.target.value); if (pending?.failed) setPending(null); e.target.style.height = "auto"; e.target.style.height = Math.min(e.target.scrollHeight, 120) + "px"; }}
          onFocus={() => { stick.current = true; setTimeout(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, 300); }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !("ontouchstart" in window)) { e.preventDefault(); void submit(); } }}
        />
        <button type="button" className="btn primary" onClick={() => void submit()} disabled={(pending !== null && !pending.failed) || (!text.trim() && !pending?.failed)}>
          {t("send")}
        </button>
      </div>
      {text.length > 1800 && <small className="muted counter">{text.length}/2000</small>}
    </div>
  );
}
