/**
 * Connects the workflow integration tools (src/flow/tools.ts) to the server. Call installIntegrationRunner()
 * once at app start (see docs/handoff/integrations.md). The executor's idempotency key is forwarded, so a
 * retried or resumed step is not sent twice.
 */
import { NonRetryableToolError, setIntegrationRunner, type IntegrationRunner } from "../../flow/tools";
import { createIntegrationsApi, IntegrationsApiError, type FetchFn } from "./api";

export function createIntegrationRunner(fetchFn: FetchFn): IntegrationRunner {
  const api = createIntegrationsApi(fetchFn);
  return async (req, idempotencyKey) => {
    if (!/^conn_[A-Za-z0-9_-]{8,40}$/.test(req.connectionId)) throw new NonRetryableToolError(`invalid connectionId: ${req.connectionId.slice(0, 60)}`);
    let r;
    try {
      r = await api.runAction(req.connectionId, req.action, req.args, idempotencyKey.slice(0, 200).padEnd(8, "_"));
    } catch (e) {
      if (e instanceof IntegrationsApiError && e.status !== 0 && e.status < 500 && e.status !== 429) throw new NonRetryableToolError(`integration ${req.action} failed: ${e.message}`);
      throw e;
    }
    if (!r.ok) {
      // Retryable server-side failures (5xx/429) are thrown as plain errors so the executor's retry policy applies.
      const msg = `integration ${req.action} failed: ${r.error ?? "unknown error"}`;
      const code = (r as { code?: string }).code;
      if (code && ["rate_limited", "upstream_error", "timeout", "network", "request_failed", "in_progress"].includes(code)) throw new Error(msg);
      throw new NonRetryableToolError(msg);
    }
    return r.result ?? null;
  };
}

export async function installIntegrationRunner(fetchFn?: FetchFn) {
  const f = fetchFn ?? (await import("../../lib/apiClient")).apiFetch;
  setIntegrationRunner(createIntegrationRunner(f));
}
