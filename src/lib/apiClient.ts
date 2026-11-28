/**
 * fetch wrapper for the Aura API. Attaches the signed-in user's Firebase ID token. With no signed-in
 * user it answers 401 locally and makes no network request. Firebase is imported lazily so modules
 * that merely import apiFetch do not pull the SDK into their chunk.
 */
export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const { auth } = await import("../firebase");
  const user = auth?.currentUser;
  if (!user) {
    return new Response(JSON.stringify({ error: "Sign in to use cloud features" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }
  const headers = new Headers(init.headers);
  try {
    headers.set("Authorization", `Bearer ${await user.getIdToken()}`);
  } catch (err) {
    console.warn("Could not obtain ID token.", err);
    return new Response(JSON.stringify({ error: "Session expired. Sign in again." }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }
  return fetch(input, { ...init, headers });
}
