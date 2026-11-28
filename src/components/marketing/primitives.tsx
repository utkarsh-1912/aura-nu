import React, { Suspense, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check } from "lucide-react";
import { cn } from "../../ui";
import { prefetchAuth } from "../../features/auth/prefetch";

/** Hover/focus handlers that warm the sign-in/sign-up chunk (dynamic import only; no Firebase in marketing chunks). */
export const isAuthPath = (to: string) => /^\/(login|register)(\?|$)/.test(to);
export const authPrefetchProps = (to: string) =>
  isAuthPath(to) ? { onMouseEnter: prefetchAuth, onFocus: prefetchAuth, onTouchStart: prefetchAuth } : {};

/** Shared building blocks for marketing pages. Tokens only; no raw colors. */

export function Container({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("mx-auto w-full max-w-6xl px-4 sm:px-6", className)}>{children}</div>;
}

export function Section({ id, className, children, bordered = true }: { id?: string; className?: string; children: React.ReactNode; bordered?: boolean }) {
  return (
    <section id={id} className={cn("py-16 sm:py-24", bordered && "border-t border-line", className)}>
      <Container>{children}</Container>
    </section>
  );
}

export function Eyebrow({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn("text-[12px] font-medium uppercase tracking-[0.08em] text-accent", className)}>{children}</p>;
}

export function SectionHeading({
  eyebrow,
  title,
  description,
  align = "left",
  as: H = "h2",
}: {
  eyebrow?: string;
  title: string;
  description?: React.ReactNode;
  align?: "left" | "center";
  as?: "h1" | "h2";
}) {
  return (
    <div className={cn("max-w-2xl space-y-3", align === "center" && "mx-auto text-center")}>
      {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
      <H className={cn("font-semibold tracking-tight text-fg text-balance", H === "h1" ? "text-[32px] leading-[1.15] sm:text-[44px]" : "text-[24px] leading-tight sm:text-[30px]")}>
        {title}
      </H>
      {description && <p className="text-[15px] leading-relaxed text-fg-muted sm:text-[16px]">{description}</p>}
    </div>
  );
}

/** Page hero used by inner marketing pages. */
export function PageHero({ eyebrow, title, description, actions }: { eyebrow: string; title: string; description: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section className="pt-14 pb-12 sm:pt-20 sm:pb-16">
      <Container>
        <SectionHeading as="h1" eyebrow={eyebrow} title={title} description={description} />
        {actions && <div className="mt-7 flex flex-wrap items-center gap-3">{actions}</div>}
      </Container>
    </section>
  );
}

export function FeatureCard({
  icon,
  title,
  children,
  status,
  className,
}: {
  icon?: React.ReactNode;
  title: string;
  children: React.ReactNode;
  /** Shown as a small qualifier, e.g. "In development". */
  status?: string;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-3 rounded-lg border border-line bg-panel p-5", className)}>
      <div className="flex items-center justify-between gap-2">
        {icon && <span className="flex h-8 w-8 items-center justify-center rounded-md bg-accent-soft text-accent" aria-hidden>{icon}</span>}
        {status && <span className="rounded-full border border-line px-2 py-0.5 text-[11px] font-medium text-fg-muted">{status}</span>}
      </div>
      <h3 className="text-[15px] font-semibold text-fg">{title}</h3>
      <div className="text-[14px] leading-relaxed text-fg-muted">{children}</div>
    </div>
  );
}

export function CheckList({ items, className }: { items: React.ReactNode[]; className?: string }) {
  return (
    <ul className={cn("space-y-2.5", className)}>
      {items.map((it, i) => (
        <li key={i} className="flex gap-2.5 text-[14px] leading-relaxed text-fg-muted">
          <Check size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden />
          <span>{it}</span>
        </li>
      ))}
    </ul>
  );
}

/** Link styled like the design-system Button (Buttons cannot wrap router links). */
export function LinkButton({
  to,
  variant = "secondary",
  size = "lg",
  className,
  children,
}: {
  to: string;
  variant?: "primary" | "secondary" | "ghost";
  size?: "md" | "lg";
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      to={to}
      {...authPrefetchProps(to)}
      className={cn(
        "inline-flex items-center justify-center gap-2 font-medium whitespace-nowrap transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        size === "lg" ? "h-10 px-4 text-[14px] rounded-lg" : "h-8 px-3 text-[13px] rounded-md",
        variant === "primary" && "bg-accent text-accent-fg hover:bg-accent-hover shadow-soft",
        variant === "secondary" && "bg-panel text-fg border border-line hover:bg-hover hover:border-line-strong shadow-soft",
        variant === "ghost" && "text-fg-muted hover:text-fg hover:bg-hover",
        className,
      )}
    >
      {children}
    </Link>
  );
}

/** Closing call to action shared by every page. */
export function CtaBand({ title = "Start with a free workspace", description = "Create an account to get a private workspace. No card required." }: { title?: string; description?: string }) {
  return (
    <section className="border-t border-line bg-sidebar py-16 sm:py-20">
      <Container className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
        <div className="space-y-2">
          <h2 className="text-[22px] font-semibold tracking-tight text-fg sm:text-[26px]">{title}</h2>
          <p className="text-[15px] text-fg-muted">{description}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <LinkButton to="/register" variant="primary">Start free</LinkButton>
          <LinkButton to="/demo">See the demo</LinkButton>
        </div>
      </Container>
    </section>
  );
}

/**
 * Mounts a lazily loaded section only when it approaches the viewport, so below-the-fold
 * code is neither downloaded nor rendered on first paint. Reserves height to avoid layout shift.
 */
export function Deferred({ children, minHeight = 600 }: { children: React.ReactNode; minHeight?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (show || !ref.current) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShow(true);
          obs.disconnect();
        }
      },
      { rootMargin: "400px 0px" },
    );
    obs.observe(ref.current);
    return () => obs.disconnect();
  }, [show]);
  const placeholder = <div style={{ minHeight }} aria-hidden />;
  return <div ref={ref}>{show ? <Suspense fallback={placeholder}>{children}</Suspense> : placeholder}</div>;
}
