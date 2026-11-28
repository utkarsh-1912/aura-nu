import { useMemo, useRef } from "react";

type Fn = (...args: any[]) => any;

/**
 * Returns an object with the same keys whose functions keep one identity for the component's
 * lifetime but always call the latest closure. Lets memoised children (Sidebar, NotesList) skip
 * re-rendering when only handler identities would have changed. The key set must not change.
 */
export function useStableHandlers<T extends Record<string, Fn>>(handlers: T): T {
  const ref = useRef(handlers);
  ref.current = handlers;
  return useMemo(() => {
    const out = {} as Record<string, Fn>;
    for (const key of Object.keys(handlers)) out[key] = (...args: unknown[]) => ref.current[key](...args);
    return out as T;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
