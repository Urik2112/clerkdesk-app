import { useState } from "react";
import { Rich } from "./components";
import { RIGHT_LABELS, type Lang, type T } from "./i18n";
import { BOT_USER, mediaFile, OB, type Platform } from "./onboarding";
import type { AppState } from "./types";

type View = { kind: "home" } | { kind: "help" } | { kind: "step"; plat: Platform; i: number };

function Media({ file, label }: { file: string; label: string }) {
  return (
    <video className="ob-media" src={import.meta.env.BASE_URL + file} autoPlay loop muted playsInline preload="metadata" aria-label={label} />
  );
}

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* запасной путь ниже */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

interface Props {
  t: T; lang: Lang; state: AppState; busy: boolean;
  onRefresh: () => Promise<AppState | null>;
  toast: (s: string) => void;
}

/** Вкладка Business: честный статус + та же пошаговая инструкция, что и в боте (iPhone/Android, 5 шагов, анимации). */
export function BusinessScreen({ t, lang, state, busy, onRefresh, toast }: Props) {
  const ob = OB[lang];
  const b = state.business;
  const [view, setView] = useState<View>({ kind: "home" });
  const date = b.confirmedAt ? new Date(b.confirmedAt).toLocaleString(lang === "ru" ? "ru-RU" : "en-GB") : "—";
  const rights = Object.entries(b.rights ?? {});

  const check = async () => {
    const fresh = await onRefresh();
    if (fresh && fresh.business.status === "connected") setView({ kind: "home" });
    else toast(ob.notFound);
  };

  const status =
    b.status === "connected" ? (
      <section className="card status status-connected" aria-live="polite">
        <span className="dot" aria-hidden="true" />
        <div>
          <strong>{ob.connectedTitle}</strong>
          <p className="muted italic">{ob.connectedSub}</p>
          <blockquote><Rich text={ob.connectedQuote} /></blockquote>
          <p className="muted italic">{ob.connectedFoot}</p>
          <p className="muted small">{t("bizConnectedBody", { date })}</p>
        </div>
      </section>
    ) : b.status === "disconnected" ? (
      <section className="card status status-disconnected" aria-live="polite">
        <span className="dot" aria-hidden="true" />
        <div>
          <strong>{ob.disconnectedTitle}</strong>
          <p className="muted italic">{ob.disconnectedSub}</p>
          <blockquote>{ob.disconnectedQuote}</blockquote>
          <p className="muted small">{t("bizDisconnectedBody", { date })}</p>
        </div>
      </section>
    ) : (
      <section className="card status status-unconfirmed" aria-live="polite">
        <span className="dot" aria-hidden="true" />
        <div>
          <strong>{t("bizUnconfirmed")}</strong>
          <p className="muted">{t("bizUnconfirmedBody")}</p>
        </div>
      </section>
    );

  let body;
  if (view.kind === "help") {
    body = (
      <section className="card ob">
        <h2>{ob.helpTitle}</h2>
        <p>{ob.helpIntro}</p>
        <ol className="steps">{ob.helpItems.map((x, i) => <li key={i}><Rich text={x} /></li>)}</ol>
        {ob.helpFoot.map((x, i) => <p key={i}>{x}</p>)}
        <div className="row"><button type="button" className="btn" onClick={() => setView({ kind: "home" })}>{ob.back}</button></div>
      </section>
    );
  } else if (view.kind === "step") {
    const pack = ob.platforms[view.plat];
    const n = pack.steps.length;
    const step = pack.steps[view.i];
    const last = view.i === n - 1;
    body = (
      <section className="card ob">
        <Media file={mediaFile(view.plat, view.i)} label={step.title} />
        <h2>{ob.stepOf(view.i + 1, n, step.title)}</h2>
        <p className="muted italic">{ob.onPlatform(pack.label)}</p>
        <blockquote><Rich text={step.quote} /></blockquote>
        {step.copy && (
          <button type="button" className="btn primary block-btn" onClick={async () => toast((await copyText(BOT_USER)) ? ob.copied : BOT_USER)}>{ob.copyBtn}</button>
        )}
        {last && <button type="button" className="btn success block-btn" onClick={() => void check()} disabled={busy}>{ob.check}</button>}
        <div className="row between">
          <button type="button" className="btn" onClick={() => setView(view.i === 0 ? { kind: "home" } : { kind: "step", plat: view.plat, i: view.i - 1 })}>{ob.back}</button>
          {!last && <button type="button" className="btn success" onClick={() => setView({ kind: "step", plat: view.plat, i: view.i + 1 })}>{ob.next}</button>}
        </div>
      </section>
    );
  } else if (b.status === "connected") {
    body = <div className="row"><button type="button" className="btn" onClick={() => setView({ kind: "help" })}>{ob.helpBtn}</button></div>;
  } else {
    body = (
      <section className="card ob">
        <Media file="onboarding/home.mp4" label={ob.homeTitle} />
        <h2>{ob.homeTitle}</h2>
        <p className="muted italic">{ob.homeSub}</p>
        <blockquote>{ob.homeQuote}</blockquote>
        <p><strong>{ob.homeAsk}</strong></p>
        <div className="row two">
          {(["ios", "android"] as const).map((p) => (
            <button key={p} type="button" className="btn primary" onClick={() => setView({ kind: "step", plat: p, i: 0 })}>{ob.platforms[p].label}</button>
          ))}
        </div>
        <div className="row"><button type="button" className="btn" onClick={() => setView({ kind: "help" })}>{ob.helpBtn}</button></div>
      </section>
    );
  }

  return (
    <main className="page">
      <h1>{t("bizTitle")}</h1>
      {status}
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
      <button type="button" className="btn" onClick={() => void onRefresh()} disabled={busy}>{t("bizRefresh")}</button>
      {body}
    </main>
  );
}
