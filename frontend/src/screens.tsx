import { useRef, useState, type FormEvent } from "react";
import { ApiFail } from "./api";
import { Modal } from "./components";
import { errorText, RIGHT_LABELS, type Lang, type T } from "./i18n";
import { openSupport } from "./telegram";
import type { AppState, InterfaceStyle, Theme, Workspace } from "./types";

const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "k" + Math.random().toString(36).slice(2) + Date.now().toString(36);

/* ---------- Выбор оформления (первый запуск) ---------- */
export function StylePicker({ t, onPick, busy }: { t: T; onPick: (s: InterfaceStyle) => void; busy: boolean }) {
  return (
    <main className="page narrow">
      <h1>{t("chooseStyleTitle")}</h1>
      <p className="muted">{t("chooseStyleBody")}</p>
      <div className="stack">
        {(["glass", "dashboard"] as const).map((s) => (
          <button key={s} type="button" className={`card style-card preview-${s}`} disabled={busy} onClick={() => onPick(s)}>
            <span className="swatch" aria-hidden="true" />
            <span className="grow">
              <strong>{t(s === "glass" ? "styleGlass" : "styleDashboard")}</strong>
              <span className="muted block">{t(s === "glass" ? "styleGlassDesc" : "styleDashboardDesc")}</span>
            </span>
            <span className="pill">{t("choose")}</span>
          </button>
        ))}
      </div>
    </main>
  );
}

