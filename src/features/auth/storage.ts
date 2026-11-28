import type { KeyValueReader } from "./guards";

/** localStorage that never throws (private mode, blocked storage, SSR). */
export const safeStorage: KeyValueReader & { setItem(k: string, v: string): void; removeItem(k: string): void } = {
  getItem(k) {
    try {
      return typeof localStorage === "undefined" ? null : localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* storage unavailable */
    }
  },
  removeItem(k) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* storage unavailable */
    }
  },
};
