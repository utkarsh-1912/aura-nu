// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { attachCollabServer, SUBPROTOCOL } from "../../server/collab/server";
import { MemoryDocStore } from "../../server/collab/docStore";
import { getFragment } from "../../src/collab/fragment";
import { exportMarkdown } from "../../src/collab/markdown";

const ROOM = "note:0123456789abcdef0123456789abcdef01234567";
let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});
async function until(fn: () => boolean, ms = 4000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("collab write-back hook", () => {
  it("exports the XmlFragment after edits (debounced) and on eviction, only when changed", async () => {
    const calls: string[] = [];
    const server = http.createServer();
    const collab = attachCollabServer(server, {
      store: new MemoryDocStore(),
      authenticate: async (t) => (t ? { email: t + "@x.io" } : null),
      access: { getRole: async () => "Editor" },
      limits: { idleRoomMs: 0 },
      persist: { debounceMs: 30, onPersist: async (room, doc) => void calls.push(`${room}|${exportMarkdown(doc)}`) },
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(async () => { await collab.close(); server.closeAllConnections?.(); server.close(); });
    const port = (server.address() as AddressInfo).port;

    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`ws://127.0.0.1:${port}/collab`, ROOM, doc, {
      WebSocketPolyfill: WebSocket as any, protocols: [SUBPROTOCOL, "bearer.ann"], disableBc: true,
    });
    await new Promise<void>((r) => (provider.synced ? r() : (provider as any).once("sync", () => r())));
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText("together")]);
    getFragment(doc).insert(0, [p]);
    await until(() => calls.length === 1);
    expect(calls[0]).toBe(`${ROOM}|together`);

    provider.destroy();
    doc.destroy();
    await new Promise((r) => setTimeout(r, 50));
    await collab.sweep(); // evicts the idle room; nothing changed since the last write-back
    expect(calls).toHaveLength(1);
    expect(collab.roomCount).toBe(0);
  }, 15000);
});
