import http from "node:http";
import type { AddressInfo } from "node:net";

export interface SeenRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  form: URLSearchParams;
}

/**
 * Local fake of the slice of the Stripe REST API that server/billing uses:
 *   POST /v1/checkout/sessions, POST /v1/billing_portal/sessions, GET /v1/subscriptions/:id.
 * Requires `Authorization: Bearer <key>` and form-encoded bodies, like Stripe.
 */
export class FakeStripe {
  server!: http.Server;
  base = "";
  seen: SeenRequest[] = [];
  subscriptions = new Map<string, any>();
  /** Force the next N subscription reads to fail with 500 (tests retry behaviour). */
  failSubscriptionReads = 0;
  private n = 0;
  constructor(public key = "sk_test_fake_123") {}

  async start() {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const url = new URL(req.url!, "http://x");
        const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        this.seen.push({ method: req.method!, path: url.pathname, headers: req.headers, form });
        const send = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(body));
        };
        if (req.headers.authorization !== `Bearer ${this.key}`) return send(401, { error: { type: "invalid_request_error", message: "Invalid API Key provided" } });
        if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
          if (req.headers["content-type"] !== "application/x-www-form-urlencoded") return send(400, { error: { type: "invalid_request_error", message: "bad content type" } });
          if (!form.get("line_items[0][price]")) return send(400, { error: { type: "invalid_request_error", code: "parameter_missing", message: "Missing price" } });
          const id = `cs_test_${++this.n}`;
          return send(200, { id, object: "checkout.session", url: `https://checkout.stripe.test/c/pay/${id}` });
        }
        if (req.method === "POST" && url.pathname === "/v1/billing_portal/sessions") {
          if (!form.get("customer")) return send(400, { error: { type: "invalid_request_error", message: "Missing customer" } });
          return send(200, { id: `bps_${++this.n}`, object: "billing_portal.session", url: `https://billing.stripe.test/p/session/${form.get("customer")}` });
        }
        const m = /^\/v1\/subscriptions\/([^/]+)$/.exec(url.pathname);
        if (req.method === "GET" && m) {
          if (this.failSubscriptionReads > 0) {
            this.failSubscriptionReads--;
            return send(500, { error: { type: "api_error", message: "temporary" } });
          }
          const sub = this.subscriptions.get(decodeURIComponent(m[1]));
          return sub ? send(200, sub) : send(404, { error: { type: "invalid_request_error", code: "resource_missing", message: "No such subscription" } });
        }
        send(404, { error: { type: "invalid_request_error", message: "Unrecognized request URL" } });
      });
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    return new Promise<void>((r) => this.server.close(() => r()));
  }
}

/** A Stripe-shaped subscription object (fields server/billing reads). */
export function subscription(o: { id: string; customer: string; price: string; quantity: number; status?: string; orgId?: string; periodEnd?: number; unitAmount?: number }) {
  return {
    id: o.id,
    object: "subscription",
    customer: o.customer,
    status: o.status ?? "active",
    cancel_at_period_end: false,
    metadata: o.orgId ? { orgId: o.orgId, plan: "team" } : {},
    items: {
      object: "list",
      data: [{
        id: `si_${o.id}`,
        quantity: o.quantity,
        current_period_end: o.periodEnd ?? 1_800_000_000,
        price: { id: o.price, object: "price", currency: "usd", unit_amount: o.unitAmount ?? 1000, recurring: { interval: "month" } },
      }],
    },
  };
}
