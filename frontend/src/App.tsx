import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as api from "./api";
import { Spinner, Toast } from "./components";
import { errorText, makeT, pickLang } from "./i18n";
import { AdminScreen } from "./admin";
import { BusinessScreen } from "./business";
import { HomeScreen, SettingsScreen, StylePicker } from "./screens";
import { SupportScreen } from "./support";
import { BOT_URL, getInitData, initTelegram, paintTelegram, telegramLanguage } from "./telegram";
import type { AppState, InterfaceStyle, Theme } from "./types";

type Phase = "loading" | "outside" | "blocked" | "failed" | "ready";
type Tab = "home" | "business" | "support" | "settings" | "admin";

export function App() {
  const lang = useMemo(() => pickLang(telegramLanguage()), []);
  const t = useMemo(() => makeT(lang), [lang]);
  const [phase, setPhase] = useState<Phase>("loading");
  const [failText, setFailText] = useState("");
  const [state, setState] = useState<AppState | null>(null);
  const [tab, setTab] = useState<Tab>("home");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number>();

  const showToast = useCallback((s: string) => {
    setToast(s);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  const boot = useCallback(async () => {
    initTelegram();
    const initData = getInitData();
    if (!initData) { setPhase("outside"); return; }
    setPhase("loading");
    try {
      setState(await api.loginTelegram(initData));
      api.setReauth(async () => { setState(await api.loginTelegram(getInitData())); });
      setPhase("ready");
    } catch (e) {
      const code = e instanceof api.ApiFail ? e.code : "internal";
      if (code === "blocked") setPhase("blocked");
      else { setFailText(errorText(t, code)); setPhase("failed"); }
    }
  }, [t]);

  useEffect(() => { void boot(); }, [boot]);

  const style: InterfaceStyle = state?.preferences.interfaceStyle ?? "glass";
  const theme: Theme = style === "glass" ? "dark" : state?.preferences.theme ?? "dark";
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.style = style;
    root.dataset.theme = theme;
    root.lang = lang;
    paintTelegram(style === "glass" ? "#060d24" : theme === "dark" ? "#0e131d" : "#f3f5fa");
  }, [style, theme, lang]);

  // Выполняет действие, обновляет состояние ответом сервера; ошибки пробрасывает диалогам.
  const run = useCallback(async (fn: () => Promise<AppState>, opts: { rethrow?: boolean } = {}) => {
    setBusy(true);
    try {
      setState(await fn());
    } catch (e) {
      const code = e instanceof api.ApiFail ? e.code : "internal";
      if (opts.rethrow) throw e;
      showToast(errorText(t, code));
    } finally {
      setBusy(false);
    }
  }, [showToast, t]);

  const refreshMe = useCallback(async (): Promise<AppState | null> => {
    setBusy(true);
    try { const s = await api.getMe(); setState(s); return s; }
    catch (e) { showToast(errorText(t, e instanceof api.ApiFail ? e.code : "internal")); return null; }
    finally { setBusy(false); }
  }, [showToast, t]);
  const supportRead = useCallback(() => setState((s) => (s && s.supportUnread ? { ...s, supportUnread: 0 } : s)), []);

  // Бейдж непрочитанных ответов поддержки: тихое обновление раз в 30 с, пока открыта не вкладка поддержки.
  useEffect(() => {
    if (phase !== "ready" || tab === "support") return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      api.getMe().then((s) => setState((old) => (old ? { ...old, supportUnread: s.supportUnread, isAdmin: s.isAdmin } : old))).catch(() => undefined);
    }, 30000);
    return () => window.clearInterval(id);
  }, [phase, tab]);

  if (phase === "loading") return <Shell><Spinner label={t("loading")} /></Shell>;
  if (phase === "outside") {
    return (
      <Shell>
        <main className="page narrow center-page">
          <h1>{t("openTgTitle")}</h1>
          <p className="muted">{t("openTgBody")}</p>
          <a className="btn primary" href={BOT_URL} rel="noopener noreferrer">{t("openTgButton")}</a>
        </main>
      </Shell>
    );
  }
  if (phase === "blocked") {
    return <Shell><main className="page narrow center-page"><h1>{t("blockedTitle")}</h1><p className="muted">{t("blockedBody")}</p></main></Shell>;
  }
  if (phase === "failed" || !state) {
    return (
      <Shell>
        <main className="page narrow center-page">
          <h1>{t("authFailedTitle")}</h1>
          <p className="muted" role="alert">{failText}</p>
          <button type="button" className="btn primary" onClick={() => void boot()}>{t("retry")}</button>
        </main>
      </Shell>
    );
  }
  if (state.preferences.interfaceStyle === null) {
    return (
      <Shell>
        <StylePicker t={t} busy={busy} onPick={(s) => void run(() => api.setPreferences({ interfaceStyle: s }))} />
        <Toast text={toast} />
      </Shell>
    );
  }

  return (
    <Shell>
      {tab === "home" && (
        <HomeScreen t={t} state={state} busy={busy}
          onCreate={(name, idem) => run(() => api.createWorkspace(name, idem), { rethrow: true })}
          onRename={(id, name) => run(() => api.renameWorkspace(id, name), { rethrow: true })}
          onDelete={(id) => run(() => api.deleteWorkspace(id), { rethrow: true })}
          onSelect={(id) => run(() => api.selectWorkspace(id))} />
      )}
      {tab === "business" && <BusinessScreen t={t} lang={lang} state={state} busy={busy} onRefresh={refreshMe} toast={showToast} />}
      {tab === "support" && <SupportScreen t={t} lang={lang} onRead={supportRead} />}
      {tab === "admin" && state.isAdmin && <AdminScreen t={t} lang={lang} onSupportRead={() => undefined} />}
      {tab === "settings" && (
        <SettingsScreen t={t} state={state} busy={busy}
          onStyle={(s) => void run(() => api.setPreferences({ interfaceStyle: s }))}
          onTheme={(th) => void run(() => api.setPreferences({ theme: th }))} />
      )}
      <nav className="tabbar" aria-label="ClerkDesk">
        {([["home", "tabHome"], ["business", "tabBusiness"], ["support", "tabSupport"], ["settings", "tabSettings"], ...(state.isAdmin ? [["admin", "tabAdmin"]] : [])] as [Tab, "tabHome" | "tabBusiness" | "tabSupport" | "tabSettings" | "tabAdmin"][]).map(([id, k]) => (
          <button key={id} type="button" aria-current={tab === id ? "page" : undefined} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
            {t(k)}
            {id === "support" && state.supportUnread > 0 && <span className="badge" aria-label={String(state.supportUnread)}>{state.supportUnread}</span>}
          </button>
        ))}
      </nav>
      <Toast text={toast} />
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="shell">{children}</div>;
}
