import { Component, StrictMode, Suspense, lazy, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
// Self-hosted fonts (font-display: swap; each file carries unicode-range subsets, so browsers fetch only what they render).
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import App from './App.tsx';
import './index.css';
import { bootServiceWorker } from './features/pwa/swBoot';

// The quick-note window is a separate desktop surface: keep it out of the main bundle.
// (Same rule as isQuickNoteWindow() in that module, inlined so the module is not pulled in statically.)
const QuickNoteWindow = lazy(() => import('./features/desktop/QuickNoteWindow'));
const isQuickNoteWindow = () => new URLSearchParams(window.location.search).get('window') === 'quicknote';

// Error reporting: @sentry/react (with tracing + replay) is ~100 kB gzip, so it is loaded only when a DSN is
// configured, and only after first paint. Errors caught before it loads are queued and flushed on load.
type SentryModule = typeof import('./sentry');
const SENTRY_DSN = import.meta.env.VITE_SENTRY_DSN as string | undefined;
let sentry: SentryModule | null = null;
const pending: Array<{ error: unknown; context?: Record<string, unknown> }> = [];

function report(error: unknown, context?: Record<string, unknown>) {
  if (!SENTRY_DSN) return;
  if (sentry) sentry.captureError(error, context);
  else pending.push({ error, context });
}

if (SENTRY_DSN) {
  const load = () =>
    import('./sentry').then((m) => {
      m.initSentry();
      sentry = m;
      pending.splice(0).forEach((p) => m.captureError(p.error, p.context));
    }).catch(() => undefined);
  const idle = (window as any).requestIdleCallback as ((cb: () => void, o?: { timeout: number }) => void) | undefined;
  if (idle) idle(load, { timeout: 4000 });
  else setTimeout(load, 1500);
}

// Service worker: production builds only (never registered in dev).
if (import.meta.env.PROD) bootServiceWorker();

class RootErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    report(error, { componentStack: info.componentStack });
  }
  render() {
    if (this.state.error == null) return this.props.children;
    return <CrashScreen error={this.state.error} />;
  }
}

// Uses the design tokens from src/index.css, with neutral fallbacks in case the stylesheet itself failed.
function CrashScreen({ error }: { error: unknown }) {
  return (
    <main
      role="alert"
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: '24px 16px',
        background: 'var(--color-bg-primary, #ffffff)',
        color: 'var(--color-fg, #18181b)',
        fontFamily: 'var(--font-sans, ui-sans-serif, system-ui, sans-serif)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 440,
          padding: 24,
          borderRadius: 12,
          border: '1px solid var(--color-line, #e4e4e7)',
          background: 'var(--color-panel, #ffffff)',
          boxShadow: 'var(--c-shadow-sm, 0 1px 2px rgba(0,0,0,.06))',
        }}
      >
        <p style={{ margin: 0, fontSize: 12, fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', color: 'var(--color-danger, #dc2626)' }}>
          Application error
        </p>
        <h1 style={{ margin: '8px 0 8px', fontSize: 20, fontWeight: 600, lineHeight: 1.3 }}>Something went wrong</h1>
        <p style={{ margin: '0 0 16px', fontSize: 14, lineHeight: 1.5, color: 'var(--color-fg-muted, #52525b)' }}>
          Your notes are stored locally and have not been lost. Reload to continue.
          {SENTRY_DSN ? ' The error has been reported.' : ''}
        </p>
        <pre
          style={{
            margin: '0 0 20px',
            padding: '8px 12px',
            borderRadius: 8,
            background: 'var(--color-hover, #f4f4f5)',
            color: 'var(--color-fg-subtle, #71717a)',
            fontFamily: 'var(--font-mono, ui-monospace, monospace)',
            fontSize: 12,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxHeight: 120,
            overflow: 'auto',
          }}
        >
          {String(error instanceof Error ? error.message : error)}
        </pre>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            height: 36,
            padding: '0 16px',
            border: 0,
            borderRadius: 8,
            cursor: 'pointer',
            fontSize: 14,
            fontWeight: 500,
            background: 'var(--color-accent, #4f46e5)',
            color: 'var(--color-accent-fg, #ffffff)',
          }}
        >
          Reload
        </button>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootErrorBoundary>
      {isQuickNoteWindow() ? (
        <Suspense fallback={null}>
          <QuickNoteWindow />
        </Suspense>
      ) : (
        <App />
      )}
    </RootErrorBoundary>
  </StrictMode>,
);
