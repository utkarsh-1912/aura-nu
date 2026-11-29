import React, { Suspense, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check, ChevronDown, Minus } from "lucide-react";
import { cn } from "../../ui";
import { prefetchAuth } from "../../features/auth/prefetch";

/** Hover/focus handlers that warm the sign-in/sign-up chunk (dynamic import only; no Firebase in marketing chunks). */
export const isAuthPath = (to: string) => /^\/(login|register)(\?|$)/.test(to);
export const authPrefetchProps = (to: string) =>
  isAuthPath(to) ? { onMouseEnter: prefetchAuth, onFocus: prefetchAuth, onTouchStart: prefetchAuth } : {};

/**
 * Shared building blocks for marketing pages (v2, "floating workspace" language).
 * The page sits on `bg-canvas`; content lives in floating `rounded-2xl` panels with `shadow-panel`.
 * Tokens only; no raw colors. See docs/handoff/marketing-v2-foundation.md for usage.
 */

/** Panel chrome shared by every floating surface on the marketing site. */
export const PANEL_CLASS = "rounded-2xl border border-line bg-panel shadow-panel";

export function Container({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("mx-auto w-full max-w-6xl px-4 sm:px-6", className)}>{children}</div>;
}

export type SectionTone = "canvas" | "surface" | "panel";

/**
 * Vertical page section. Default tone is the canvas (transparent: the layout paints `bg-canvas`).
 * `tone="surface"` paints a full-width neutral band; `tone="panel"` wraps the content in one floating panel.
 * `bordered` (legacy prop, now default false) draws a hairline above the section.
 */
export function Section({
  id,
  className,
  children,
  bordered = false,
  tone = "canvas",
  containerClassName,
}: {
  id?: string;
  className?: string;
  children: React.ReactNode;
  bordered?: boolean;
  tone?: SectionTone;
  containerClassName?: string;
}) {
  return (
    <section
      id={id}
      className={cn("scroll-mt-16 py-14 sm:py-20", bordered && "border-t border-line", tone === "surface" && "bg-surface", className)}
    >
      <Container className={containerClassName}>
        {tone === "panel" ? <div className={cn(PANEL_CLASS, "p-6 sm:p-10")}>{children}</div> : children}
      </Container>
    </section>
  );
}

/** Small uppercase label above a heading, drawn as a pill so the accent text keeps 4.5:1 on the canvas. */
export function Eyebrow({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p
      className={cn(
        "inline-flex h-6 w-fit items-center rounded-full border border-line bg-panel px-2.5 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-accent",
        className,
      )}
    >
      {children}
    </p>
  );
}

