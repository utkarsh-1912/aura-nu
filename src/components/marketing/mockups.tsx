import React, { useEffect, useState } from "react";
import {
  Archive,
  ArrowUp,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Columns2,
  Copy,
  FilePlus2,
  FileText,
  Folder,
  GitBranch,
  Globe,
  History,
  LayoutGrid,
  Lock,
  MoreHorizontal,
  MoreVertical,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  UserCheck,
  Users,
  X,
  Zap,
} from "lucide-react";
import { Avatar, cn } from "../../ui";
import type { AuraMode } from "../../ui";

/**
 * Token-built mock-ups of the real Aura UI (board, tree sidebar, AI chat panel, editor, workflows,
 * sharing, admin). Purely decorative: every root is aria-hidden and all content is generic sample data.
 * They mirror src/features/board, src/features/sidebar and src/components/ai without importing them,
 * so the public bundle stays free of app-only code.
 */

// ── Aura mode preview ────────────────────────────────────────────────────────────────────────────
/** Tracks the `.dark` class on <html> (the marketing theme toggle flips it). */
export function useIsDark(): boolean {
  const get = () => typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const [dark, setDark] = useState(get);
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(get()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

function isLightHex(hex: string): boolean {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.6;
}

/**
 * CSS variables that recolor the nav rail and accent inside one element only, approximating an Aura mode
 * from its swatch. The visitor's real theme is untouched (it lives on <html data-aura-mode>).
 */
export function auraModeVars(mode: AuraMode | null | undefined, dark: boolean): React.CSSProperties | undefined {
  if (!mode) return undefined;
  const { nav, navFg, accent } = mode.swatch;
  const lightNav = isLightHex(nav);
  const acc = dark ? `color-mix(in srgb, ${accent} 55%, white)` : accent;
  const vars: Record<string, string> = {
    "--c-accent": acc,
    "--c-accent-hover": dark ? `color-mix(in srgb, ${accent} 45%, white)` : `color-mix(in srgb, ${accent} 85%, black)`,
    "--c-accent-soft": `color-mix(in srgb, ${acc} ${dark ? 18 : 11}%, transparent)`,
    "--c-accent-fg": dark ? "var(--c-surface)" : "#ffffff",
  };
  if (lightNav && dark) {
    // Light rails (Aura, Sand) use the neutral dark sidebar in dark theme, as the app does.
    Object.assign(vars, {
      "--c-nav": "var(--c-sidebar)",
      "--c-nav-fg": "var(--c-fg)",
      "--c-nav-muted": "var(--c-fg-muted)",
      "--c-nav-hover": "var(--c-hover)",
      "--c-nav-active": "var(--c-active)",
      "--c-nav-line": "var(--c-line)",
      "--c-nav-selected": "var(--c-accent-soft)",
      "--c-nav-selected-fg": "var(--c-accent)",
    });
  } else if (lightNav) {
    Object.assign(vars, {
      "--c-nav": nav,
      "--c-nav-fg": navFg,
      "--c-nav-muted": `color-mix(in srgb, ${navFg} 66%, ${nav})`,
      "--c-nav-hover": `color-mix(in srgb, ${navFg} 6%, transparent)`,
      "--c-nav-active": `color-mix(in srgb, ${navFg} 10%, transparent)`,
      "--c-nav-line": `color-mix(in srgb, ${navFg} 10%, transparent)`,
      "--c-nav-selected": `color-mix(in srgb, ${accent} 13%, transparent)`,
      "--c-nav-selected-fg": accent,
    });
  } else {
    Object.assign(vars, {
      "--c-nav": nav,
      "--c-nav-fg": navFg,
      "--c-nav-muted": `color-mix(in srgb, ${navFg} 70%, transparent)`,
      "--c-nav-hover": "rgba(255,255,255,0.08)",
      "--c-nav-active": "rgba(255,255,255,0.14)",
      "--c-nav-line": "rgba(255,255,255,0.1)",
      "--c-nav-selected": "rgba(255,255,255,0.16)",
      "--c-nav-selected-fg": "#ffffff",
    });
  }
  return vars as React.CSSProperties;
}

// ── Shared bits ──────────────────────────────────────────────────────────────────────────────────
const PANEL = "min-h-0 overflow-hidden rounded-2xl border border-line bg-panel shadow-panel";

/** Folder tints come from tokens so an Aura mode preview recolors the accent folder too. */
export const TINT = {
  accent: "var(--c-accent)",
  success: "var(--c-success)",
  warning: "var(--c-warning)",
  danger: "var(--c-danger)",
} as const;

const FADE: React.CSSProperties = {
  WebkitMaskImage: "linear-gradient(to bottom, #000 55%, transparent 100%)",
  maskImage: "linear-gradient(to bottom, #000 55%, transparent 100%)",
};

function Glyph({ letter, color }: { letter: string; color: string }) {
  return (
    <span
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] text-[9.5px] font-semibold leading-none text-white"
      style={{ background: color }}
    >
      {letter}
    </span>
  );
}

function StatusRing({ tint, dashed }: { tint: string; dashed?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" className="shrink-0">
      <circle cx="8" cy="8" r="6.25" fill="none" stroke={tint} strokeWidth="1.6" strokeDasharray={dashed ? "2.2 2.2" : undefined} />
    </svg>
  );
}

// ── Sidebar (tree) ───────────────────────────────────────────────────────────────────────────────
function NavRow({ icon, label, right, selected, depth = 0, chevron }: { icon?: React.ReactNode; label: string; right?: React.ReactNode; selected?: boolean; depth?: number; chevron?: "open" | "closed" }) {
  return (
    <div
      className={cn("flex h-8 items-center gap-2 rounded-lg pr-2 text-[12.5px]", selected ? "bg-nav-selected font-medium text-nav-selected-fg" : "text-nav-fg")}
      style={{ paddingLeft: 8 + depth * 16 }}
    >
      {chevron !== undefined ? (
        chevron === "open" ? <ChevronDown size={12} className="shrink-0 text-nav-muted" /> : <ChevronRight size={12} className="shrink-0 text-nav-muted" />
      ) : null}
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {right}
    </div>
  );
}

const muted = "shrink-0 text-nav-muted";

/** The tree sidebar of the app: quick views, workspace tree, recent notes. */
export function MiniTree({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <div aria-hidden="true" className={cn("flex h-full flex-col gap-0.5 bg-nav p-2.5 text-nav-fg", className)}>
      <div className="mb-1 flex h-7 items-center justify-end px-1">
        <PanelLeft size={14} className={muted} />
      </div>
      {!compact && (
        <>
          <NavRow icon={<Star size={14} className={muted} />} label="Starred" />
          <NavRow icon={<Archive size={14} className={muted} />} label="Archive" />
          <NavRow icon={<Trash2 size={14} className={muted} />} label="Trash" />
          <div className="my-1.5 h-px bg-nav-line" />
          <NavRow icon={<Bell size={14} className={muted} />} label="Notifications" />
          <NavRow icon={<Settings size={14} className={muted} />} label="Settings" />
        </>
      )}
      <p className="mt-3 px-2 pb-1 text-[11px] font-medium text-nav-muted">Workspace</p>
      <NavRow chevron="open" icon={<Glyph letter="P" color={TINT.accent} />} label="Product" />
      <NavRow depth={1} chevron="open" icon={<Folder size={14} className={muted} style={{ color: TINT.accent }} />} label="Meetings" />
      <NavRow depth={2} icon={<FileText size={14} className="shrink-0" />} label="Weekly product sync" selected />
      <NavRow depth={2} icon={<FileText size={14} className={muted} />} label="Design review" right={<Star size={11} className="shrink-0 fill-current text-warning" />} />
      <NavRow depth={1} chevron="closed" icon={<Folder size={14} className={muted} style={{ color: TINT.success }} />} label="Research" />
      <NavRow chevron="closed" icon={<Glyph letter="H" color={TINT.warning} />} label="Home" />
      <NavRow icon={<Plus size={14} className={muted} />} label="New workspace" />
      {!compact && (
        <>
          <p className="mt-3 px-2 pb-1 text-[11px] font-medium text-nav-muted">Recent notes</p>
          {["Launch checklist", "Interview notes", "Quarterly planning"].map((t) => (
            <NavRow key={t} label={t} />
          ))}
        </>
      )}
    </div>
  );
}

// ── Board ───────────────────────────────────────────────────────────────────────────────────────
export interface SampleCard {
  title: string;
  p?: string;
  bullets?: string[];
  time: string;
  star?: boolean;
}

const MEETINGS: SampleCard[] = [
  { title: "Weekly product sync", p: "Decisions and owners from this week.", bullets: ["Ship import improvements", "Draft release notes", "Review questionnaire"], time: "2 minutes ago" },
  { title: "Design review", p: "Feedback on the new board layout.", bullets: ["Card height feels right", "Tighten section headers"], time: "3 hours ago", star: true },
  { title: "Customer interviews", bullets: ["Offline use is a must", "Wants approvals before reminders", "Prefers plain Markdown"], time: "Yesterday" },
];
const RESEARCH: SampleCard[] = [
  { title: "Sync design notes", p: "Field-level merge, conflict copies instead of silent overwrites.", time: "2 days ago" },
  { title: "Search ranking", bullets: ["Typo tolerance", "Filters by tag and folder"], time: "4 days ago" },
  { title: "Model policy", p: "Self-hosted only for the research workspace.", time: "Last week" },
];

export function MiniCard({ card, tint, height = 168 }: { card: SampleCard; tint: string; height?: number }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-soft" style={{ height }}>
      <div className="h-[3px] shrink-0" style={{ background: tint }} />
      <div className="flex min-h-0 flex-1 flex-col px-3 pt-2.5">
        <p className="truncate text-[12.5px] font-semibold text-fg">{card.title}</p>
        <div className="mt-1.5 min-h-0 flex-1 overflow-hidden text-[10.5px] leading-[1.45] text-fg-muted" style={FADE}>
          {card.p && <p className="mb-1.5">{card.p}</p>}
          {card.bullets && (
            <ul className="list-disc space-y-0.5 pl-3.5 marker:text-fg-subtle">
              {card.bullets.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="flex h-8 shrink-0 items-center justify-between pl-3 pr-2 text-[10.5px] text-fg-subtle">
        <span className="flex items-center gap-1">
          {card.time}
          {card.star && <Star size={10} className="fill-current text-warning" />}
        </span>
        <MoreVertical size={12} />
      </div>
    </div>
  );
}

function BoardSection({ title, tint, cards, cols, cardHeight }: { title: string; tint: string; cards: SampleCard[]; cols: number; cardHeight: number }) {
  return (
    <div className="mb-4">
      <div className="mb-2.5 flex h-8 items-center gap-2 border-b border-line">
        <StatusRing tint={tint} />
        <span className="text-[12.5px] font-medium text-fg">{title}</span>
        <span className="flex-1" />
        <Plus size={13} className="text-fg-muted" />
      </div>
      <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {cards.slice(0, cols).map((c) => (
          <MiniCard key={c.title} card={c} tint={tint} height={cardHeight} />
        ))}
      </div>
    </div>
  );
}

/** Board panel: header with Share + view toggle, greeting, omnibox and folder sections of cards. */
export function MiniBoard({
  className,
  cols = 3,
  cardHeight = 168,
  sections = 2,
  header = true,
}: {
  className?: string;
  cols?: 1 | 2 | 3;
  cardHeight?: number;
  sections?: 1 | 2;
  header?: boolean;
}) {
  return (
    <div aria-hidden="true" className={cn("flex h-full min-w-0 flex-col bg-panel", className)}>
      {header && (
        <div className="flex h-11 shrink-0 items-center gap-2 px-4">
          <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-fg">Product</span>
          <span className="hidden text-[12px] text-fg-muted sm:inline">Share</span>
          <span className="flex items-center rounded-lg border border-line bg-surface p-0.5">
            <span className="flex h-6 w-7 items-center justify-center rounded-md bg-panel text-fg shadow-soft"><LayoutGrid size={12} /></span>
            <span className="flex h-6 w-7 items-center justify-center text-fg-muted"><Columns2 size={12} /></span>
          </span>
          <MoreHorizontal size={14} className="text-fg-muted" />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden px-4">
        {header && <p className="text-[11.5px] text-fg-muted">Good morning, Alex</p>}
        <div className="mb-3.5 mt-2 flex h-9 items-center gap-2 rounded-xl border border-line bg-surface pl-3 pr-1.5 shadow-soft">
          <Search size={13} className="shrink-0 text-fg-subtle" />
          <span className="flex-1 truncate text-[12px] text-fg-subtle">Search notes or ask AI</span>
          <span className="flex h-6 w-6 items-center justify-center text-fg-muted"><History size={12} /></span>
        </div>
        <BoardSection title="Meetings" tint={TINT.accent} cards={MEETINGS} cols={cols} cardHeight={cardHeight} />
        {sections === 2 && <BoardSection title="Research" tint={TINT.success} cards={RESEARCH} cols={cols} cardHeight={cardHeight} />}
      </div>
    </div>
  );
}

// ── AI chat panel ───────────────────────────────────────────────────────────────────────────────
function Chip({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-full border border-line bg-panel px-2 text-[10.5px] font-medium text-accent shadow-soft">
      {icon}
      {children}
    </span>
  );
}

export function PromptBubble({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="max-w-[88%] rounded-xl border border-line bg-panel px-3 py-2 text-[11.5px] leading-relaxed text-fg shadow-soft">{children}</div>
      <span className="flex gap-1.5 pr-1 text-fg-subtle">
        <Copy size={10} />
        <Pencil size={10} />
      </span>
    </div>
  );
}

export function AnswerLabel() {
  return (
    <p className="flex items-center gap-1 text-[11.5px] font-medium text-accent">
      <Sparkles size={12} /> Answer
    </p>
  );
}

/** Answer chips under an assistant reply ("Create a doc", "Copy to clipboard"), or custom ones. */
export function AnswerChips({ chips }: { chips?: { icon: React.ReactNode; label: string }[] }) {
  const list = chips ?? [
    { icon: <FilePlus2 size={11} />, label: "Create a doc" },
    { icon: <ClipboardCopy size={11} />, label: "Copy to clipboard" },
  ];
  return (
    <div className="flex flex-wrap gap-1.5">
      {list.map((c) => (
        <Chip key={c.label} icon={c.icon}>{c.label}</Chip>
      ))}
    </div>
  );
}

export function MiniComposer({ attachment = "Weekly product sync.md" }: { attachment?: string | null }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-2 shadow-soft">
      {attachment && (
        <span className="mb-1.5 inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-line bg-panel px-1.5 text-[10.5px] text-fg">
          <FileText size={11} className="shrink-0 text-accent" />
          <span className="truncate">{attachment}</span>
          <X size={10} className="shrink-0 text-fg-subtle" />
        </span>
      )}
      <p className="px-1 pb-2 text-[11.5px] text-fg-subtle">Ask about your notes</p>
      <div className="flex items-center gap-1.5">
        <Paperclip size={12} className="text-fg-muted" />
        <Globe size={12} className="text-fg-muted" />
        <span className="inline-flex h-5 items-center gap-1 rounded-md border border-line px-1.5 text-[10px] text-fg-muted">
          <Sparkles size={9} className="text-accent" /> Default model
        </span>
        <span className="flex-1" />
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-accent-fg"><ArrowUp size={12} /></span>
      </div>
    </div>
  );
}

/** Chat AI panel: prompt bubble, "Answer" with rendered Markdown, action chips and the composer. */
export function MiniChat({ className, children, composer = true }: { className?: string; children?: React.ReactNode; composer?: boolean }) {
  return (
    <div aria-hidden="true" className={cn("flex h-full min-w-0 flex-col bg-panel", className)}>
      <div className="flex h-11 shrink-0 items-center gap-2 px-3">
        <PanelRight size={13} className="text-fg-muted" />
        <span className="flex-1" />
        <span className="inline-flex h-6 items-center rounded-full border border-line px-2 text-[10.5px] text-fg-muted">Clear chat</span>
        <History size={13} className="text-fg-muted" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-3.5 pb-3">
        {children ?? (
          <>
            <PromptBubble>
              Summarize the decisions in <span className="text-accent">Weekly product sync</span> for the team update.
            </PromptBubble>
            <div className="space-y-2">
              <AnswerLabel />
              <p className="text-[13px] font-semibold leading-snug text-fg">Weekly product sync: decisions</p>
              <ul className="list-disc space-y-1 pl-4 text-[11.5px] leading-relaxed text-fg-muted marker:text-fg-subtle">
                <li>Import improvements ship in the next release.</li>
                <li>Alex drafts the release notes by Thursday.</li>
                <li>Sam reviews the security questionnaire by Friday.</li>
              </ul>
              <AnswerChips />
            </div>
          </>
        )}
        {composer && (
          <div className="mt-auto">
            <MiniComposer />
          </div>
        )}
      </div>
    </div>
  );
}

// ── Full product shot ───────────────────────────────────────────────────────────────────────────
/**
 * Large picture of the app: canvas with a floating tree sidebar, board and AI panel.
 * Phones see the board only, tablets add the sidebar, desktops show all three panels.
 * Pass `mode` to preview an Aura mode inside the shot without touching the visitor's theme.
 */
export function ProductShot({ className, mode, label = "Illustration with sample notes" }: { className?: string; mode?: AuraMode | null; label?: string }) {
  const dark = useIsDark();
  return (
    <figure aria-hidden="true" className={cn("relative", className)}>
      <div
        className="rounded-[28px] border border-line bg-canvas p-2 shadow-pop sm:p-2.5 motion-safe:transition-colors"
        style={auraModeVars(mode, dark)}
      >
        <div className="flex h-[430px] gap-2 sm:h-[520px] sm:gap-2.5 lg:h-[600px]">
          <div className={cn(PANEL, "hidden w-[220px] shrink-0 md:block lg:w-[232px]")}>
            <MiniTree />
          </div>
          <div className={cn(PANEL, "min-w-0 flex-1")}>
            <div className="h-full sm:hidden"><MiniBoard cols={1} cardHeight={150} /></div>
            <div className="hidden h-full sm:block xl:hidden"><MiniBoard cols={2} /></div>
            <div className="hidden h-full xl:block"><MiniBoard cols={3} cardHeight={176} /></div>
          </div>
          <div className={cn(PANEL, "hidden w-[300px] shrink-0 lg:block")}>
            <MiniChat />
          </div>
        </div>
      </div>
      <figcaption className="sr-only">{label}</figcaption>
    </figure>
  );
}

// ── Pillar visuals (Product page, bento) ────────────────────────────────────────────────────────
/** Markdown editor with a wikilink, backlinks and the "Saved on device" pill. */
export function MiniEditor({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn(PANEL, "flex flex-col", className)}>
      <div className="flex h-10 items-center justify-between border-b border-line px-4">
        <span className="truncate text-[11.5px] text-fg-muted">Meetings / Weekly product sync</span>
        <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-success-soft px-2 text-[10px] font-medium text-success">
          <span className="h-1.5 w-1.5 rounded-full bg-current" /> Saved on device
        </span>
      </div>
      <div className="space-y-2.5 px-5 py-4">
        <p className="text-[17px] font-semibold tracking-tight text-fg">Weekly product sync</p>
        <span className="inline-flex rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[10.5px] text-accent">#meeting</span>
        <div className="space-y-1 font-mono text-[11.5px] leading-relaxed text-fg-muted">
          <p>## Decisions</p>
          <p>- Ship the import improvements next release.</p>
          <p>
            - Rollout plan lives in <span className="text-accent underline decoration-accent/40">[[Launch checklist]]</span>
          </p>
          <p>- Alex to draft the release notes by Thursday.</p>
        </div>
        <div className="rounded-lg border border-line bg-surface p-2.5">
          <p className="text-[10.5px] font-medium text-fg">Backlinks · 2</p>
          <p className="mt-1 flex items-center gap-1.5 text-[10.5px] text-fg-muted"><FileText size={10} /> Launch checklist</p>
          <p className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-fg-muted"><FileText size={10} /> Quarterly planning</p>
        </div>
      </div>
    </div>
  );
}

type NodeState = "done" | "active" | "waiting" | "idle";
function FlowNode({ icon, title, meta, state }: { icon: React.ReactNode; title: string; meta: string; state: NodeState }) {
  return (
    <div
      className={cn(
        "flex w-full items-center gap-2.5 rounded-xl border bg-panel px-3 py-2 shadow-soft",
        state === "active" ? "border-accent" : state === "waiting" ? "border-warning" : "border-line",
        state === "idle" && "opacity-60",
      )}
    >
      <span className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-md", state === "waiting" ? "bg-warning-soft text-warning" : "bg-accent-soft text-accent")}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11.5px] font-medium text-fg">{title}</span>
        <span className="block truncate text-[10px] text-fg-muted">{meta}</span>
      </span>
      {state === "done" && <Check size={12} className="text-success" />}
      {state === "waiting" && <span className="text-[10px] font-medium text-warning">Waiting</span>}
    </div>
  );
}
const Edge = () => <div className="ml-[23px] h-2.5 w-px bg-line-strong" />;

/** Workflow canvas: trigger, AI step, loop, approval, action. */
export function MiniWorkflow({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn(PANEL, "bg-surface p-4", className)}>
      <div className="mx-auto flex max-w-[300px] flex-col">
        <FlowNode icon={<Zap size={12} />} title="Trigger: note tagged #meeting" meta="Or on a schedule, or run manually" state="done" />
        <Edge />
        <FlowNode icon={<Sparkles size={12} />} title="AI: extract action items" meta="Structured output: text, owner, due" state="done" />
        <Edge />
        <FlowNode icon={<GitBranch size={12} />} title="For each item: assign owner" meta="Loop over 3 items" state="done" />
        <Edge />
        <FlowNode icon={<UserCheck size={12} />} title="Approval" meta="Editor role · times out in 24 h" state="waiting" />
        <Edge />
        <FlowNode icon={<Bell size={12} />} title="Create reminders" meta="Runs after approval" state="idle" />
      </div>
    </div>
  );
}

/** Share dialog with roles, a link and live presence. */
export function MiniShare({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn(PANEL, "space-y-3 p-4", className)}>
      <div className="flex items-center justify-between">
        <p className="text-[13px] font-semibold text-fg">Share “Weekly product sync”</p>
        <div className="flex -space-x-1.5">
          <Avatar name="Alex" size={20} className="ring-2 ring-panel" />
          <Avatar name="Sam" size={20} className="ring-2 ring-panel" />
        </div>
      </div>
      <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5">
        <span className="flex-1 truncate text-[11.5px] text-fg-subtle">Add people by email</span>
        <span className="rounded-md bg-accent px-2 py-1 text-[10.5px] font-medium text-accent-fg">Invite</span>
      </div>
      {[
        { n: "Alex", r: "Owner" },
        { n: "Sam", r: "Editor" },
        { n: "Jordan", r: "Commenter" },
      ].map((p) => (
        <div key={p.n} className="flex items-center gap-2 text-[11.5px] text-fg">
          <Avatar name={p.n} size={20} />
          <span className="flex-1">{p.n}</span>
          <span className="inline-flex items-center gap-0.5 text-[10.5px] text-fg-muted">{p.r} <ChevronDown size={10} /></span>
        </div>
      ))}
      <div className="flex items-center gap-2 rounded-lg bg-surface px-2.5 py-2 text-[10.5px] text-fg-muted">
        <Lock size={11} className="shrink-0 text-accent" /> Signed share link with an expiry date
      </div>
      <div className="font-mono text-[11px] text-fg">
        <span className="rounded bg-accent-soft px-1">- Questionnaire link is in [[Security review]]</span>
        <span className="relative ml-0.5 inline-block h-3.5 w-0.5 translate-y-0.5 bg-accent align-baseline">
          <span className="absolute -top-3.5 left-0 whitespace-nowrap rounded bg-accent px-1 font-sans text-[9px] font-medium text-accent-fg">Sam</span>
        </span>
      </div>
    </div>
  );
}

/** Admin console: members with roles, AI policy, SCIM and audit log. */
export function MiniAdmin({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn(PANEL, "overflow-hidden", className)}>
      <div className="flex h-10 items-center gap-3 border-b border-line px-4 text-[11.5px]">
        <span className="font-semibold text-fg">Organisation</span>
        <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-accent">Members</span>
        <span className="text-fg-muted">AI policy</span>
        <span className="hidden text-fg-muted sm:inline">Audit log</span>
      </div>
      <div className="divide-y divide-line">
        {[
          { n: "Alex", r: "Owner", s: "SCIM" },
          { n: "Sam", r: "Admin", s: "SCIM" },
          { n: "Jordan", r: "Member", s: "Invited" },
        ].map((m) => (
          <div key={m.n} className="flex items-center gap-2.5 px-4 py-2 text-[11.5px]">
            <Avatar name={m.n} size={20} />
            <span className="flex-1 text-fg">{m.n}</span>
            <span className="w-14 text-fg-muted">{m.r}</span>
            <span className="rounded-full border border-line px-1.5 py-0.5 text-[10px] text-fg-muted">{m.s}</span>
          </div>
        ))}
      </div>
      <div className="space-y-2 border-t border-line bg-surface p-4">
        <p className="flex items-center gap-1.5 text-[11px] font-medium text-fg"><ShieldCheck size={12} className="text-accent" /> Workspace AI policy</p>
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-line bg-panel p-0.5 text-center text-[10px]">
          <span className="rounded-md py-1 text-fg-muted">Cloud allowed</span>
          <span className="rounded-md bg-accent-soft py-1 font-medium text-accent">Self-hosted only</span>
          <span className="rounded-md py-1 text-fg-muted">Local only</span>
        </div>
        <p className="flex items-center gap-1.5 text-[10.5px] text-fg-muted"><Users size={11} /> Role changed: Jordan → Member · audit entry</p>
      </div>
    </div>
  );
}

/** Two-device sync picture: offline queue and a conflict copy. */
export function MiniSync({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn("space-y-2", className)}>
      <div className="flex items-center justify-between rounded-xl border border-line bg-panel px-3 py-2 shadow-soft">
        <span className="text-[11.5px] text-fg">Weekly product sync</span>
        <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[10px] font-medium text-warning">Offline · 2 queued</span>
      </div>
      <div className="flex items-center justify-between rounded-xl border border-line bg-panel px-3 py-2 shadow-soft">
        <span className="text-[11.5px] text-fg">Weekly product sync (conflict copy)</span>
        <GitBranch size={12} className="text-accent" />
      </div>
    </div>
  );
}
