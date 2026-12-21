import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import { Chat } from "./chat";
import { Avatar, Modal } from "./components";
import { errorText, type Lang, type T } from "./i18n";
import type { AdminUser, AuditItem, BroadcastInfo, Overview, PersonLite, Thread } from "./types";

type Section = "overview" | "users" | "support" | "broadcast" | "audit";
const fullName = (p: PersonLite) => [p.firstName, p.lastName].filter(Boolean).join(" ");
const errCode = (e: unknown) => (e instanceof api.ApiFail ? e.code : "internal");

function useDate(lang: Lang) {
  return (iso: string) => new Date(iso).toLocaleString(lang === "ru" ? "ru-RU" : "en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function AdminScreen({ t, lang, onSupportRead }: { t: T; lang: Lang; onSupportRead: () => void }) {
  const [section, setSection] = useState<Section>("overview");
  const tabs: [Section, "admOverview" | "admUsers" | "admSupport" | "admBroadcast" | "admAudit"][] = [
    ["overview", "admOverview"], ["users", "admUsers"], ["support", "admSupport"], ["broadcast", "admBroadcast"], ["audit", "admAudit"],
  ];
  return (
    <main className="page">
      <h1>{t("admTitle")}</h1>
      <div className="chips" role="tablist" aria-label={t("admTitle")}>
        {tabs.map(([id, k]) => (
          <button key={id} type="button" role="tab" aria-selected={section === id} className={`chip ${section === id ? "on" : ""}`} onClick={() => setSection(id)}>{t(k)}</button>
        ))}
      </div>
      {section === "overview" && <Overview_ t={t} />}
      {section === "users" && <Users t={t} lang={lang} />}
      {section === "support" && <SupportInbox t={t} lang={lang} onRead={onSupportRead} />}
      {section === "broadcast" && <Broadcast t={t} lang={lang} />}
      {section === "audit" && <Audit t={t} lang={lang} />}
    </main>
  );
}

function Overview_({ t }: { t: T }) {
  const [o, setO] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { setErr(null); api.adminOverview().then(setO).catch((e) => setErr(errorText(t, errCode(e)))); }, [t]);
  useEffect(load, [load]);
  if (err) return <p className="error" role="alert">{err} <button className="btn small" onClick={load}>{t("retry")}</button></p>;
  if (!o) return <p className="muted">{t("loading")}</p>;
  const cells: [string, number][] = [
    [t("admStatUsers"), o.users], [t("admStatNew"), o.newUsers7d], [t("admStatBlocked"), o.blockedUsers], [t("admStatWorkspaces"), o.workspaces],
    [t("admStatBizOn"), o.businessConnected], [t("admStatBizOff"), o.businessDisconnected], [t("admStatSupport"), o.supportUnreadThreads],
  ];
  return (
    <div className="stats">
      {cells.map(([k, v]) => <div key={k} className="card stat"><strong>{v}</strong><span className="muted">{k}</span></div>)}
    </div>
  );
}

