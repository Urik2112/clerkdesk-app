import { useEffect, useId, useRef, useState, type ReactNode } from "react";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  alert?: boolean; // alertdialog для подтверждения опасных действий
  busy?: boolean;
}

/** Доступный диалог: фокус внутри, закрытие по Esc, возврат фокуса, блокировка прокрутки фона. */
export function Modal({ title, onClose, children, alert, busy }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const node = ref.current!;
    const first = node.querySelector<HTMLElement>("[data-autofocus]") ?? node.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyRef.current) { e.stopPropagation(); closeRef.current(); return; }
      if (e.key !== "Tab") return;
      const items = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const a = items[0], z = items[items.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      prev?.focus?.();
    };
  }, []);

  return (
    <div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div ref={ref} className="sheet" role={alert ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div className="center" role="status" aria-live="polite">
      <div className="spinner" aria-hidden="true" />
      <p className="muted">{label}</p>
    </div>
  );
}

export function Toast({ text }: { text: string | null }) {
  return <div className="toast-region" role="status" aria-live="polite">{text ? <div className="toast">{text}</div> : null}</div>;
}

/** Отображает текст с тегами <b> и <code> без innerHTML. */
export function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(<b>.*?<\/b>|<code>.*?<\/code>)/g).map((part, i) => {
        if (part.startsWith("<b>")) return <strong key={i}>{part.slice(3, -4)}</strong>;
        if (part.startsWith("<code>")) return <code key={i}>{part.slice(6, -7)}</code>;
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

/** Аватарка из Telegram (адрес проверен сервером) или кружок с инициалом. */
export function Avatar({ person, id, size = 40 }: { person: { firstName: string; photoUrl: string | null } | null; id: number; size?: number }) {
  const [bad, setBad] = useState(false);
  const hue = (id * 47) % 360;
  const letter = (person?.firstName ?? "?").trim().slice(0, 1).toUpperCase() || "?";
  const style = { width: size, height: size, fontSize: size * 0.42 };
  if (person?.photoUrl && !bad) {
    return <img className="avatar" style={style} src={person.photoUrl} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => setBad(true)} />;
  }
  return <span className="avatar fallback" style={{ ...style, background: `hsl(${hue} 55% 42%)` }} aria-hidden="true">{letter}</span>;
}
