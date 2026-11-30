import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button, Skeleton, cn } from "../../ui";
import { Container, Eyebrow } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

/** Fields of the public GET /api/health response this page relies on (server/app.ts). */
interface Health {
  status?: string;
  /** db.mode(): "postgres" | "json_file" (dev file store) | "connecting" | "unavailable" */
  database?: string;
  geminiStatus?: boolean;
  timestamp?: number;
}

type Check =
  | { state: "loading" }
  | { state: "ok"; health: Health; latencyMs: number; checkedAt: number }
  | { state: "down"; reason: string; checkedAt: number };

type Tone = "success" | "warning" | "danger" | "neutral";
const DOT: Record<Tone, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", neutral: "bg-fg-subtle" };
const PILL: Record<Tone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  neutral: "bg-hover text-fg-muted",
};

const REFRESH_MS = 30_000;
const TIMEOUT_MS = 10_000;

function HealthPill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium", PILL[tone])}>
      <span className={cn("h-1.5 w-1.5 rounded-full", DOT[tone])} aria-hidden />
      {children}
    </span>
  );
}

function Row({ label, tone, value, detail }: { label: string; tone: Tone; value: string; detail?: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <div className="min-w-0">
        <p className="text-[14px] font-medium text-fg">{label}</p>
        {detail && <p className="mt-0.5 text-[12px] leading-relaxed text-fg-subtle">{detail}</p>}
      </div>
      <HealthPill tone={tone}>{value}</HealthPill>
    </li>
  );
}

function database(h: Health | null): { tone: Tone; value: string; detail?: string } {
  if (!h) return { tone: "neutral", value: "Unknown" };
  switch (h.database) {
    case "postgres":
      return { tone: "success", value: "Connected" };
    case "json_file":
      return { tone: "warning", value: "Development store", detail: "This server is using its local development file store, not the production database." };
    case "connecting":
      return { tone: "warning", value: "Connecting", detail: "The server has not finished connecting to the database." };
    case "unavailable":
      return { tone: "danger", value: "Unavailable", detail: "The server cannot reach its database. Sync and sign-in data are affected." };
    default:
      return { tone: "neutral", value: "Not reported" };
  }
}

function ago(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  return `${m} minute${m === 1 ? "" : "s"} ago`;
}