function Users({ t, lang }: { t: T; lang: Lang }) {
  const date = useDate(lang);
  const [q, setQ] = useState("");
  const [items, setItems] = useState<AdminUser[]>([]);
  const [more, setMore] = useState(false);
  const [admins, setAdmins] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<AdminUser | null>(null);
  const seq = useRef(0);

  const load = useCallback(async (query: string, after = 0) => {
    const my = ++seq.current;
    setBusy(true); setErr(null);
    try {
      const r = await api.adminUsers(query, after);
      if (my !== seq.current) return;
      setItems((old) => (after ? [...old, ...r.items] : r.items));
      setMore(r.hasMore); setAdmins(r.adminIds);
    } catch (e) { if (my === seq.current) setErr(errorText(t, errCode(e))); }
    finally { if (my === seq.current) setBusy(false); }
  }, [t]);

  useEffect(() => { const id = window.setTimeout(() => void load(q), 350); return () => window.clearTimeout(id); }, [q, load]);

  const toggle = async (u: AdminUser) => {
    await api.adminBlock(u.telegramId, !u.blocked);
    setItems((old) => old.map((x) => (x.telegramId === u.telegramId ? { ...x, blocked: !u.blocked } : x)));
  };

  return (
    <>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("admSearch")} aria-label={t("admSearch")} maxLength={64} />
      <p className="error" role="alert">{err}</p>
      {!busy && items.length === 0 && !err && <p className="muted">{t("admNobody")}</p>}
      <ul className="list">
        {items.map((u) => {
          const isAdmin = admins.includes(u.telegramId);
          return (
            <li key={u.telegramId} className="card person">
              <Avatar person={u} id={u.telegramId} />
              <div className="grow">
                <strong className="ws-name">{fullName(u)}</strong>
                <span className="muted block small">{u.username ? `@${u.username} · ` : ""}ID {u.telegramId}</span>
                <span className="muted block small">{t("admWorkspaces", { n: String(u.workspaces) })} · Business: {u.business} · {t("admLastSeen", { date: date(u.lastSeenAt) })}</span>
                <span className="row wrap gap">
                  {isAdmin && <span className="pill ok">{t("admAdminTag")}</span>}
                  {u.blocked && <span className="pill bad">{t("admBlocked")}</span>}
                </span>
              </div>
              {!isAdmin && (
                <button type="button" className={`btn small ${u.blocked ? "" : "danger-text"}`} onClick={() => setConfirm(u)}>{u.blocked ? t("admUnblock") : t("admBlock")}</button>
              )}
            </li>
          );
        })}
      </ul>
      {more && <button type="button" className="btn" disabled={busy} onClick={() => void load(q, items[items.length - 1]?.telegramId ?? 0)}>{t("admMore")}</button>}
      {confirm && (
        <ConfirmBlock t={t} user={confirm} onClose={() => setConfirm(null)} onConfirm={async () => { await toggle(confirm); setConfirm(null); }} />
      )}
    </>
  );
}

