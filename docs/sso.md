# Enterprise SSO (SAML / OIDC)

Aura uses **Firebase Authentication with Identity Platform** for the protocol work. Aura stores which org owns which email domain, whether that domain was proven by DNS, and whether the org requires SSO.

## How it works

1. An org admin registers the IdP in the Firebase console as a SAML or OpenID Connect provider (id `saml.<name>` or `oidc.<name>`).
2. In Aura (Admin console > Single sign-on) the admin enters that provider id and the org's email domains, saves, and publishes a DNS TXT record per domain: `aura-sso-verification=<token>`. **Verify** checks the record. One domain belongs to at most one org, and consumer domains (gmail.com, outlook.com, ...) are refused.
3. On the sign-in screen, **Continue with SSO** asks for a work email and calls `GET /api/sso/discover?email=`. For an enabled config on a verified domain, that call returns `{ providerId }` and nothing else. Every other case gets the same 404 `SSO_NOT_CONFIGURED`. The client then calls `signInWithPopup` with `SAMLAuthProvider` or `OAuthProvider`, and falls back to a redirect if the popup is blocked.
4. **Test sign-in** signs the admin in with the IdP inside a separate, in-memory Firebase app, so the admin's own session is not touched. It posts that ID token to `POST /api/org/:orgId/sso/test`. The server verifies the token and checks two things: `firebase.sign_in_provider` must equal the configured provider id, and the email must be in one of the org's domains.
5. **Require SSO** can only be turned on after at least one domain is verified and a test sign-in has succeeded with the current provider id. While it is on, the enforcement middleware rejects every `/api` request from that domain whose token was not issued by that provider (password, `google.com`, other SAML/OIDC ids, and header-only dev identities). The rejection is `403 { code: "SSO_REQUIRED", providerId }`.

The "Continue with SSO" button appears only when `VITE_AUTH_PROVIDERS` includes `sso` (for example `google,sso`). Without that, nothing SSO-related shows on the auth screens.

## Firebase console steps

1. Firebase console > Authentication > Settings: upgrade to **Identity Platform**. SAML and OIDC need it, and it requires the Blaze plan.
2. Authentication > Sign-in method > **Add new provider** > **SAML** (or **OpenID Connect**).
3. SAML: enter a provider id suffix (Firebase shows the full id, for example `saml.okta`). Paste the IdP Entity ID, the SSO URL and the X.509 certificate. Set the Service provider Entity ID (Aura suggests the app origin). The ACS / callback URL is `https://<VITE_FIREBASE_AUTH_DOMAIN>/__/auth/handler`.
4. OIDC: enter the client ID, the issuer (for example `https://<okta-domain>` or `https://login.microsoftonline.com/<tenant>/v2.0`) and, for the code flow, the client secret.
5. Authentication > Settings > **Authorized domains**: add the app's domain.
6. The admin console's Setup guide gives exact IdP steps for Okta, Microsoft Entra ID and Google Workspace, with the callback URL filled in.

## Break-glass

Keep at least one owner account whose email is outside the enforced domains. You can also list emails in `AURA_SSO_BREAK_GLASS_EMAILS`, which the lead passes as `exemptEmails`. The admin routes stay behind enforcement on purpose: if the IdP is down, an enforced admin uses the break-glass account to turn enforcement off.

## Limits

- Enforcement decodes the claim of a token that `requireAuth` has already verified, so it must be mounted after auth.
- Domain → config lookups are cached for 30 s per instance, so enforcement changes take up to 30 s to reach other instances.
- Existing sessions are not revoked. They start failing on their next API call.
- Discovery is rate limited to 20 requests/min per IP, in memory and per instance.
