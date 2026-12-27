/** Anything `cond && "class"` can produce; only non-empty strings are kept. */
export type ClassValue = string | number | bigint | boolean | null | undefined;

/** Joins class names, skipping falsy values. (No tailwind-merge: keep variant classes non-overlapping.) */
export function cn(...parts: ClassValue[]): string {
  return parts.filter((p): p is string => typeof p === "string" && p.length > 0).join(" ");
}
