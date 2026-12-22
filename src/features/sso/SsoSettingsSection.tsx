import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Alert, Badge, Button, Dialog, Field, IconButton, Input, Panel, Segmented, Skeleton, Switch, Tabs } from "../../ui";
import { firebaseConfig } from "../auth/config";
import { authErrorCode, mapAuthError } from "../auth/errors";
import { SsoApiError, providerTypeOf, ssoAdminApi, ssoFirebaseError, type SsoProviderType, type SsoSettingsResponse } from "./api";
import { SETUP_GUIDES, fillGuide, type GuideId } from "./setupGuides";

/**
 * Admin console section: per-org SSO (SAML / OIDC via Firebase Identity Platform).
 * Mount inside the org admin console for OrgOwner/OrgAdmin: <SsoSettingsSection orgId={org.id} />.
 * The server enforces the role (403 for members); this component shows that as an error state.
 */
export function SsoSettingsSection({ orgId }: { orgId: string }) {
  const [data, setData] = useState<SsoSettingsResponse | null>(null);
  const [loadError, setLoadError] = useState<string>("");
  const [type, setType] = useState<SsoProviderType>("saml");
  const [providerId, setProviderId] = useState("");
  const [domains, setDomains] = useState<string[]>([]);
  const [newDomain, setNewDomain] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [enforce, setEnforce] = useState(false);
  const [confirmEnforce, setConfirmEnforce] = useState(false);
  const [busy, setBusy] = useState<null | "save" | "test" | `verify:${string}`>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [guide, setGuide] = useState<GuideId>("okta");

  const apply = (r: SsoSettingsResponse) => {
    setData(r);
    setType(r.config.type);
    setProviderId(r.config.providerId);
    setDomains(r.config.domains.map((d) => d.domain));
    setEnabled(r.config.providerId ? r.config.enabled : true);
    setEnforce(r.config.enforce);
  };

  const load = useCallback(async () => {
    setLoadError("");
    try {
      apply(await ssoAdminApi.get(orgId));
    } catch (e) {
      setLoadError(e instanceof SsoApiError ? e.message : "Could not load SSO settings.");
    }
  }, [orgId]);
  useEffect(() => {
    void load();
  }, [load]);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const vars = useMemo(
    () => ({
      callbackUrl: firebaseConfig.authDomain ? `https://${firebaseConfig.authDomain}/__/auth/handler` : "https://<your-firebase-auth-domain>/__/auth/handler",
      spEntityId: origin || "https://<your-app-domain>",
      appHost: origin ? new URL(origin).host : "<your-app-domain>",
    }),
    [origin],
  );

  const providerError = providerId && providerTypeOf(providerId) !== type ? `Provider ID must start with "${type}." exactly as shown in the Firebase console.` : "";
  const saved = data?.config;
  const dirty =
    !!saved &&
    (saved.type !== type || saved.providerId !== providerId || saved.enabled !== enabled || saved.enforce !== enforce || saved.domains.map((d) => d.domain).join(",") !== domains.join(","));
  const testedCurrent = !!saved?.lastTest && saved.lastTest.providerId === providerId && saved.providerId === providerId;

  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(kind);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof SsoApiError) setError(e.message);
      else {
        const code = authErrorCode(e);
        if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") setError("The test sign-in window was closed before finishing.");
        else setError(ssoFirebaseError(code) ?? mapAuthError(e).message);
      }
    } finally {
      setBusy(null);
    }
  };

  const save = (enforceValue = enforce) =>
    run("save", async () => {
      try {
        const r = await ssoAdminApi.save(orgId, { type, providerId: providerId.trim(), domains, enabled, enforce: enforceValue });
        apply(r);
        setNotice("SSO settings saved.");
      } catch (e) {
        // A refused enforce (no verified domain / no test sign-in) must not stay switched on in the form.
        if (enforceValue && !saved?.enforce) setEnforce(false);
        throw e;
      }
    });

  const addDomain = () => {
    const d = newDomain.trim().toLowerCase().replace(/^@/, "");
    if (!d) return;
    if (!/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) return setError(`"${d}" is not a valid domain.`);
    if (!domains.includes(d)) setDomains([...domains, d]);
    setNewDomain("");
    setError("");
  };

  const testSignIn = () =>
    run("test", async () => {
      const { testSsoSignIn } = await import("./signIn");
      const t = await testSsoSignIn(providerId.trim());
      const r = await ssoAdminApi.test(orgId, t.idToken);
      apply(r);
      setNotice(`Test sign-in succeeded as ${r.email} through ${r.providerId}.`);
    });

  if (loadError) {
    return (
      <Panel className="p-4">
        <Alert tone="danger" title="Single sign-on settings are unavailable" action={<Button size="sm" onClick={load}>Retry</Button>}>
          {loadError}
        </Alert>
      </Panel>
    );
  }
  if (!data) {
    return (
      <Panel className="space-y-3 p-4" aria-busy>
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </Panel>
    );
  }

  const guideData = SETUP_GUIDES.find((g) => g.id === guide)!;
  const domainView = (d: string) => saved?.domains.find((x) => x.domain === d) ?? null;

  return (
    <section className="space-y-4" aria-labelledby="sso-settings-title">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="sso-settings-title" className="text-[16px] font-semibold">Single sign-on</h2>
          <p className="mt-0.5 text-[13px] text-fg-muted">
            Let members sign in through your identity provider with SAML or OpenID Connect (Firebase Identity Platform).
          </p>
        </div>
        <Badge tone={data.configured ? (saved?.enforce ? "accent" : "success") : "neutral"}>
          {data.configured ? (saved?.enforce ? "Enforced" : "Active") : "Not configured"}
        </Badge>
      </div>

      {error && <Alert tone="danger" title={error} />}
      {notice && <Alert tone="success" title={notice} />}

      <Panel className="space-y-4 p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[13px] font-medium">Enable SSO</p>
            <p className="text-[12px] text-fg-muted">Shows "Continue with SSO" for your verified domains.</p>
          </div>
          <Switch checked={enabled} onChange={(v) => { setEnabled(v); if (!v) setEnforce(false); }} label="Enable single sign-on" />
        </div>

        <div className="grid gap-4 sm:grid-cols-[auto,1fr]">
          <Field label="Protocol">
            {() => (
              <Segmented
                items={[{ id: "saml", label: "SAML" }, { id: "oidc", label: "OIDC" }]}
                value={type}
                onChange={(v) => setType(v as SsoProviderType)}
              />
            )}
          </Field>
          <Field label="Firebase provider ID" error={providerError || undefined} hint={`As listed in Firebase Authentication, e.g. ${type}.acme`}>
            {(p) => <Input {...p} className="font-mono" value={providerId} onChange={(e) => setProviderId(e.target.value.trim())} placeholder={`${type}.acme`} spellCheck={false} />}
          </Field>
        </div>

        <div className="space-y-2">
          <p className="text-[12px] font-medium text-fg-muted">Email domains</p>
          {domains.length === 0 && <p className="text-[12px] text-fg-subtle">No domains yet. Add the domain your members' work emails use.</p>}
          <ul className="space-y-2">
            {domains.map((d) => {
              const v = domainView(d);
              return (
                <li key={d} className="rounded-md border border-line px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className="flex-1 font-mono text-[13px]">{d}</span>
                    {v?.verified ? <Badge tone="success">Verified</Badge> : v ? <Badge tone="warning">Unverified</Badge> : <Badge>Not saved</Badge>}
                    {v && !v.verified && (
                      <Button size="sm" loading={busy === `verify:${d}`} disabled={!!busy || dirty} onClick={() => run(`verify:${d}`, async () => {
                        apply(await ssoAdminApi.verifyDomain(orgId, d));
                        setNotice(`${d} verified.`);
                      })}>
                        Verify
                      </Button>
                    )}
                    <IconButton label={`Remove ${d}`} size="sm" variant="ghost" disabled={!!busy} onClick={() => setDomains(domains.filter((x) => x !== d))}>
                      <Trash2 size={14} />
                    </IconButton>
                  </div>
                  {v && !v.verified && (
                    <p className="mt-1.5 text-[12px] text-fg-muted">
                      Add a DNS TXT record on <span className="font-mono">{d}</span> with the value{" "}
                      <code className="select-all rounded bg-sidebar px-1 font-mono text-[12px] text-fg">{data.txtRecordPrefix}{v.token}</code>, then select Verify.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex gap-2">
            <Input
              aria-label="Add email domain"
              placeholder="company.com"
              value={newDomain}
              onChange={(e) => setNewDomain(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addDomain(); } }}
            />
            <Button leadingIcon={<Plus size={14} />} onClick={addDomain} disabled={!newDomain.trim()}>Add</Button>
          </div>
        </div>

        <div className="flex items-start justify-between gap-3 border-t border-line pt-4">
          <div>
            <p className="text-[13px] font-medium">Require SSO</p>
            <p className="text-[12px] text-fg-muted">
              Password and Google sign-ins from verified domains are rejected by the server. Needs a verified domain and a successful Test sign-in first.
            </p>
            {saved?.lastTest && (
              <p className="mt-1 text-[12px] text-fg-subtle">
                Last test: {saved.lastTest.email} via {saved.lastTest.providerId}, {new Date(saved.lastTest.at).toLocaleString()}
              </p>
            )}
          </div>
          <Switch
            checked={enforce}
            disabled={!enabled}
            onChange={(v) => (v ? setConfirmEnforce(true) : setEnforce(false))}
            label="Require single sign-on"
          />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
          <Button
            variant="secondary"
            loading={busy === "test"}
            disabled={!!busy || !saved?.providerId || dirty || !!providerError}
            onClick={testSignIn}
            title={dirty ? "Save first" : undefined}
          >
            Test sign-in
          </Button>
          <Button variant="primary" loading={busy === "save"} disabled={!!busy || !providerId || !!providerError || !dirty && !!saved?.providerId} onClick={() => save()}>
            Save
          </Button>
        </div>
        {!testedCurrent && enforce && <p className="text-right text-[12px] text-warning">Run Test sign-in with this provider before enforcing.</p>}
      </Panel>

      <Panel className="space-y-3 p-4">
        <div>
          <h3 className="text-[14px] font-semibold">Setup guide</h3>
          <p className="text-[12px] text-fg-muted">
            Callback (ACS) URL <code className="select-all font-mono text-fg">{vars.callbackUrl}</code>, SP entity ID{" "}
            <code className="select-all font-mono text-fg">{vars.spEntityId}</code>
          </p>
        </div>
        <Tabs items={SETUP_GUIDES.map((g) => ({ id: g.id, label: g.label }))} value={guide} onChange={(v) => setGuide(v as GuideId)} />
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-fg-muted">In {guideData.label}</p>
            <ol className="list-decimal space-y-1.5 pl-5 text-[13px]">
              {guideData.idpSteps.map((s, i) => <li key={i}>{fillGuide(s, vars)}</li>)}
            </ol>
          </div>
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-fg-muted">In the Firebase console</p>
            <ol className="list-decimal space-y-1.5 pl-5 text-[13px]">
              {guideData.firebaseSteps.map((s, i) => <li key={i}>{fillGuide(s, vars)}</li>)}
            </ol>
          </div>
        </div>
      </Panel>

      <Dialog
        open={confirmEnforce}
        onClose={() => setConfirmEnforce(false)}
        title="Require single sign-on?"
        description="Members with a verified-domain email will only be able to use Aura after signing in through your identity provider."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmEnforce(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmEnforce(false);
                setEnforce(true);
                void save(true);
              }}
            >
              Require SSO
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-fg-muted">
          Existing password and Google sessions from {saved?.domains.filter((d) => d.verified).map((d) => d.domain).join(", ") || "your verified domains"} stop working
          for API calls. Keep a break-glass account outside these domains (or in AURA_SSO_BREAK_GLASS_EMAILS) in case your identity provider is unavailable.
        </p>
      </Dialog>
    </section>
  );
}
