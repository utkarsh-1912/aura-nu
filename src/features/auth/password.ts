/** Password and email rules for sign-up. Pure; unit-tested. */

export interface PasswordRule {
  id: "length" | "letter" | "number" | "symbol";
  label: string;
  test: (pw: string) => boolean;
}

export const PASSWORD_RULES: PasswordRule[] = [
  { id: "length", label: "At least 10 characters", test: (pw) => pw.length >= 10 },
  { id: "letter", label: "Upper and lower case letters", test: (pw) => /[a-z]/.test(pw) && /[A-Z]/.test(pw) },
  { id: "number", label: "At least one number", test: (pw) => /[0-9]/.test(pw) },
  { id: "symbol", label: "At least one symbol", test: (pw) => /[^A-Za-z0-9]/.test(pw) },
];

export function checkPassword(pw: string): { id: PasswordRule["id"]; label: string; ok: boolean }[] {
  return PASSWORD_RULES.map((r) => ({ id: r.id, label: r.label, ok: r.test(pw) }));
}

export function isStrongPassword(pw: string): boolean {
  return pw.length <= 256 && PASSWORD_RULES.every((r) => r.test(pw));
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim()) && email.trim().length <= 254;
}
