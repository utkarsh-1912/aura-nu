import React, { Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Menu as MenuIcon, Moon, Sun, X } from "lucide-react";
import { IconButton, Logo, Spinner, cn } from "../../ui";
import { Container, LinkButton, PANEL_CLASS, authPrefetchProps } from "./primitives";

export interface MarketingLayoutProps {
  theme: "light" | "dark";
  onSetTheme: (t: "light" | "dark" | "system") => void;
}

export const MARKETING_NAV = [
  { to: "/product", label: "Product" },
  { to: "/demo", label: "Demo" },
  { to: "/enterprise", label: "Enterprise" },
  { to: "/security", label: "Security" },
  { to: "/pricing", label: "Pricing" },
];

export const MARKETING_FOOTER: { heading: string; links: { to: string; label: string }[] }[] = [
  {
    heading: "Product",
    links: [
      { to: "/product", label: "Overview" },
      { to: "/demo", label: "Interactive demo" },
      { to: "/pricing", label: "Pricing" },
      { to: "/switch", label: "Switch to Aura" },
      { to: "/switch/mem", label: "Switch from Mem" },
      { to: "/use-cases", label: "Use cases" },
      { to: "/compare", label: "Compare" },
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
    "inline-flex h-8 items-center rounded-md px-3 text-[13px] font-medium transition-colors",
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
    isActive ? "bg-panel text-fg shadow-soft" : "text-fg-muted hover:bg-panel/70 hover:text-fg",
  );

function PageFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center text-fg-subtle">
      <Spinner size={18} />
    </div>
  );
}

/** True once the page has scrolled a little, so the sticky bar can show its hairline. */
function useScrolled(threshold = 8) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > threshold);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, [threshold]);
  return scrolled;
}

export default function MarketingLayout({ theme, onSetTheme }: MarketingLayoutProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname, hash } = useLocation();
  const scrolled = useScrolled();
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  // Close the mobile menu and reset scroll on navigation (keep in-page anchors working).
  useEffect(() => {
    setMenuOpen(false);
    if (!hash) window.scrollTo(0, 0);
  }, [pathname, hash]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const nextTheme = theme === "dark" ? "light" : "dark";

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-fg antialiased">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-raised focus:px-3 focus:py-2 focus:text-[13px] focus:shadow-pop"
      >
        Skip to content
      </a>

      <header
        className={cn(
          "sticky top-0 z-50 border-b bg-canvas/90 transition-colors",
          scrolled || menuOpen ? "border-line" : "border-transparent",
        )}
      >
        <Container className="flex h-14 items-center gap-3">
          <Link to="/" aria-label="Aura home" className="mr-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <Logo size={24} />
          </Link>
          <nav aria-label="Main" className="hidden items-center gap-0.5 md:flex">
            {MARKETING_NAV.map((n) => (
              <NavLink key={n.to} to={n.to} className={navLinkClass}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1.5">
            {/* Desktop only: theme + sign in. On phones both live in the menu so the bar stays one tidy row. */}
            <IconButton label={`Switch to ${nextTheme} theme`} onClick={() => onSetTheme(nextTheme)} className="max-md:!hidden">
              {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            </IconButton>
            <NavLink to="/login" {...authPrefetchProps("/login")} className={(s) => cn(navLinkClass(s), "whitespace-nowrap max-md:!hidden")}>
              Sign in
            </NavLink>
            <LinkButton to="/register" variant="primary" size="md" className="whitespace-nowrap max-md:h-10 max-md:px-2">
              <span className="inline">Start free</span>
            </LinkButton>
            <IconButton
              ref={menuButtonRef}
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
          <div className="absolute inset-x-0 top-full md:hidden">
            <Container className="pt-2">
              <nav id="mobile-nav" aria-label="Mobile" className={cn(PANEL_CLASS, "flex flex-col gap-0.5 p-2 shadow-pop")}>
                {[...MARKETING_NAV, { to: "/contact", label: "Contact" }].map((n) => (
                  <NavLink
                    key={n.to}
                    to={n.to}
                    className={({ isActive }) =>
                      cn(
                        "flex h-11 items-center rounded-lg px-3 text-[15px] font-medium focus-visible:outline-2 focus-visible:outline-accent",
                        isActive ? "bg-accent-soft text-accent" : "text-fg hover:bg-hover",
                      )
                    }
                  >
                    {n.label}
                  </NavLink>
                ))}
                <div className="mt-1.5 flex flex-col gap-0.5 border-t border-line pt-2">
                  <button
                    type="button"
                    onClick={() => onSetTheme(nextTheme)}
                    className="flex h-11 items-center justify-between rounded-lg px-3 text-[15px] font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
                    {theme === "dark" ? <Sun size={17} aria-hidden className="text-fg-muted" /> : <Moon size={17} aria-hidden className="text-fg-muted" />}
                  </button>
                  <NavLink
                    to="/login"
                    {...authPrefetchProps("/login")}
                    className="flex h-11 items-center rounded-lg px-3 text-[15px] font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    Sign in
                  </NavLink>
                </div>
              </nav>
            </Container>
          </div>
        )}
      </header>

      <main id="main" className="flex-1">
        <Suspense fallback={<PageFallback />}>
          <Outlet />
        </Suspense>
      </main>

      <footer className="pb-6 pt-4">
        <Container>
          <div className={cn(PANEL_CLASS, "grid gap-10 p-7 sm:grid-cols-2 sm:p-10 lg:grid-cols-[1.5fr_repeat(4,1fr)]")}>
            <div className="space-y-3">
              <Logo size={22} />
              <p className="max-w-xs text-[13px] leading-relaxed text-fg-muted">
                Local-first notes and workflows for teams. Plain Markdown, your choice of AI.
              </p>
            </div>
            {MARKETING_FOOTER.map((col) => (
              <div key={col.heading}>
                <h2 className="text-[12.5px] font-semibold text-fg">{col.heading}</h2>
                <ul className="mt-3 space-y-1">
                  {col.links.map((l) => (
                    <li key={l.to}>
                      <Link
                        to={l.to}
                        {...authPrefetchProps(l.to)}
                        className="inline-flex min-h-8 items-center rounded text-[13px] text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                      >
                        {l.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-2 py-5 text-[12.5px] text-fg-muted">
            <span>© {new Date().getFullYear()} Aura</span>
            <Link to="/status" className="rounded hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">System status</Link>
          </div>
        </Container>
      </footer>
    </div>
  );
}
