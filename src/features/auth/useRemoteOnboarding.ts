import { useEffect, useState } from "react";
import { cachedRemoteOnboarding, checkRemoteOnboarding } from "../account/remote";

export type RemoteOnboarding = "idle" | "checking" | "found" | "missing";

/**
 * For a signed-in user with no local onboarding record, asks the account (GET /api/me/preferences)
 * whether onboarding was completed on another device. `email` null = nothing to check. The answer is
 * cached for the session, and the check gives up after 5 s (offline / slow), resolving to "missing".
 */
export function useRemoteOnboarding(email: string | null): RemoteOnboarding {
  const initial = (): RemoteOnboarding => {
    if (!email) return "idle";
    const known = cachedRemoteOnboarding(email);
    return known === undefined ? "checking" : known ? "found" : "missing";
  };
  const [state, setState] = useState<{ email: string | null; value: RemoteOnboarding }>(() => ({ email, value: initial() }));
  const current = state.email === email ? state.value : initial();

  useEffect(() => {
    if (!email) return;
    if (cachedRemoteOnboarding(email) !== undefined) {
      setState({ email, value: cachedRemoteOnboarding(email) ? "found" : "missing" });
      return;
    }
    let live = true;
    setState({ email, value: "checking" });
    void checkRemoteOnboarding(email).then((found) => {
      if (live) setState({ email, value: found ? "found" : "missing" });
    });
    return () => {
      live = false;
    };
  }, [email]);

  return current;
}