/* ---------- Диалоги пространств ---------- */
function NameDialog(props: { t: T; title: string; initial: string; submitLabel: string; onClose: () => void; onSubmit: (name: string) => Promise<void> }) {
  const { t } = props;
  const [name, setName] = useState(props.initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || trimmed.length < 1 || [...trimmed].length > 60) return;
    setBusy(true); setErr(null);
    try { await props.onSubmit(trimmed); }
    catch (x) { setErr(errorText(t, x instanceof ApiFail ? x.code : "internal")); setBusy(false); }
  };
  return (
    <Modal title={props.title} onClose={props.onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <label className="field">
          <span>{t("nameLabel")}</span>
          <input
            data-autofocus value={name} maxLength={60} autoComplete="off" autoCapitalize="sentences" enterKeyHint="done"
            aria-describedby="name-hint name-err" aria-invalid={err ? true : undefined}
            onChange={(e) => setName(e.target.value)}
            onFocus={(e) => setTimeout(() => e.target.scrollIntoView?.({ block: "center", behavior: "smooth" }), 250)}
          />
          <small id="name-hint" className="muted">{t("nameHint")} · {[...name].length}/60</small>
        </label>
        <p id="name-err" className="error" role="alert">{err}</p>
        <div className="row end">
          <button type="button" className="btn ghost" onClick={props.onClose} disabled={busy}>{t("cancel")}</button>
          <button type="submit" className="btn primary" disabled={busy || trimmed.length < 1}>{props.submitLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteDialog(props: { t: T; ws: Workspace; onClose: () => void; onConfirm: () => Promise<void> }) {
  const { t } = props;
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await props.onConfirm(); }
    catch (x) { setErr(errorText(t, x instanceof ApiFail ? x.code : "internal")); setBusy(false); }
  };
  return (
    <Modal title={t("deleteTitle")} onClose={props.onClose} alert busy={busy}>
      <p>{t("deleteBody", { name: props.ws.name })}</p>
      <p className="error" role="alert">{err}</p>
      <div className="row end">
        <button type="button" className="btn ghost" data-autofocus onClick={props.onClose} disabled={busy}>{t("cancel")}</button>
        <button type="button" className="btn danger" onClick={go} disabled={busy}>{t("deleteConfirm")}</button>
      </div>
    </Modal>
  );
}

/* ---------- Главная ---------- */
export interface HomeProps {
  t: T;
  state: AppState;
  busy: boolean;
  onCreate: (name: string, idem: string) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onSelect: (id: string) => Promise<void>;
}

export function HomeScreen({ t, state, busy, onCreate, onRename, onDelete, onSelect }: HomeProps) {
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<Workspace | null>(null);
  const [deleting, setDeleting] = useState<Workspace | null>(null);
  const idem = useRef(newKey());
  const active = state.workspaces.find((w) => w.id === state.preferences.activeWorkspaceId) ?? null;

  return (
    <main className="page">
      <section className="card context" aria-label={t("wsContext")}>
        <span className="eyebrow">{t("wsContext")}</span>
        <h1>{active ? active.name : t("wsContextNone")}</h1>
        <p className="muted">{t("wsContextNote")}</p>
      </section>

      <section aria-labelledby="ws-h">
        <div className="row between">
          <h2 id="ws-h">{t("wsTitle")}</h2>
          <button type="button" className="btn primary" onClick={() => { idem.current = newKey(); setCreating(true); }} disabled={busy}>
            + {t("wsCreate")}
          </button>
        </div>
        {state.workspaces.length === 0 ? (
          <div className="card empty">
            <strong>{t("wsEmptyTitle")}</strong>
            <p className="muted">{t("wsEmptyBody")}</p>
          </div>
        ) : (
          <ul className="list">
            {state.workspaces.map((w) => {
              const isActive = w.id === active?.id;
              return (
                <li key={w.id} className={`card ws ${isActive ? "is-active" : ""}`}>
                  <div className="row between wrap">
                    <strong className="ws-name">{w.name}</strong>
                    {isActive && <span className="pill ok">{t("wsActive")}</span>}
                  </div>
                  <div className="row wrap gap">
                    {!isActive && <button type="button" className="btn small" disabled={busy} onClick={() => onSelect(w.id).catch(() => undefined)}>{t("wsSelect")}</button>}
                    <button type="button" className="btn small ghost" disabled={busy} onClick={() => setRenaming(w)}>{t("wsRename")}</button>
                    <button type="button" className="btn small ghost danger-text" disabled={busy} onClick={() => setDeleting(w)}>{t("wsDelete")}</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="mod-h">
        <h2 id="mod-h">{t("modulesTitle")}</h2>
        <p className="muted">{t("modulesNote")}</p>
        <ul className="list compact">
          {(["modAutomations", "modAi", "modPlans", "modStats"] as const).map((k) => (
            <li key={k} className="card module" aria-disabled="true">
              <span>{t(k)}</span>
              <span className="pill muted-pill">{t("notImplemented")}</span>
            </li>
          ))}
        </ul>
      </section>

      {creating && (
        <NameDialog t={t} title={t("createTitle")} initial="" submitLabel={t("create")} onClose={() => setCreating(false)}
          onSubmit={async (name) => { await onCreate(name, idem.current); setCreating(false); }} />
      )}
      {renaming && (
        <NameDialog t={t} title={t("renameTitle")} initial={renaming.name} submitLabel={t("save")} onClose={() => setRenaming(null)}
          onSubmit={async (name) => { await onRename(renaming.id, name); setRenaming(null); }} />
      )}
      {deleting && (
        <DeleteDialog t={t} ws={deleting} onClose={() => setDeleting(null)}
          onConfirm={async () => { await onDelete(deleting.id); setDeleting(null); }} />
      )}
    </main>
  );
}

/* ---------- Business ---------- */
export function BusinessScreen({ t, lang, state, busy, onRefresh }: { t: T; lang: Lang; state: AppState; busy: boolean; onRefresh: () => void }) {
  const b = state.business;
  const date = b.confirmedAt ? new Date(b.confirmedAt).toLocaleString(lang === "ru" ? "ru-RU" : "en-GB") : "—";
  const head = b.status === "connected" ? t("bizConnected") : b.status === "disconnected" ? t("bizDisconnected") : t("bizUnconfirmed");
  const body = b.status === "connected" ? t("bizConnectedBody", { date }) : b.status === "disconnected" ? t("bizDisconnectedBody", { date }) : t("bizUnconfirmedBody");
  const rights = Object.entries(b.rights ?? {});
  return (
    <main className="page">
      <h1>{t("bizTitle")}</h1>
      <section className={`card status status-${b.status}`} aria-live="polite">
        <span className="dot" aria-hidden="true" />
        <div>
          <strong>{head}</strong>
          <p className="muted">{body}</p>
        </div>
      </section>
      {b.status === "connected" && rights.length > 0 && (
        <section className="card">
          <h2>{t("bizRights")}</h2>
          <ul className="rights">
            {rights.map(([k, v]) => (
              <li key={k}><span>{RIGHT_LABELS[k]?.[lang] ?? k}</span><span className={v ? "ok-text" : "muted"}>{v ? t("bizRightYes") : t("bizRightNo")}</span></li>
            ))}
          </ul>
        </section>
      )}
      <button type="button" className="btn" onClick={onRefresh} disabled={busy}>{t("bizRefresh")}</button>
      <section className="card">
        <h2>{t("bizHowTitle")}</h2>
        <ol className="steps">
          {(["bizStep1", "bizStep2", "bizStep3", "bizStep4", "bizStep5"] as const).map((k) => <li key={k}>{t(k)}</li>)}
        </ol>
        <p className="muted">{t("bizNote")}</p>
      </section>
    </main>
  );
}

/* ---------- Настройки ---------- */
export function SettingsScreen(props: { t: T; state: AppState; busy: boolean; onStyle: (s: InterfaceStyle) => void; onTheme: (th: Theme) => void }) {
  const { t, state, busy } = props;
  const style = state.preferences.interfaceStyle ?? "glass";
  const theme = state.preferences.theme;
  return (
    <main className="page">
      <h1>{t("tabSettings")}</h1>
      <section className="card">
        <h2 id="design-h">{t("setDesign")}</h2>
        <div className="segmented" role="radiogroup" aria-labelledby="design-h">
          {(["glass", "dashboard"] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={style === s} className={style === s ? "on" : ""} disabled={busy} onClick={() => style !== s && props.onStyle(s)}>
              {t(s === "glass" ? "styleGlass" : "styleDashboard")}
            </button>
          ))}
        </div>
        <h2 id="theme-h">{t("setTheme")}</h2>
        <div className="segmented" role="radiogroup" aria-labelledby="theme-h">
          {(["dark", "light"] as const).map((th) => (
            <button key={th} type="button" role="radio" aria-checked={style === "glass" ? th === "dark" : theme === th}
              className={(style === "glass" ? th === "dark" : theme === th) ? "on" : ""}
              disabled={busy || style === "glass"} onClick={() => theme !== th && props.onTheme(th)}>
              {t(th === "dark" ? "themeDark" : "themeLight")}
            </button>
          ))}
        </div>
        {style === "glass" && <p className="muted">{t("themeGlassNote")}</p>}
      </section>
      <section className="card">
        <h2>{t("setLanguage")}</h2>
        <p className="muted">{t("setLanguageValue")}</p>
      </section>
      <section className="card">
        <h2>{t("setSupport")}</h2>
        <button type="button" className="btn primary" onClick={openSupport}>{t("setSupportButton")}</button>
      </section>
    </main>
  );
}
