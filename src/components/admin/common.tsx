import React, { createContext, useCallback, useContext, useState } from "react";
import { ToastViewport } from "../../ui";
import type { ToastItem, ToastTone } from "../../ui";
import type { OrgRole } from "../org/orgApi";

export function SectionHeader({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-end">
      <div className="min-w-0">
        <h2 className="text-[16px] font-semibold text-fg">{title}</h2>
        {description && <p className="mt-0.5 text-[13px] text-fg-muted">{description}</p>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

/** Label/value row for detail sheets. */
export function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-3 py-2 text-[13px]">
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
  for (const p of parts) (EMAIL_RE.test(p) ? valid.add(p.toLowerCase()) : invalid.push(p));
  return { valid: [...valid], invalid };
}
