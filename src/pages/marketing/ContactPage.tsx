/// <reference types="vite/client" />
import React, { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Alert, Button, Field, Input, Select, Textarea } from "../../ui";
import { Container, Eyebrow } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

const TOPICS = [
  { id: "sales", label: "Sales and plans" },
  { id: "pilot", label: "Enterprise pilot" },
  { id: "security", label: "Security" },
  { id: "support", label: "Product support" },
  { id: "other", label: "Something else" },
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

  const topicLabel = useMemo(() => TOPICS.find((t) => t.id === form.topic)?.label ?? "", [form.topic]);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (!form.name.trim()) next.name = "Enter your name.";
    if (!EMAIL_RE.test(form.email.trim())) next.email = "Enter a valid email address.";
    if (form.message.trim().length < 10) next.message = "Add a few more details (at least 10 characters).";
    setErrors(next);
    if (Object.keys(next).length) return;

    const subject = `[${topicLabel}] ${form.company.trim() || form.name.trim()}`;
    const body = [
      form.message.trim(),
      "",
      "---",
      `Name: ${form.name.trim()}`,
      `Email: ${form.email.trim()}`,
      form.company.trim() ? `Company: ${form.company.trim()}` : "",
      `Topic: ${topicLabel}`,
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
      <Container className="grid gap-12 lg:grid-cols-[1fr_1.2fr]">
        <div className="space-y-4">
          <Eyebrow>Contact</Eyebrow>
          <h1 className="text-[30px] font-semibold leading-tight tracking-tight text-fg sm:text-[40px]">Talk to the Aura team</h1>
          <p className="text-[15px] leading-relaxed text-fg-muted">
            Questions about plans, a pilot for your organisation, or security? Send us a note and we will reply by email.
          </p>
          <p className="text-[13px] leading-relaxed text-fg-subtle">
            This form does not send or store anything itself. It opens a draft in your email app, addressed to our team, so you can review it before sending.
          </p>
        </div>

        <form noValidate onSubmit={onSubmit} className="space-y-4 rounded-lg border border-line bg-panel p-5 sm:p-6">
          {!configured && (
            <Alert tone="warning" title="Email contact is not configured for this deployment">
              Set VITE_CONTACT_EMAIL to enable it. You can still compose your message here and copy it.
            </Alert>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={errors.name}>
              {(p) => <Input {...p} autoComplete="name" value={form.name} onChange={(e) => set("name", e.target.value)} />}
            </Field>
            <Field label="Work email" error={errors.email}>
              {(p) => <Input {...p} type="email" autoComplete="email" value={form.email} onChange={(e) => set("email", e.target.value)} />}
            </Field>
            <Field label="Company (optional)">
              {(p) => <Input {...p} autoComplete="organization" value={form.company} onChange={(e) => set("company", e.target.value)} />}
            </Field>
            <Field label="Topic">
              {(p) => (
                <Select {...p} value={form.topic} onChange={(e) => set("topic", e.target.value as TopicId)}>
                  {TOPICS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Message" error={errors.message} hint={form.topic === "security" ? "Please do not include exploit details until we reply with a secure channel." : undefined}>
            {(p) => <Textarea {...p} rows={6} value={form.message} onChange={(e) => set("message", e.target.value)} />}
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" size="lg">{configured ? "Open in email app" : "Compose message"}</Button>
            {configured && <span className="text-[12px] text-fg-subtle">Sends to {CONTACT_EMAIL}</span>}
          </div>

          {composed && (
            <div className="space-y-2 border-t border-line pt-4" aria-live="polite">
              <p className="text-[13px] text-fg">
                {configured
                  ? "Your email app should open with this draft. If it did not, copy the message instead."
                  : "Your message is ready. Copy it and send it through your usual channel with the Aura team."}
              </p>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-sidebar p-3 font-mono text-[12px] text-fg-muted">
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