function ConfirmBlock({ t, user, onClose, onConfirm }: { t: T; user: AdminUser; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => { setBusy(true); setErr(null); try { await onConfirm(); } catch (e) { setErr(errorText(t, errCode(e))); setBusy(false); } };
  return (
    <Modal title={user.blocked ? t("admUnblockTitle") : t("admBlockTitle")} onClose={onClose} alert busy={busy}>
      <p>{(user.blocked ? t("admUnblockBody", { name: fullName(user) }) : t("admBlockBody", { name: fullName(user) }))}</p>
      <p className="error" role="alert">{err}</p>
      <div className="row end">
        <button type="button" className="btn ghost" data-autofocus onClick={onClose} disabled={busy}>{t("cancel")}</button>
        <button type="button" className={`btn ${user.blocked ? "primary" : "danger"}`} onClick={() => void go()} disabled={busy}>{user.blocked ? t("admUnblock") : t("admBlock")}</button>
      </div>
    </Modal>
  );
}

function SupportInbox({ t, lang, onRead }: { t: T; lang: Lang; onRead: () => void }) {
  const date = useDate(lang);
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [open, setOpen] = useState<Thread | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { api.adminThreads().then(setThreads).catch((e) => setErr(errorText(t, errCode(e)))); }, [t]);
  useEffect(() => { load(); const id = window.setInterval(() => { if (document.visibilityState === "visible") load(); }, 10000); return () => window.clearInterval(id); }, [load]);

  const loadMsgs = useCallback((after: number) => api.adminThread(open!.userId, after), [open]);
  const sendMsg = useCallback((body: string, key: string) => api.adminReply(open!.userId, body, key), [open]);

  if (open) {
    return (
      <>
        <div className="row between">
          <button type="button" className="btn small" onClick={() => { setOpen(null); load(); onRead(); }}>{t("admBack")}</button>
          <span className="row gap"><Avatar person={open} id={open.userId} size={32} /><strong>{fullName(open)}</strong></span>
        </div>
        <p className="muted small">{t("admReplyAs")} · ID {open.userId}</p>
        <Chat t={t} lang={lang} side="admin" peer={{ ...open, id: open.userId }} load={loadMsgs} send={sendMsg} emptyText={t("supportEmpty")} />
      </>
    );
  }
  return (
    <>
      <p className="error" role="alert">{err}</p>
      {threads && threads.length === 0 && <p className="muted">{t("admThreadsEmpty")}</p>}
      <ul className="list">
        {(threads ?? []).map((th) => (
          <li key={th.userId}>
            <button type="button" className="card person thread" onClick={() => setOpen(th)}>
              <Avatar person={th} id={th.userId} />
              <span className="grow">
                <strong className="ws-name">{fullName(th)}</strong>
                <span className="muted block small clip">{th.lastPreview}</span>
              </span>
              <span className="col end">
                <span className="muted small">{date(th.lastMessageAt)}</span>
                {th.unread > 0 && <span className="badge">{th.unread}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Broadcast({ t, lang }: { t: T; lang: Lang }) {
  const date = useDate(lang);
  const [text, setText] = useState("");
  const [armed, setArmed] = useState(false);
  const [recipients, setRecipients] = useState<number | null>(null);
  const [prog, setProg] = useState<{ sent: number; failed: number; total: number; status: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [history, setHistory] = useState<BroadcastInfo[]>([]);
  const timer = useRef<number>();
  const refresh = useCallback(() => {
    api.adminOverview().then((o) => setRecipients(o.users - o.blockedUsers)).catch(() => undefined);
    api.adminBroadcasts().then(setHistory).catch(() => undefined);
  }, []);
  useEffect(refresh, [refresh]);

  const drive = async (id: number, total: number) => {
    setRunning(true); setErr(null);
    try {
      let p = { sent: 0, failed: 0, total, status: "sending" };
      setProg(p);
      for (let guard = 0; guard < 500 && p.status !== "done"; guard++) {
        p = await api.adminBroadcastBatch(id);
        setProg(p);
      }
    } catch (e) { setErr(errorText(t, errCode(e))); }
    finally { setRunning(false); refresh(); }
  };

  const press = async () => {
    if (running) return;
    const body = text.trim();
    if (!body) return;
    if (!armed) { setArmed(true); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setArmed(false), 5000); return; }
    window.clearTimeout(timer.current); setArmed(false); setErr(null);
    try {
      const c = await api.adminBroadcastCreate(body);
      setText("");
      await drive(c.id, c.total);
    } catch (e) { setErr(errorText(t, errCode(e))); }
  };

  const sending = history.find((h) => h.status === "sending");
  const label = running && prog ? t("bcSending", { sent: String(prog.sent + prog.failed), total: String(prog.total) })
    : armed ? t("bcConfirm", { n: String(recipients ?? "?") }) : t("bcSend");

  return (
    <>
      <section className="card">
        <h2>{t("bcTitle")}</h2>
        <p className="muted">{t("bcHint")}</p>
        <textarea className="bc-text" rows={5} value={text} maxLength={1000} placeholder={t("bcPlaceholder")} aria-label={t("bcPlaceholder")} onChange={(e) => { setText(e.target.value); setArmed(false); }} />
        <small className="muted counter">{[...text].length}/1000</small>
        {text.trim() && (
          <>
            <h3>{t("bcPreview")}</h3>
            <div className="tg-preview"><div className="tg-bubble">{text}</div></div>
          </>
        )}
        <p className="error" role="alert">{err}</p>
        {prog && !running && <p className="ok-text">{t("bcDone", { sent: String(prog.sent), failed: String(prog.failed) })}</p>}
        <button type="button" className={`btn ${armed ? "danger" : "primary"} block-btn`} onClick={() => void press()} disabled={running || !text.trim()}>
          {label}
        </button>
        {sending && !running && (
          <button type="button" className="btn block-btn" onClick={() => void drive(sending.id, sending.total)}>{t("bcResume")}</button>
        )}
      </section>
      <h2>{t("bcHistory")}</h2>
      <ul className="list compact">
        {history.map((h) => (
          <li key={h.id} className="card">
            <span className="muted small">{date(h.createdAt)} · {h.sent}/{h.total}{h.failed ? ` · ✗ ${h.failed}` : ""} · {h.status}</span>
            <span className="block clip">{h.body}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Audit({ t, lang }: { t: T; lang: Lang }) {
  const date = useDate(lang);
  const [items, setItems] = useState<AuditItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.adminAudit().then(setItems).catch((e) => setErr(errorText(t, errCode(e)))); }, [t]);
  const names: Record<string, string> = {
    user_block: t("auditUserBlock"), user_unblock: t("auditUserUnblock"), support_reply: t("auditSupportReply"),
    broadcast_create: t("auditBroadcastCreate"), broadcast_done: t("auditBroadcastDone"),
  };
  return (
    <>
      <h2>{t("auditTitle")}</h2>
      <p className="error" role="alert">{err}</p>
      {items && items.length === 0 && <p className="muted">{t("auditEmpty")}</p>}
      <ul className="list compact">
        {(items ?? []).map((a) => (
          <li key={a.id} className="card">
            <strong>{names[a.action] ?? a.action}</strong>
            <span className="muted block small">{date(a.createdAt)} · админ {a.adminId}{a.targetId ? ` → ${a.targetId}` : ""}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
