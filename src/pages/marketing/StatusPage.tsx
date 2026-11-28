import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Alert, Badge, Button, Skeleton } from "../../ui";
import type { BadgeTone } from "../../ui";
import { Container, Eyebrow } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

/** Fields of the public GET /api/health response this page relies on. */
interface Health {
  status?: string;
  database?: "mongodb" | "json_file" | string;
  mongoState?: number;
  geminiStatus?: boolean;
  timestamp?: number;
}

type Check =
  | { state: "loading" }
  | { state: "ok"; health: Health; latencyMs: number; checkedAt: Date }
  | { state: "down"; reason: string; checkedAt: Date };

const REFRESH_MS = 30_000;

function Row({ label, tone, value, detail }: { label: string; tone: BadgeTone; value: string; detail?: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
      <div className="min-w-0">
        <p className="text-[14px] font-medium text-fg">{label}</p>
        {detail && <p className="mt-0.5 text-[12px] text-fg-subtle">{detail}</p>}
      </div>
      <Badge tone={tone}>{value}</Badge>
    </li>
  );
}

export default function StatusPage() {
  usePageMeta({ title: "Status", description: "Live health of the Aura service, checked from your browser.", path: "/status" });
  const [check, setCheck] = useState<Check>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));

  const run = useCallback(async () => {
    setBusy(true);
    const start = performance.now();
    try {
      const res = await fetch("/api/health", { cache: "no-store", headers: { Accept: "application/json" } });
      const latencyMs = Math.round(performance.now() - start);
      if (!res.ok) throw new Error(`The health endpoint returned HTTP ${res.status}.`);
      const health = (await res.json()) as Health;
      setCheck({ state: "ok", health, latencyMs, checkedAt: new Date() });
    } catch (e) {
      setCheck({ state: "down", reason: e instanceof Error && e.message.startsWith("The health") ? e.message : "The service could not be reached.", checkedAt: new Date() });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    run();
    const id = window.setInterval(() => document.visibilityState === "visible" && run(), REFRESH_MS);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, [run]);

  const ok = check.state === "ok" && check.health.status === "online";
  const h = check.state === "ok" ? check.health : null;
  const dbConnected = h?.database === "mongodb" && h?.mongoState === 1;

  return (
    <section className="py-14 sm:py-20">
      <Container className="max-w-3xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-3">
            <Eyebrow>Status</Eyebrow>
            <h1 className="text-[30px] font-semibold tracking-tight text-fg">Service status</h1>
            <p className="text-[14px] text-fg-muted">Checked live from your browser against this deployment. Refreshes every 30 seconds.</p>
          </div>
          <Button onClick={run} loading={busy} leadingIcon={<RefreshCw size={14} />}>Check now</Button>
        </div>

        <div className="mt-8">
          {check.state === "loading" ? (
            <Skeleton className="h-[52px] w-full" />
          ) : ok ? (
            <Alert tone="success" title="All checked systems are responding" />
          ) : (
            <Alert tone="danger" title="The service is not responding" action={<Button size="sm" onClick={run}>Retry</Button>}>
              {check.state === "down" ? check.reason : "The health check did not report the service as online."}
              {!online && " Your device also appears to be offline."}
            </Alert>
          )}
        </div>

        <ul className="mt-6 divide-y divide-line rounded-lg border border-line bg-panel">
          {check.state === "loading" ? (
            Array.from({ length: 4 }).map((_, i) => (
              <li key={i} className="px-4 py-4"><Skeleton className="h-4 w-1/2" /></li>
            ))
          ) : (
            <>
              <Row
                label="API"
                tone={ok ? "success" : "danger"}
                value={ok ? "Operational" : "Unreachable"}
                detail={check.state === "ok" ? `Responded in ${check.latencyMs} ms from your browser` : undefined}
              />
              <Row
                label="Database"
                tone={!h ? "neutral" : dbConnected ? "success" : "warning"}
                value={!h ? "Unknown" : dbConnected ? "Connected" : "Fallback storage"}
                detail={h && !dbConnected ? "The server is using its local file store instead of the primary database." : undefined}
              />
              <Row
                label="Cloud AI provider"
                tone={!h ? "neutral" : h.geminiStatus ? "success" : "neutral"}
                value={!h ? "Unknown" : h.geminiStatus ? "Configured" : "Not configured"}
                detail="AI is optional. Self-hosted model endpoints are not reported here."
              />
              <Row label="Your connection" tone={online ? "success" : "warning"} value={online ? "Online" : "Offline"} detail="Aura keeps working offline and syncs when you reconnect." />
            </>
          )}
        </ul>

        <p className="mt-4 text-[12px] text-fg-subtle">
          {check.state !== "loading" && `Last checked ${check.checkedAt.toLocaleTimeString()}. `}
          Incident history is not published yet.
        </p>
      </Container>
    </section>
  );
}