export function SectionHeading({
  eyebrow,
  title,
  description,
  align = "left",
  as: H = "h2",
  actions,
  className,
}: {
  eyebrow?: string;
  title: string;
  description?: React.ReactNode;
  align?: "left" | "center";
  as?: "h1" | "h2";
  /** Optional buttons/links under the description. */
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex max-w-2xl flex-col gap-3", align === "center" && "mx-auto items-center text-center", className)}>
      {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
      <H
        className={cn(
          "font-semibold tracking-tight text-fg text-balance",
          H === "h1" ? "text-[32px] leading-[1.12] sm:text-[46px]" : "text-[25px] leading-tight sm:text-[32px]",
        )}
      >
        {title}
      </H>
      {description && <p className="text-[15px] leading-relaxed text-fg-muted text-pretty sm:text-[16.5px]">{description}</p>}
      {actions && <div className={cn("mt-3 flex flex-wrap items-center gap-3", align === "center" && "justify-center")}>{actions}</div>}
    </div>
  );
}

/** Page hero used by inner marketing pages. `aside` (optional) renders a visual beside the copy on large screens. */
export function PageHero({
  eyebrow,
  title,
  description,
  actions,
  aside,
}: {
  eyebrow: string;
  title: string;
  description: React.ReactNode;
  actions?: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <section className="pt-12 pb-10 sm:pt-20 sm:pb-14">
      <Container className={cn(aside && "grid gap-10 lg:grid-cols-[1.05fr_1fr] lg:items-center")}>
        <div>
          <SectionHeading as="h1" eyebrow={eyebrow} title={title} description={description} />
          {actions && <div className="mt-7 flex flex-wrap items-center gap-3">{actions}</div>}
        </div>
        {aside && <div className="min-w-0">{aside}</div>}
      </Container>
    </section>
  );
}

/** Floating rounded panel (canvas language). Use for any boxed content. */
export function FloatingPanel({
  as: Tag = "div",
  className,
  children,
  padded = true,
  ...rest
}: {
  as?: "div" | "section" | "article" | "aside" | "li" | "figure";
  className?: string;
  children: React.ReactNode;
  padded?: boolean;
} & Omit<React.HTMLAttributes<HTMLElement>, "className" | "children">) {
  return (
    <Tag className={cn(PANEL_CLASS, padded && "p-5 sm:p-6", className)} {...rest}>
      {children}
    </Tag>
  );
}

/** Small neutral qualifier such as "Rolling out" or "In development". */
export function StatusPill({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full border border-line bg-surface px-2.5 text-[11.5px] font-medium text-fg-muted", className)}>
      {children}
    </span>
  );
}

function IconTile({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent" aria-hidden>
      {children}
    </span>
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
    <div className={cn(PANEL_CLASS, "flex flex-col gap-3 p-5", className)}>
      {(icon || status) && (
        <div className="flex items-center justify-between gap-2">
          {icon ? <IconTile>{icon}</IconTile> : <span />}
          {status && <StatusPill>{status}</StatusPill>}
        </div>
      )}
      <h3 className="text-[15.5px] font-semibold text-fg">{title}</h3>
      <div className="text-[14px] leading-relaxed text-fg-muted">{children}</div>
    </div>
  );
}

/** Responsive bento grid: 1 column on phones, 2 on tablets, 3 (or 4 with `cols={4}`) on desktop. */
export function BentoGrid({ children, className, cols = 3 }: { children: React.ReactNode; className?: string; cols?: 3 | 4 }) {
  return (
    <div className={cn("grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4", cols === 3 ? "lg:grid-cols-3" : "lg:grid-cols-4", className)}>
      {children}
    </div>
  );
}

/**
 * One bento cell. `span="wide"` takes two columns from tablet up, `"tall"` two rows on desktop, `"full"` the whole row.
 * `visual` (optional, decorative) renders under the text, inset in a canvas well.
 */
export function BentoCard({
  icon,
  title,
  children,
  status,
  visual,
  span = "default",
  footer,
  className,
}: {
  icon?: React.ReactNode;
  title: string;
  children: React.ReactNode;
  status?: string;
  visual?: React.ReactNode;
  span?: "default" | "wide" | "tall" | "full";
  footer?: React.ReactNode;
  className?: string;
}) {
  return (
    <article
      className={cn(
        PANEL_CLASS,
        "flex min-w-0 flex-col gap-3 p-5 sm:p-6",
        span === "wide" && "sm:col-span-2",
        span === "tall" && "lg:row-span-2",
        span === "full" && "sm:col-span-full",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        {icon ? <IconTile>{icon}</IconTile> : <span />}
        {status && <StatusPill>{status}</StatusPill>}
      </div>
      <h3 className="text-[16px] font-semibold tracking-tight text-fg">{title}</h3>
      <div className="text-[14px] leading-relaxed text-fg-muted">{children}</div>
      {visual && (
        <div className="mt-auto pt-2" aria-hidden="true">
          <div className="overflow-hidden rounded-lg bg-canvas p-3">{visual}</div>
        </div>
      )}
      {footer && <div className="mt-auto pt-1">{footer}</div>}
    </article>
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
        size === "lg" ? "h-11 px-5 text-[14px] rounded-md" : "h-9 px-3.5 text-[13px] rounded-md",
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

/** Closing call to action shared by every page: one floating panel on the canvas. */
export function CtaBand({
  title = "Start with a free workspace",
  description = "Create an account to get a private workspace. No card required.",
  actions,
}: {
  title?: string;
  description?: string;
  /** Replaces the default "Start free" + "See the demo" buttons. */
  actions?: React.ReactNode;
}) {
  return (
    <section className="py-14 sm:py-20">
      <Container>
        <div className={cn(PANEL_CLASS, "flex flex-col items-start justify-between gap-6 p-7 sm:p-10 md:flex-row md:items-center")}>
          <div className="max-w-xl space-y-2">
            <h2 className="text-balance text-[24px] font-semibold tracking-tight text-fg sm:text-[28px]">{title}</h2>
            <p className="text-[15px] leading-relaxed text-fg-muted">{description}</p>
          </div>
          <div className="flex flex-wrap gap-3">
            {actions ?? (
              <>
                <LinkButton to="/register" variant="primary">Start free</LinkButton>
                <LinkButton to="/demo">See the demo</LinkButton>
              </>
            )}
          </div>
        </div>
      </Container>
    </section>
  );
}

export interface ComparisonRow {
  label: string;
  /** One value per column: true = has it, false = does not, string = qualified answer. */
  values: (boolean | string)[];
  note?: string;
}

function ComparisonValue({ v }: { v: boolean | string }) {
  if (v === true)
    return (
      <span className="inline-flex items-center gap-1.5 text-fg">
        <Check size={16} className="text-success" aria-hidden />
        <span className="sr-only">Yes</span>
      </span>
    );
  if (v === false)
    return (
      <span className="inline-flex items-center text-fg-muted">
        <Minus size={16} aria-hidden />
        <span className="sr-only">No</span>
      </span>
    );
  return <span className="text-[13px] text-fg-muted">{v}</span>;
}

/**
 * Accessible comparison table in a floating panel. The first column is the row label; the first
 * value column is highlighted (usually Aura). Scrolls inside its panel on very narrow screens.
 */
export function ComparisonTable({
  caption,
  columns,
  rows,
  footnote,
  className,
}: {
  caption: string;
  columns: string[];
  rows: ComparisonRow[];
  footnote?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn(PANEL_CLASS, "overflow-hidden", className)}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[420px] border-collapse text-left">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className="px-4 py-3.5 text-[12.5px] font-medium text-fg-muted sm:px-6">Capability</th>
              {columns.map((c, i) => (
                <th key={c} scope="col" className={cn("w-[24%] px-3 py-3.5 text-[13px] font-semibold sm:px-5", i === 0 ? "bg-accent-soft text-accent" : "text-fg")}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className="border-b border-line last:border-0">
                <th scope="row" className="px-4 py-3.5 align-top font-normal sm:px-6">
                  <span className="block text-[14px] font-medium text-fg">{r.label}</span>
                  {r.note && <span className="mt-0.5 block text-[12.5px] leading-relaxed text-fg-muted">{r.note}</span>}
                </th>
                {r.values.map((v, i) => (
                  <td key={i} className={cn("px-3 py-3.5 align-top sm:px-5", i === 0 && "bg-accent-soft/60")}>
                    <ComparisonValue v={v} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {footnote && <p className="border-t border-line px-4 py-3 text-[12.5px] leading-relaxed text-fg-muted sm:px-6">{footnote}</p>}
    </div>
  );
}

export interface FaqItem {
  q: string;
  a: React.ReactNode;
}

/** FAQ accordion built on native <details>: keyboard and screen-reader support for free, works without JS. */
export function FaqList({ items, className }: { items: FaqItem[]; className?: string }) {
  return (
    <div className={cn(PANEL_CLASS, "divide-y divide-line", className)}>
      {items.map((it) => (
        <details key={it.q} className="group px-5 sm:px-6">
          <summary
            className={cn(
              "flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-[15px] font-medium text-fg",
              "rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden",
            )}
          >
            {it.q}
            <ChevronDown size={16} className="shrink-0 text-fg-muted motion-safe:transition-transform group-open:rotate-180" aria-hidden />
          </summary>
          <div className="pb-5 text-[14px] leading-relaxed text-fg-muted">{it.a}</div>
        </details>
      ))}
    </div>
  );
}

export interface BuiltForItem {
  icon?: React.ReactNode;
  label: string;
  detail?: string;
}

/** Logo-free "built for" strip: roles and use cases, never company names. */
export function BuiltForStrip({ title = "Built for", items, className }: { title?: string; items: BuiltForItem[]; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5", className)}>
      <p className="shrink-0 text-[13px] font-medium text-fg-muted">{title}</p>
      <ul className="flex flex-wrap gap-2">
        {items.map((it) => (
          <li
            key={it.label}
            title={it.detail}
            className="inline-flex h-9 items-center gap-2 rounded-full border border-line bg-panel px-3.5 text-[13px] font-medium text-fg shadow-soft"
          >
            {it.icon && <span className="text-accent" aria-hidden>{it.icon}</span>}
            {it.label}
          </li>
        ))}
      </ul>
    </div>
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
