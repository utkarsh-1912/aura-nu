/**
 * Meetings started while the server was unreachable. The create request is remembered (localStorage, per user) and
 * replayed by the uploader's ensureMeeting hook before that meeting's first chunk upload. Creation is idempotent
 * server-side (client-chosen id), so replaying after a lost response is safe.
 */
import type { MeetingCreateInput, MeetingsApi } from "./api";

type Store = Pick<Storage, "getItem" | "setItem">;

export class PendingCreates {
  private key: string;
  constructor(userKey: string, private storage: Store | null = typeof localStorage !== "undefined" ? localStorage : null) {
    this.key = `aura-meetings-pending-create-${userKey}`;
  }
  private read(): Record<string, MeetingCreateInput> {
    try {
      const v = JSON.parse(this.storage?.getItem(this.key) ?? "{}");
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  }
  private write(v: Record<string, MeetingCreateInput>) {
    try {
      this.storage?.setItem(this.key, JSON.stringify(v));
    } catch {
      /* storage full or disabled: the create is retried from memory only */
    }
  }
  add(input: MeetingCreateInput & { id: string }) {
    this.write({ ...this.read(), [input.id]: input });
  }
  get(id: string): MeetingCreateInput | null {
    return this.read()[id] ?? null;
  }
  clear(id: string) {
    const v = this.read();
    delete v[id];
    this.write(v);
  }
  /** ensureMeeting hook for MeetingUploader. */
  ensureWith(api: Pick<MeetingsApi, "create">) {
    return async (meetingId: string) => {
      const input = this.get(meetingId);
      if (!input) return;
      await api.create({ ...input, id: meetingId });
      this.clear(meetingId);
    };
  }
}
