import React, { Suspense, useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Menu as MenuIcon, Moon, Sun, X } from "lucide-react";
import { IconButton, Logo, Spinner, cn } from "../../ui";
import { Container, LinkButton, authPrefetchProps } from "./primitives";

export interface MarketingLayoutProps {
  theme: "light" | "dark";
  onSetTheme: (t: "light" | "dark" | "system") => void;
}

const NAV = [
  { to: "/product", label: "Product" },
  { to: "/enterprise", label: "Enterprise" },
  { to: "/security", label: "Security" },
  { to: "/pricing", label: "Pricing" },
];

const FOOTER: { heading: string; links: { to: string; label: string }[] }[] = [
  {
    heading: "Product",
    links: [
      { to: "/product", label: "Overview" },
      { to: "/demo", label: "Interactive demo" },
      { to: "/pricing", label: "Pricing" },
      { to: "/status", label: "Status" },
    ],
  },
  {
    heading: "Company",
    links: [
      { to: "/enterprise", label: "Enterprise" },
      { to: "/security", label: "Security" },
      { to: "/contact", label: "Contact" },
    ],
  },
  {
    heading: "Account",
    links: [
      { to: "/login", label: "Sign in" },
      { to: "/register", label: "Create account" },
    ],
  },
  {
    heading: "Legal",
    links: [
      { to: "/privacy", label: "Privacy" },
      { to: "/terms", label: "Terms" },
    ],
  },
];

const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  cn(
    "inline-flex h-8 items-center rounded-md px-2.5 text-[13px] font-medium transition-colors",
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
    isActive ? "text-fg" : "text-fg-muted hover:text-fg",
  );

function PageFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center text-fg-subtle">
      <Spinner size={18} />
    </div>
  );
}

export default function MarketingLayout({ theme, onSetTheme }: MarketingLayoutProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname, hash } = useLocation();

  // Close the mobile menu and reset scroll on navigation (keep in-page anchors working).
  useEffect(() => {
    setMenuOpen(false);
    if (!hash) window.scrollTo(0, 0);
  }, [pathname, hash]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const nextTheme = theme === "dark" ? "light" : "dark";

  return (
    <div className="flex min-h-screen flex-col bg-surface text-fg antialiased">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-raised focus:px-3 focus:py-2 focus:text-[13px] focus:shadow-pop"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-50 border-b border-line bg-surface">
        <Container className="flex h-14 items-center gap-4">
          <Link to="/" aria-label="Aura home" className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <Logo size={24} />
          </Link>
          <nav aria-label="Main" className="hidden items-center gap-0.5 md:flex">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} className={navLinkClass}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1.5">
            <IconButton label={`Switch to ${nextTheme} theme`} onClick={() => onSetTheme(nextTheme)}>
              {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            </IconButton>
            <NavLink to="/login" {...authPrefetchProps("/login")} className={(s) => cn(navLinkClass(s), "hidden sm:inline-flex")}>
              Sign in
            </NavLink>
            <LinkButton to="/register" variant="primary" size="md" className="hidden sm:inline-flex">
              Start free
            </LinkButton>
            <IconButton
              label={menuOpen ? "Close menu" : "Open menu"}
              aria-expanded={menuOpen}
              aria-controls="mobile-nav"
              className="md:hidden !h-10 !w-10"
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? <X size={18} /> : <MenuIcon size={18} />}
            </IconButton>
          </div>
        </Container>

        {menuOpen && (
          <nav id="mobile-nav" aria-label="Mobile" className="border-t border-line bg-surface md:hidden">
            <Container className="flex flex-col gap-1 py-3">
              {[...NAV, { to: "/demo", label: "Interactive demo" }, { to: "/contact", label: "Contact" }].map((n) => (
                <NavLink key={n.to} to={n.to} className={(s) => cn(navLinkClass(s), "h-11 text-[15px]")}>
                  {n.label}
                </NavLink>
              ))}
              <div className="mt-2 grid grid-cols-2 gap-2 border-t border-line pt-3">
                <LinkButton to="/login">Sign in</LinkButton>
                <LinkButton to="/register" variant="primary">Start free</LinkButton>
              </div>
            </Container>
          </nav>
        )}
      </header>

      <main id="main" className="flex-1">
        <Suspense fallback={<PageFallback />}>
          <Outlet />
        </Suspense>
      </main>

      <footer className="border-t border-line">
        <Container className="grid gap-10 py-12 sm:grid-cols-2 lg:grid-cols-[1.5fr_repeat(4,1fr)]">
          <div className="space-y-3">
            <Logo size={22} />
            <p className="max-w-xs text-[13px] leading-relaxed text-fg-muted">
              Local-first notes and workflows for teams. Plain Markdown, your choice of AI.
            </p>
          </div>
          {FOOTER.map((col) => (
            <div key={col.heading}>
              <h2 className="text-[12px] font-medium text-fg">{col.heading}</h2>
              <ul className="mt-3 space-y-2">
                {col.links.map((l) => (
                  <li key={l.to}>
                    <Link to={l.to} {...authPrefetchProps(l.to)} className="text-[13px] text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-accent rounded">
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Container>
        <Container className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-5 text-[12px] text-fg-subtle">
          <span>© {new Date().getFullYear()} Aura</span>
          <Link to="/status" className="hover:text-fg">System status</Link>
        </Container>
      </footer>
    </div>
  );
}
