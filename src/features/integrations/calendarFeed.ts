/**
 * Publishes the user's reminders to their calendar-feed connections (the ICS URL serves the last snapshot).
 * Reminders live on the device (localStorage `aura-reminders-<email>`), so the app pushes them when they change.
 */
import { useEffect, useRef } from "react";
import type { IntegrationsApi } from "./api";
import type { CalendarItem } from "./types";

export interface ReminderLike { id: string; text: string; date: string; completed?: boolean; noteId?: string }

export function remindersToCalendarItems(reminders: ReminderLike[]): CalendarItem[] {
  return reminders
    .filter((r) => r && typeof r.id === "string" && typeof r.text === "string" && !Number.isNaN(Date.parse(r.date)))
    .slice(0, 1000)
    .map((r) => ({ id: r.id, title: r.text.slice(0, 300), start: r.date, ...(r.completed ? { completed: true } : {}) }));
}

export function readLocalReminders(email: string): ReminderLike[] {
  try {
    const v = JSON.parse(localStorage.getItem(`aura-reminders-${email}`) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Debounced publish to every calendar_ics connection the user owns. Skips when nothing changed. */
export function useCalendarFeedSync(o: { api: Pick<IntegrationsApi, "overview" | "publishCalendar">; userEmail: string; reminders: ReminderLike[]; enabled: boolean }) {
  const last = useRef<string>("");
  useEffect(() => {
    if (!o.enabled) return;
    const items = remindersToCalendarItems(o.reminders);
    const sig = JSON.stringify(items);
    if (sig === last.current) return;
    const h = setTimeout(async () => {
      try {
        const ov = await o.api.overview();
        const feeds = ov.connections.filter((c) => c.connectorId === "calendar_ics" && c.ownerEmail === o.userEmail);
        await Promise.all(feeds.map((c) => o.api.publishCalendar(c.id, items)));
        last.current = sig;
      } catch { /* offline: retried on the next change */ }
    }, 3000);
    return () => clearTimeout(h);
  }, [o.enabled, o.reminders, o.userEmail, o.api]);
}
