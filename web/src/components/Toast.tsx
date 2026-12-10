"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

export type ToastKind = "success" | "error" | "pending" | "warning";
interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  body?: string;
  href?: string;
  linkLabel?: string;
}
type ToastInput = Omit<ToastItem, "id">;

interface ToastApi {
  /** Shows a toast and returns its id. Pending toasts stay until replaced or dismissed. */
  show: (t: ToastInput) => number;
  /** Replace a toast (for example pending → success). */
  update: (id: number, t: ToastInput) => void;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    timers.current.delete(id);
    setItems((cur) => cur.filter((i) => i.id !== id));
  }, []);

  const schedule = useCallback(
    (id: number, kind: ToastKind) => {
      const old = timers.current.get(id);
      if (old) clearTimeout(old);
      if (kind === "pending") return;
      timers.current.set(id, setTimeout(() => dismiss(id), kind === "error" ? 9000 : 6000));
    },
    [dismiss],
  );

  const show = useCallback(
    (t: ToastInput) => {
      const id = next.current++;
      setItems((cur) => [...cur.slice(-3), { ...t, id }]);
      schedule(id, t.kind);
      return id;
    },
    [schedule],
  );

  const update = useCallback(
    (id: number, t: ToastInput) => {
      setItems((cur) => (cur.some((i) => i.id === id) ? cur.map((i) => (i.id === id ? { ...t, id } : i)) : [...cur.slice(-3), { ...t, id }]));
      schedule(id, t.kind);
    },
    [schedule],
  );

  const api = useMemo(() => ({ show, update, dismiss }), [show, update, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts" role="region" aria-label="Notifications">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
            <span className="toast-icon" aria-hidden="true">
              {t.kind === "pending" ? <span className="spinner" /> : t.kind === "success" ? "✓" : "!"}
            </span>
            <div>
              <div className="toast-title">{t.title}</div>
              {t.body && <div className="toast-body">{t.body}</div>}
              {t.href && (
                <a className="toast-body" href={t.href} target="_blank" rel="noreferrer">
                  {t.linkLabel ?? "View on explorer"}
                </a>
              )}
            </div>
            <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={() => dismiss(t.id)}>
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}
