/// <reference types="vite/client" />
import React, { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Building2, CircleHelp, LifeBuoy, MessageSquare, ShieldCheck } from "lucide-react";
import { Alert, Button, Field, Input, Textarea, cn } from "../../ui";
import { Container, Eyebrow } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

const TOPICS = [
  { id: "sales", label: "Sales and plans", icon: <MessageSquare size={15} />, hint: "Team size, which plan you are considering, and any requirements." },
  { id: "pilot", label: "Enterprise pilot", icon: <Building2 size={15} />, hint: "Your organisation, identity provider (for SCIM), AI policy needs and timeline." },
  { id: "security", label: "Security", icon: <ShieldCheck size={15} />, hint: "Please do not include exploit details until we reply with a secure channel." },
  { id: "support", label: "Product support", icon: <LifeBuoy size={15} />, hint: "What you expected, what happened, and your browser or device." },
  { id: "other", label: "Something else", icon: <CircleHelp size={15} />, hint: "" },
] as const;
type TopicId = (typeof TOPICS)[number]["id"];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Configured per deployment. When unset we say so instead of inventing an address. */
const CONTACT_EMAIL: string = ((import.meta.env.VITE_CONTACT_EMAIL as string | undefined) ?? "").trim();

export default function ContactPage() {
  usePageMeta({
    title: "Contact",
    description: "Contact the Aura team about plans, an enterprise pilot, security questions or support.",
    path: "/contact",
  });
  const [params] = useSearchParams();
  const initialTopic = (TOPICS.find((t) => t.id === params.get("topic"))?.id ?? "sales") as TopicId;
  const [form, setForm] = useState({ name: "", email: "", company: "", topic: initialTopic, message: "" });
  const [errors, setErrors] = useState<Partial<Record<keyof typeof form, string>>>({});
  const [composed, setComposed] = useState<{ subject: string; body: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const configured = EMAIL_RE.test(CONTACT_EMAIL);

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const topic = useMemo(() => TOPICS.find((t) => t.id === form.topic) ?? TOPICS[0], [form.topic]);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (!form.name.trim()) next.name = "Enter your name.";
    if (!EMAIL_RE.test(form.email.trim())) next.email = "Enter a valid email address.";
    if (form.message.trim().length < 10) next.message = "Add a few more details (at least 10 characters).";
    setErrors(next);
    if (Object.keys(next).length) return;

    const subject = `[${topic.label}] ${form.company.trim() || form.name.trim()}`;
    const body = [
      form.message.trim(),
      "",
      "---",
      `Name: ${form.name.trim()}`,
      `Email: ${form.email.trim()}`,
      form.company.trim() ? `Company: ${form.company.trim()}` : "",
      `Topic: ${topic.label}`,
    ]
      .filter((l, i, a) => l !== "" || a[i - 1] !== "")
      .join("\n");
    setComposed({ subject, body });
    setCopied(false);
    if (configured) {
      window.location.href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    }
  };

  const copy = async () => {
    if (!composed) return;
    try {
      await navigator.clipboard.writeText(`Subject: ${composed.subject}\n\n${composed.body}`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="py-14 sm:py-20">
      <Container className="grid gap-8 lg:grid-cols-[1fr_1.35fr] lg:gap-12">
        <div className="space-y-6">
          <div className="space-y-4">
            <Eyebrow>Contact</Eyebrow>
            <h1 className="text-[30px] font-semibold leading-tight tracking-tight text-fg sm:text-[40px]">Talk to the Aura team</h1>
            <p className="text-[15px] leading-relaxed text-fg-muted">
              Questions about plans, a pilot for your organisation, security, or the product? Write to us and we will reply by email.
            </p>
          </div>
          <div className="overflow-hidden rounded-2xl border border-line bg-panel shadow-panel">
            <div className="h-[3px] bg-accent" aria-hidden />
            <dl className="divide-y divide-line text-[13px]">
              <div className="px-5 py-4">
                <dt className="font-medium text-fg">What happens when you send</dt>
                <dd className="mt-1 leading-relaxed text-fg-muted">
                  This form does not send or store anything itself. It opens a draft in your email app, addressed to our team, so you can review it first.
                </dd>
              </div>
              <div className="px-5 py-4">
                <dt className="font-medium text-fg">When to expect a reply</dt>
                <dd className="mt-1 leading-relaxed text-fg-muted">
                  A person reads every message and replies from our team's address. We are a small team, so we do not promise a response time.
                </dd>
              </div>
              <div className="px-5 py-4">
                <dt className="font-medium text-fg">Security reports</dt>
                <dd className="mt-1 leading-relaxed text-fg-muted">Choose the Security topic and leave exploit details out of the first message.</dd>
              </div>
            </dl>
          </div>
        </div>

        <form noValidate onSubmit={onSubmit} className="space-y-5 rounded-2xl border border-line bg-panel p-5 shadow-panel sm:p-7">
          {!configured && (
            <Alert tone="warning" title="Email contact is not configured for this deployment">
              Set VITE_CONTACT_EMAIL to enable it. You can still compose your message here and copy it.
            </Alert>
          )}

          <fieldset>
            <legend className="mb-2 text-[13px] font-medium text-fg">Topic</legend>
            <div className="flex flex-wrap gap-2">
              {TOPICS.map((t) => {
                const on = form.topic === t.id;
                return (
                  <label
                    key={t.id}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] transition-colors",
                      "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
                      on ? "border-accent bg-accent-soft font-medium text-accent" : "border-line text-fg-muted hover:bg-hover hover:text-fg",
                    )}
                  >
                    <input type="radio" name="topic" value={t.id} checked={on} onChange={() => set("topic", t.id)} className="sr-only" />
                    <span aria-hidden>{t.icon}</span>
                    {t.label}
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={errors.name}>
              {(p) => <Input {...p} autoComplete="name" value={form.name} onChange={(e) => set("name", e.target.value)} />}
            </Field>
            <Field label="Work email" error={errors.email}>
              {(p) => <Input {...p} type="email" autoComplete="email" value={form.email} onChange={(e) => set("email", e.target.value)} />}
            </Field>
          </div>
          <Field label="Company (optional)">
            {(p) => <Input {...p} autoComplete="organization" value={form.company} onChange={(e) => set("company", e.target.value)} />}
          </Field>
          <Field label="Message" error={errors.message} hint={topic.hint || undefined}>
            {(p) => <Textarea {...p} rows={6} value={form.message} onChange={(e) => set("message", e.target.value)} />}
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" size="lg">{configured ? "Open in email app" : "Compose message"}</Button>
            {configured && <span className="text-[12px] text-fg-subtle">Addressed to {CONTACT_EMAIL}</span>}
          </div>

          {composed && (
            <div className="space-y-2 border-t border-line pt-4" aria-live="polite">
              <p className="text-[13px] text-fg">
                {configured
                  ? "Your email app should open with this draft. If it did not, copy the message instead."
                  : "Your message is ready. Copy it and send it through your usual channel with the Aura team."}
              </p>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-sidebar p-3 font-mono text-[12px] text-fg-muted">
                {`Subject: ${composed.subject}\n\n${composed.body}`}
              </pre>
              <Button size="sm" onClick={copy}>{copied ? "Copied" : "Copy message"}</Button>
            </div>
          )}
        </form>
      </Container>
    </section>
  );
}
