import { describe, expect, it } from "vitest";
import { describeSync, explainSyncError } from "../../src/components/shell/SyncStatus";

describe("sync status explanations", () => {
  it("maps server failures to actionable text", () => {
    expect(explainSyncError("changes failed: 503 storage_unavailable")).toMatch(/DATABASE_URL/);
    expect(explainSyncError("changes failed: 401 Authentication required")).toMatch(/sign-in/);
    expect(explainSyncError("sync request failed: 500")).toMatch(/server failed \(500\)/);
    expect(explainSyncError(null)).toBe("");
  });
  it("includes the reason in the error detail", () => {
    const d = describeSync({ status: "error", pending: 2, online: true, error: "changes failed: 503 storage_unavailable" });
    expect(d.label).toBe("Sync failed · 2 pending");
    expect(d.detail).toMatch(/DATABASE_URL/);
  });
});
