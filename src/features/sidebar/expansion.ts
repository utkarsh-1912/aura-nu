/**
 * Per-user sidebar expansion state (tree nodes and collapsible sections), persisted in localStorage.
 * Storage can be unavailable (private mode, blocked site data); everything degrades to in-memory state.
 */
import { useCallback, useEffect, useState } from "react";

export type ExpansionMap = Record<string, boolean>;

export const expansionStorageKey = (user: string) => `aura.sidebar.expanded.v1:${(user || "anon").toLowerCase()}`;

/** Parses a stored map, dropping anything that is not a boolean. Pure. */
export function parseExpansion(raw: string | null): ExpansionMap {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: ExpansionMap = {};
    for (const [k, b] of Object.entries(v)) if (typeof b === "boolean") out[k] = b;
    return out;
  } catch {
    return {};
  }
}

function read(user: string): ExpansionMap {
  try {
    return parseExpansion(localStorage.getItem(expansionStorageKey(user)));
  } catch {
    return {};
  }
}

export function useExpansion(user: string) {
  const [map, setMap] = useState<ExpansionMap>(() => read(user));
  useEffect(() => setMap(read(user)), [user]);

  const set = useCallback(
    (key: string, value: boolean) => {
      setMap((prev) => {
        if (prev[key] === value) return prev;
        const next = { ...prev, [key]: value };
        try {
          localStorage.setItem(expansionStorageKey(user), JSON.stringify(next));
        } catch {
          /* storage unavailable: keep in memory */
        }
        return next;
      });
    },
    [user],
  );
  const get = useCallback((key: string, fallback: boolean) => map[key] ?? fallback, [map]);
  return { map, get, set };
}