export default function StatusPage() {
  usePageMeta({ title: "Status", description: "Live health of the Aura service, checked from your browser.", path: "/status" });
  const [check, setCheck] = useState<Check>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const inflight = useRef<AbortController | null>(null);

  const run = useCallback(async () => {
    inflight.current?.abort();
    const ctrl = new AbortController();
    inflight.current = ctrl;
    const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    setBusy(true);
    const start = performance.now();
    try {
      const res = await fetch("/api/health", { cache: "no-store", headers: { Accept: "application/json" }, signal: ctrl.signal });
      const latencyMs = Math.round(performance.now() - start);
      if (!res.ok) throw new Error(`The health endpoint returned HTTP ${res.status}.`);
      const health = (await res.json()) as Health;
      if (inflight.current === ctrl) setCheck({ state: "ok", health, latencyMs, checkedAt: Date.now() });
    } catch (e) {
      if (inflight.current !== ctrl) return;
      const reason =
        e instanceof Error && e.message.startsWith("The health")
          ? e.message
          : ctrl.signal.aborted
            ? `No response within ${TIMEOUT_MS / 1000} seconds.`
            : "The service could not be reached.";
      setCheck({ state: "down", reason, checkedAt: Date.now() });
    } finally {
      window.clearTimeout(timer);
      if (inflight.current === ctrl) setBusy(false);
    }
  }, []);

  useEffect(() => {
    run();
    const poll = window.setInterval(() => document.visibilityState === "visible" && run(), REFRESH_MS);
    const tick = window.setInterval(() => setNow(Date.now()), 5_000);
    const on = () => {
      setOnline(true);
      run();
    };
    const off = () => setOnline(false);
    const vis = () => document.visibilityState === "visible" && run();
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    document.addEventListener("visibilitychange", vis);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
      inflight.current?.abort();
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [run]);

  const h = check.state === "ok" ? check.health : null;
  const apiOk = h?.status === "online";
  const db = database(h);
  const overall: { tone: Tone; title: string; body: string } =
    check.state === "loading"
      ? { tone: "neutral", title: "Checking…", body: "Contacting the health endpoint." }
      : !apiOk
        ? { tone: "danger", title: "The service is not responding", body: check.state === "down" ? check.reason : "The health check did not report the service as online." }
        : db.tone === "success"
          ? { tone: "success", title: "All checked systems are responding", body: "The API answered and reports a connected database." }
          : { tone: "warning", title: "The API is responding with a degraded component", body: "See the component list below." };

  return (
    <section className="py-14 sm:py-20">
      <Container className="max-w-3xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-3">
            <Eyebrow>Status</Eyebrow>
            <h1 className="text-[30px] font-semibold tracking-tight text-fg sm:text-[36px]">Service status</h1>
            <p className="text-[14px] text-fg-muted">Checked live from your browser against this deployment. Refreshes every 30 seconds while this tab is visible.</p>
          </div>
          <Button onClick={run} loading={busy} leadingIcon={<RefreshCw size={14} />}>Check now</Button>
        </div>

        <div className="mt-8 overflow-hidden rounded-2xl border border-line bg-panel shadow-panel" role={overall.tone === "danger" ? "alert" : "status"} aria-live="polite">
          <div className={cn("h-[3px]", DOT[overall.tone])} aria-hidden />
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5">
            <div className="flex min-w-0 items-start gap-3">
              <span className={cn("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", DOT[overall.tone], overall.tone !== "neutral" && "motion-safe:animate-pulse")} aria-hidden />
              <div className="min-w-0">
                <p className="text-[16px] font-semibold text-fg">{overall.title}</p>
                <p className="mt-0.5 text-[13px] text-fg-muted">
                  {overall.body}
                  {!online && " Your device also appears to be offline."}
                </p>
              </div>
            </div>
            {check.state !== "loading" && (
              <p className="text-[12px] text-fg-subtle">
                Last checked <time dateTime={new Date(check.checkedAt).toISOString()} title={new Date(check.checkedAt).toLocaleString()}>{ago(now - check.checkedAt)}</time>
              </p>
            )}
          </div>
        </div>

        <h2 className="mb-3 mt-10 text-[13px] font-medium text-fg-muted">Components</h2>
        <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-panel shadow-panel">
          {check.state === "loading" ? (
            Array.from({ length: 5 }).map((_, i) => (
              <li key={i} className="px-5 py-4"><Skeleton className="h-4 w-1/2" /></li>
            ))
          ) : (
            <>
              <Row
                label="API"
                tone={apiOk ? "success" : "danger"}
                value={apiOk ? "Operational" : "Unreachable"}
                detail={check.state === "ok" ? `Responded in ${check.latencyMs} ms from your browser` : undefined}
              />
              <Row label="Database" tone={db.tone} value={db.value} detail={db.detail} />
              <Row
                label="Server AI key"
                tone="neutral"
                value={!h ? "Unknown" : h.geminiStatus ? "Configured" : "Not configured"}
                detail="Whether the server has a Gemini key. AI is optional, and self-hosted model endpoints are not reported here."
              />
              <Row label="Live co-editing host" tone="neutral" value="Not checked" detail="The separate collaboration host is not covered by this check." />
              <Row label="Your connection" tone={online ? "success" : "warning"} value={online ? "Online" : "Offline"} detail="Aura keeps working offline and syncs when you reconnect." />
            </>
          )}
        </ul>

        <p className="mt-4 text-[12px] leading-relaxed text-fg-muted">
          This page reports the moment you are looking at. Incident history and uptime figures are not published.
        </p>
      </Container>
    </section>
  );
}
