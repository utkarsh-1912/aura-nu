/**
 * IdP setup steps shown in the admin SSO section. Values in {braces} are filled in by fillGuide().
 * Firebase side: SAML and OIDC providers require Firebase Authentication with Identity Platform (Blaze plan).
 */
export type GuideId = "okta" | "entra" | "google";

export interface SetupGuide {
  id: GuideId;
  label: string;
  type: "saml" | "oidc";
  idpSteps: string[];
  firebaseSteps: string[];
}

const firebaseSaml = (example: string) => [
  "Firebase console > Authentication > Settings: confirm the project is upgraded to Identity Platform (required for SAML/OIDC).",
  "Authentication > Sign-in method > Add new provider > SAML.",
  `Name: anything descriptive. Provider ID: enter the part after "saml.", for example "${example}" (Firebase shows the full id saml.${example}).`,
  "Identity provider: paste the IdP Entity ID, the SSO URL and the X.509 signing certificate from your IdP.",
  "Service provider: Entity ID = {spEntityId}. The ACS / callback URL Firebase lists is {callbackUrl}.",
  "Save, then make sure {appHost} is listed under Authentication > Settings > Authorized domains.",
  `Back here: choose SAML, enter Provider ID saml.${example}, add your email domains, save, verify each domain, then use Test sign-in.`,
];

export const SETUP_GUIDES: SetupGuide[] = [
  {
    id: "okta",
    label: "Okta",
    type: "saml",
    idpSteps: [
      "Okta Admin Console > Applications > Applications > Create App Integration > SAML 2.0 > Next.",
      "App name: Aura. Next.",
      "Single sign-on URL: {callbackUrl} (keep \"Use this for Recipient URL and Destination URL\" checked).",
      "Audience URI (SP Entity ID): {spEntityId}.",
      "Name ID format: EmailAddress. Application username: Email.",
      "Attribute statements: email = user.email (also firstName = user.firstName, lastName = user.lastName if wanted).",
      "Finish, open the Sign On tab > View SAML setup instructions: copy the Identity Provider Single Sign-On URL, the Identity Provider Issuer and the X.509 certificate.",
      "Assignments tab: assign the people or groups who should use Aura.",
      "OIDC alternative: create an OIDC Web Application with sign-in redirect URI {callbackUrl}, then in Firebase add an OpenID Connect provider (id oidc.okta) with the client ID, client secret and issuer https://<your-okta-domain>.",
    ],
    firebaseSteps: firebaseSaml("okta"),
  },
  {
    id: "entra",
    label: "Microsoft Entra ID (Azure AD)",
    type: "saml",
    idpSteps: [
      "Microsoft Entra admin center > Identity > Applications > Enterprise applications > New application > Create your own application.",
      "Name: Aura. Choose \"Integrate any other application you don't find in the gallery (Non-gallery)\" > Create.",
      "Single sign-on > SAML. Basic SAML Configuration > Edit: Identifier (Entity ID) = {spEntityId}; Reply URL (Assertion Consumer Service URL) = {callbackUrl}. Save.",
      "Attributes & Claims: keep the Unique User Identifier as user.userprincipalname or user.mail, and make sure an emailaddress claim maps to user.mail.",
      "SAML Certificates: download Certificate (Base64).",
      "Set up Aura: copy the Login URL and the Microsoft Entra Identifier.",
      "Users and groups: assign the people or groups who should use Aura.",
      "OIDC alternative: App registrations > New registration with Web redirect URI {callbackUrl}; create a client secret; in Firebase add an OpenID Connect provider (id oidc.entra, code flow) with issuer https://login.microsoftonline.com/<tenant-id>/v2.0.",
    ],
    firebaseSteps: firebaseSaml("entra"),
  },
  {
    id: "google",
    label: "Google Workspace",
    type: "saml",
    idpSteps: [
      "Google Admin console > Apps > Web and mobile apps > Add app > Add custom SAML app.",
      "App name: Aura > Continue.",
      "Google Identity Provider details: copy the SSO URL and Entity ID and download the certificate > Continue.",
      "Service provider details: ACS URL = {callbackUrl}; Entity ID = {spEntityId}; Name ID format EMAIL; Name ID Basic Information > Primary email > Continue.",
      "Attribute mapping (optional): Primary email -> email > Finish.",
      "User access: turn the app ON for everyone or for the right organizational units (changes can take up to 24 hours).",
    ],
    firebaseSteps: firebaseSaml("google-workspace"),
  },
];

export function fillGuide(step: string, v: { callbackUrl: string; spEntityId: string; appHost: string }): string {
  return step.replace(/\{callbackUrl\}/g, v.callbackUrl).replace(/\{spEntityId\}/g, v.spEntityId).replace(/\{appHost\}/g, v.appHost);
}
