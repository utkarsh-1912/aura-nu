import React from "react";
import { Check, Circle, KeyRound, Mic, MonitorSpeaker, ShieldCheck, Terminal } from "lucide-react";
import { cn } from "../../../ui";
import { IllustrationFrame, SampleTag } from "../sourceUi";

/**
 * Token-styled mockups of real Aura screens for the use-case pages. Every value inside is sample content:
 * placeholder titles, "You" / "Others" speakers, example.com hosts. Nothing here is a real meeting, person or number.
 */

const row = "flex items-center justify-between gap-3 rounded-md border border-line bg-panel px-3 py-2";
const meta = "text-[11.5px] text-fg-muted";

/** Recorder bar plus a grounded meeting note whose items cite transcript timestamps (src/features/meetings). */
export function MeetingIllustration() {
  return (
    <IllustrationFrame label="Meeting recorder and a generated meeting note.">
      <div className="space-y-3">
        <div className={cn(row, "bg-surface")}>
          <span className="inline-flex items-center gap-2 text-[12.5px] font-medium text-fg">
            <span className="h-2 w-2 rounded-full bg-danger" aria-hidden />
            Recording
          </span>
          <span className="inline-flex items-center gap-3 text-[11.5px] text-fg-muted">
            <span className="inline-flex items-center gap-1"><Mic size={12} aria-hidden /> Microphone</span>
            <span className="inline-flex items-center gap-1"><MonitorSpeaker size={12} aria-hidden /> Tab audio</span>
          </span>
        </div>
        <div className="rounded-lg border border-line bg-panel p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[13.5px] font-semibold text-fg">Sample meeting note</p>
            <SampleTag />
          </div>
          <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-fg-subtle">Decisions</p>
          <p className="mt-1 text-[12.5px] text-fg">
            Ship the draft after review <span className="rounded bg-accent-soft px-1 font-mono text-[11px] text-accent">S12 03:15</span>
          </p>
          <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-fg-subtle">Action items</p>
          <ul className="mt-1 space-y-1.5">
            <li className="flex items-center gap-2 text-[12.5px] text-fg">
              <Circle size={12} className="text-fg-muted" aria-hidden /> Send the summary (Owner: You)
              <span className="rounded bg-accent-soft px-1 font-mono text-[11px] text-accent">S18 05:02</span>
            </li>
            <li className="flex items-center gap-2 text-[12.5px] text-fg">
              <Circle size={12} className="text-fg-muted" aria-hidden /> Book the follow-up
              <span className="rounded bg-accent-soft px-1 font-mono text-[11px] text-accent">S21 06:40</span>
            </li>
          </ul>
          <p className={cn(meta, "mt-3 border-t border-line pt-2")}>Every item links to the transcript line it came from.</p>
        </div>
      </div>
    </IllustrationFrame>
  );
}

/** AI policy, SSO enforcement and audit rows, as in the admin console (server/aiPolicy.ts, server/sso.ts). */
export function RegulatedIllustration() {
  const policies = ["Cloud allowed", "Self-hosted only", "Local only"];
  return (
    <IllustrationFrame label="Admin settings for AI policy, single sign-on and the audit log.">
      <div className="space-y-3">
        <div className="rounded-lg border border-line bg-panel p-3.5">
          <p className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-fg"><ShieldCheck size={13} aria-hidden /> Workspace AI policy</p>
          <div className="mt-2 grid grid-cols-3 gap-1 rounded-md bg-surface p-1">
            {policies.map((p, i) => (
              <span key={p} className={cn("rounded px-2 py-1.5 text-center text-[11.5px] font-medium", i === 2 ? "bg-panel text-fg shadow-soft" : "text-fg-muted")}>
                {p}
              </span>
            ))}
          </div>
        </div>
        <div className={row}>
          <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-fg"><KeyRound size={13} aria-hidden /> Require SSO for example.com</span>
          <span className="inline-flex h-5 w-9 items-center rounded-full bg-accent p-0.5" aria-hidden>
            <span className="ml-auto h-4 w-4 rounded-full bg-accent-fg" />
          </span>
        </div>
        <div className="rounded-lg border border-line bg-panel p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12.5px] font-semibold text-fg">Audit log</p>
            <SampleTag />
          </div>
          <ul className="mt-2 space-y-1.5 font-mono text-[11.5px] text-fg-muted">
            <li>ai.policy.updated · local-only</li>
            <li>scim.token.created</li>
            <li>api.note.created · via mcp</li>
          </ul>
        </div>
      </div>
    </IllustrationFrame>
  );
}

/** MCP client setup and the tool list an agent sees (docs/mcp.md). */
export function EngineeringIllustration() {
  const tools = ["search_notes", "get_note", "create_note", "append_to_note", "list_folders", "ask_workspace"];
  return (
    <IllustrationFrame label="Adding the Aura MCP server to an agent, and the tools it lists.">
      <div className="space-y-3">
        <div className="rounded-lg border border-line bg-sidebar p-3.5">
          <p className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-fg-muted"><Terminal size={12} aria-hidden /> Terminal</p>
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11.5px] leading-relaxed text-fg">
            claude mcp add --transport http aura https://aura.example.com/api/mcp --header "Authorization: Bearer aura_pat_YOUR_TOKEN"
          </pre>
        </div>
        <div className="rounded-lg border border-line bg-panel p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12.5px] font-semibold text-fg">tools/list</p>
            <span className={meta}>scopes: notes:read, notes:write, search</span>
          </div>
          <ul className="mt-2 grid grid-cols-2 gap-1.5">
            {tools.map((t) => (
              <li key={t} className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-fg">
                <Check size={12} className="text-success" aria-hidden /> {t}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </IllustrationFrame>
  );
}
