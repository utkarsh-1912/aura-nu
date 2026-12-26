import React, { createContext, useCallback, useContext, useState } from "react";
import { ToastViewport } from "../../ui";
import type { ToastItem, ToastTone } from "../../ui";
import type { OrgRole } from "../org/orgApi";

/** Compact section heading: title (plus optional count) and one line of description on the left, actions on the right. */
export function SectionHeader({ title, description, action, count }: { title: string; description?: string; action?: React.ReactNode; count?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1">
        <h2 className="flex items-baseline gap-2 text-[15px] font-semibold text-fg">
          {title}
          {count !== undefined && count !== null && <span className="text-[12px] font-normal text-fg-subtle tabular-nums">{count}</span>}
        </h2>
        {description && <p className="text-[12px] text-fg-muted">{description}</p>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

/** Label/value row for detail sheets. */
export function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[112px_1fr] gap-3 py-1.5 text-[13px]">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 break-words text-fg">{children}</dd>
    </div>
  );
}

export interface AdminContext {
  orgId: string;
  userEmail: string;
  /** Caller's role, or null while unknown (members not loaded / not listed). */
  myRole: OrgRole | null;
  canManage: boolean;
  toast: (text: string, type?: ToastTone) => void;
}

const Ctx = createContext<AdminContext | null>(null);
export const useAdmin = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAdmin outside AdminProvider");
  return v;
};

export function AdminProvider({ value, children }: { value: Omit<AdminContext, "toast">; children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toast = useCallback((text: string, type: ToastTone = "success") => {
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((p) => [...p, { id, text, type }]);
    setTimeout(() => setToasts((p) => p.filter((t) => t.id !== id)), 3600);
  }, []);
  return (
    <Ctx.Provider value={{ ...value, toast }}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
    </Ctx.Provider>
  );
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Splits a free-text list of addresses; returns valid (deduped, lowercased) and invalid entries. */
export function parseEmails(text: string): { valid: string[]; invalid: string[] } {
  const parts = text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  const valid = new Set<string>();
  const invalid: string[] = [];
  for (const p of parts) {
    if (EMAIL_RE.test(p)) valid.add(p.toLowerCase());
    else invalid.push(p);
  }
  return { valid: [...valid], invalid };
}
