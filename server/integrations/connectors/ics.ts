/**
 * Calendar feed: a per-user secret ICS URL (RFC 5545) that Google Calendar, Outlook and Apple Calendar subscribe to.
 * Items are the user's reminders, published by the app (reminders live on the device; the app pushes a snapshot).
 * The URL token is random (256 bits); only its SHA-256 is stored, so it is shown once and can be rotated.
 */
import type { CalendarItem } from "../../../src/features/integrations/types";
import type { ConnectorDef } from "../types";

export const MAX_CALENDAR_ITEMS = 1000;

export const calendarFeed: ConnectorDef = {
  id: "calendar_ics", name: "Calendar feed (ICS)", category: "calendar", auth: "none", generatesSecret: "feed",
  description: "Subscribe to your Aura reminders from Google Calendar, Outlook or Apple Calendar.",
  setup: [
    "Connect to get a private feed URL (shown once; rotate it to revoke access).",
    "Google Calendar: Other calendars > + > From URL. Outlook: Add calendar > Subscribe from web. Apple Calendar: File > New Calendar Subscription.",
    "Reminders are published from the app while it is open; calendar apps refresh subscribed feeds on their own schedule (Google: every few hours).",
  ],
  fields: [],
  actions: [],
  prepare: async () => ({ secrets: {}, config: {}, account: null }),
};

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds lines at 75 octets (RFC 5545 3.1) without splitting UTF-8 sequences. */
export function foldLine(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let start = 0, limit = 75;
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    parts.push(bytes.subarray(start, end).toString("utf8"));
    start = end;
    limit = 74; // continuation lines start with a space
  }
  return parts.join("\r\n ");
}

const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const dateOnly = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

export function sanitizeItems(raw: unknown): CalendarItem[] {
  if (!Array.isArray(raw)) return [];
  const out: CalendarItem[] = [];
  for (const r of raw.slice(0, MAX_CALENDAR_ITEMS)) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    const id = typeof x.id === "string" ? x.id.slice(0, 200) : "";
    const title = typeof x.title === "string" ? x.title.slice(0, 300) : "";
    const start = typeof x.start === "string" ? x.start.slice(0, 40) : "";
    if (!id || !title || !start || Number.isNaN(Date.parse(start))) continue;
    const end = typeof x.end === "string" && !Number.isNaN(Date.parse(x.end)) ? x.end.slice(0, 40) : undefined;
    out.push({ id, title, start, ...(end ? { end } : {}), ...(typeof x.description === "string" ? { description: x.description.slice(0, 2000) } : {}), ...(x.completed === true ? { completed: true } : {}) });
  }
  return out;
}

export function buildIcs(items: CalendarItem[], o: { name: string; now?: Date; domain?: string } ): string {
  const now = o.now ?? new Date();
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Aura//Notes Integrations//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(o.name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H",
  ];
  for (const it of items) {
    if (it.completed) continue;
    lines.push("BEGIN:VEVENT", `UID:${esc(it.id)}@${o.domain ?? "aura"}`, `DTSTAMP:${utc(now)}`, `SUMMARY:${esc(it.title)}`);
    if (dateOnly(it.start)) {
      const s = it.start.replace(/-/g, "");
      const next = new Date(`${it.start}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
      lines.push(`DTSTART;VALUE=DATE:${s}`, `DTEND;VALUE=DATE:${next.toISOString().slice(0, 10).replace(/-/g, "")}`);
    } else {
      const s = new Date(it.start);
      const e = it.end ? new Date(it.end) : new Date(s.getTime() + 30 * 60_000);
      lines.push(`DTSTART:${utc(s)}`, `DTEND:${utc(e > s ? e : new Date(s.getTime() + 30 * 60_000))}`);
      lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${esc(it.title)}`, "TRIGGER:PT0M", "END:VALARM");
    }
    if (it.description) lines.push(`DESCRIPTION:${esc(it.description)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
