import React from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Activity, ArrowLeft, ArrowRight, Building2, Home, Layers, Mail, ShieldCheck, Tag } from "lucide-react";
import { Button, cn } from "../../ui";
import { Container, LinkButton } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

const LINKS: { to: string; title: string; text: string; icon: React.ReactNode; bar: string }[] = [
  { to: "/", title: "Home", text: "What Aura is, in two minutes.", icon: <Home size={16} />, bar: "bg-accent" },
  { to: "/product", title: "Product", text: "Every feature, and what is not shipped yet.", icon: <Layers size={16} />, bar: "bg-success" },
  { to: "/pricing", title: "Pricing", text: "Plans and limits.", icon: <Tag size={16} />, bar: "bg-warning" },
  { to: "/enterprise", title: "Enterprise", text: "Admin console and deployment.", icon: <Building2 size={16} />, bar: "bg-accent" },
  { to: "/security", title: "Security", text: "Controls in the product today.", icon: <ShieldCheck size={16} />, bar: "bg-danger" },
  { to: "/status", title: "Status", text: "Is the service up right now?", icon: <Activity size={16} />, bar: "bg-fg-subtle" },
];

export default function NotFoundPage() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  usePageMeta({ title: "Page not found", description: "This page does not exist.", path: pathname, noindex: true });
  const canGoBack = typeof window !== "undefined" && window.history.length > 1;

  return (
    <section className="py-14 sm:py-20">
      <Container className="max-w-4xl">
        <div className="overflow-hidden rounded-2xl border border-line bg-panel shadow-panel">
          <div className="h-[3px] bg-accent" aria-hidden />
          <div className="p-6 sm:p-10">
            <p className="font-mono text-[13px] text-fg-subtle">404</p>
            <h1 className="mt-2 text-[28px] font-semibold tracking-tight text-fg sm:text-[34px]">This page does not exist</h1>
            <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-fg-muted">
              Nothing lives at <code className="break-all rounded bg-sidebar px-1.5 py-0.5 font-mono text-[13px] text-fg">{pathname}</code>. The link may be out of date or mistyped.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              {canGoBack && (
                <Button size="lg" leadingIcon={<ArrowLeft size={14} />} onClick={() => navigate(-1)}>Go back</Button>
              )}
              <LinkButton to="/" variant="primary">Go home</LinkButton>
            </div>
          </div>
        </div>

        <h2 className="mb-3 mt-10 text-[13px] font-medium text-fg-muted">You might be looking for</h2>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {LINKS.map((l) => (
            <li key={l.to}>
              <Link
                to={l.to}
                className="group flex h-full flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-panel transition-colors hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <span className={cn("h-[3px]", l.bar)} aria-hidden />
                <span className="flex flex-1 items-start gap-3 p-4">
                  <span className="mt-0.5 text-accent" aria-hidden>{l.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 text-[14px] font-semibold text-fg">
                      {l.title}
                      <ArrowRight size={13} className="text-fg-subtle transition-transform motion-safe:group-hover:translate-x-0.5" aria-hidden />
                    </span>
                    <span className="mt-0.5 block text-[13px] text-fg-muted">{l.text}</span>
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-6 flex items-center gap-2 text-[13px] text-fg-muted">
          <Mail size={14} aria-hidden /> Followed a broken link from our site?{" "}
          <Link to="/contact?topic=support" className="text-accent hover:underline">Tell us</Link>
        </p>
      </Container>
    </section>
  );
}
