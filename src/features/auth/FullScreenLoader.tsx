import React from "react";
import { LogoMark, Spinner } from "../../ui";

/** Neutral full-screen state shown while the session resolves or a route chunk loads. */
export default function FullScreenLoader({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="fixed inset-0 flex items-center justify-center bg-surface text-fg">
      <div className="flex flex-col items-center gap-4">
        <LogoMark size={32} />
        <Spinner size={16} className="text-fg-subtle" />
        <span className="sr-only">{label}</span>
      </div>
    </div>
  );
}
