import { onboardingKey, parseOnboarding, type OnboardingRecord } from "./guards";
import { safeStorage } from "./storage";

/** Fired on window with `detail: { email }` after an onboarding record is saved. */
export const ONBOARDING_EVENT = "aura-onboarding-change";

/**
 * Saves the onboarding record on this device and sends it to the account (PUT /api/me/preferences via the
 * preference sync), so the same account skips onboarding on other devices. Returns false when browser
 * storage is blocked and the record could not be kept locally.
 */
export function saveOnboardingRecord(email: string, record: OnboardingRecord): boolean {
  safeStorage.setItem(onboardingKey(email), JSON.stringify(record));
  const saved = !!parseOnboarding(safeStorage.getItem(onboardingKey(email)));
  try {
    window.dispatchEvent(new CustomEvent(ONBOARDING_EVENT, { detail: { email } }));
  } catch {
    /* non-browser */
  }
  void import("../account/preferences").then((m) => m.flushPreferences()).catch(() => undefined);
  return saved;
}
