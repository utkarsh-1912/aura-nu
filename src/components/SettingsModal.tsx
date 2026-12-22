import React, { Suspense, lazy, useMemo, useState } from "react";
import {
  Layout, Sliders, Keyboard, HardDrive, Sparkles, Sun, Moon, Monitor, Shield, RefreshCw, User, Briefcase, Download, LogOut,
  CodeXml,
  Cpu,
} from "lucide-react";
import type { Settings, Folder } from "../types";
import { Dialog, Button, Switch, Segmented, Badge, Kbd, Alert, Avatar, Spinner, AuraModePicker, cn } from "../ui";
import { SettingsGroup, SettingRow } from "./settings/parts";
import { FLAG_TIPTAP_EDITOR, useFlag } from "../features/flags";
import type { ImportPlan } from "../features/import/plan";
import VaultSettings from "../features/desktop/VaultSettings";
import { auth, isFirebaseConfigured } from "../firebase";
import { UsageSummary } from "./ai/UsageSummary";
import { useAiUsage } from "./ai/usage";

// The import wizard is only needed when that section is opened.
const ImportPanel = lazy(() => import("../features/import/ImportPanel"));
const DeveloperSettingsSection = lazy(() => import("../features/developer/DeveloperSettingsSection"));
const ModelManagerSection = lazy(() => import("../features/models/ModelManagerSection"));

type SyncState = "idle" | "syncing" | "offline" | "error";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: Settings;
  onUpdateSettings: (settings: Settings) => void;
  theme: "light" | "dark" | "system";
  setTheme: (theme: "light" | "dark" | "system") => void;
  currentUserEmail: string;
  notes?: any[];
  onForceSync?: () => Promise<void>;
  onClearCache?: () => Promise<void>;
  /** Enables Settings > Workspace > Import. */
  importContext?: { workspaceId: string; folders: Folder[]; onImport: (plan: ImportPlan) => void };
  /** Shows a Sign out button under Account when provided. */
  onSignOut?: () => void;
  /** Live note sync state from useNoteSync(); shown under Sync & storage when provided. */
  syncStatus?: SyncState;
  pendingChanges?: number;
  /** Active workspace details for Settings > Workspace. */
  workspace?: { id: string; name: string; role?: string };
}

type TabType = "account" | "workspace" | "appearance" | "editor" | "security" | "ai" | "storage" | "shortcuts" | "developer" | "local-models";

const NAV: { group: string; items: { id: TabType; label: string; icon: React.ComponentType<{ size?: number }> }[] }[] = [
  { group: "Account", items: [
    { id: "account", label: "Profile", icon: User },
    { id: "security", label: "Security", icon: Shield },
    { id: "developer", label: "Developer", icon: CodeXml },
    { id: "local-models", label: "Local models", icon: Cpu },
  ] },
  { group: "Workspace", items: [
    { id: "workspace", label: "Workspace", icon: Briefcase },
    { id: "ai", label: "AI", icon: Sparkles },
    { id: "storage", label: "Sync & storage", icon: HardDrive },
  ] },
  { group: "Preferences", items: [
    { id: "appearance", label: "Appearance", icon: Layout },
    { id: "editor", label: "Editor", icon: Sliders },
    { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
  ] },
];
const ALL_ITEMS = NAV.flatMap((g) => g.items);

const FONT_ITEMS = [
  { id: "sm" as const, label: "Small" },
  { id: "base" as const, label: "Normal" },
  { id: "lg" as const, label: "Large" },
  { id: "xl" as const, label: "XL" },
];

// Mirrors the handlers in WorkspacePage, NotesList and EditorArea.
const SHORTCUTS: [string, string[]][] = [
  ["Command palette", ["Ctrl", "K"]],
  ["Search notes", ["/"]],
  ["New note", ["Alt", "N"]],
  ["Open settings", ["Alt", "S"]],
  ["Focus mode", ["Alt", "F"]],
  ["Save note", ["Ctrl", "S"]],
  ["Duplicate note", ["Alt", "D"]],
  ["Archive note", ["Alt", "A"]],
  ["Move note to trash", ["Alt", "T"]],
  ["Lock or unlock note", ["Alt", "L"]],
  ["Publish or unpublish note", ["Alt", "P"]],
];

function deviceLabel() {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const browser = ua.includes("Edg") ? "Edge" : ua.includes("Firefox") ? "Firefox" : ua.includes("Chrome") ? "Chrome" : ua.includes("Safari") ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : ua.includes("Android") ? "Android" : ua.includes("Windows") ? "Windows" : ua.includes("Mac OS X") ? "macOS" : ua.includes("Linux") ? "Linux" : "Unknown OS";
  return `${browser} on ${os}`;
}

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-panel px-3 py-2.5">
      <dt className="text-[12px] text-fg-muted">{label}</dt>
      <dd className="mt-0.5 truncate text-[13px] font-medium text-fg">{children}</dd>
    </div>
  );
}

export default function SettingsModal({
  isOpen, onClose, settings, onUpdateSettings, theme, setTheme, currentUserEmail, notes = [], onForceSync, onClearCache, importContext,
  onSignOut, syncStatus, pendingChanges, workspace,
}: SettingsModalProps) {
  const [tiptapOn, setTiptapOn] = useFlag(FLAG_TIPTAP_EDITOR);
  const [activeTab, setActiveTab] = useState<TabType>("account");
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [syncResult, setSyncResult] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const { state: usage, refresh: refreshUsage } = useAiUsage(isOpen && activeTab === "ai");

  const localBytes = useMemo(
    () => (activeTab === "storage" ? new Blob([JSON.stringify(notes)]).size : 0),
    [notes, activeTab],
  );

  if (!isOpen) return null;

  const user = auth?.currentUser as { displayName?: string | null; email?: string | null; emailVerified?: boolean; photoURL?: string | null; metadata?: { lastSignInTime?: string } } | null | undefined;
  const email = user?.email || currentUserEmail;
  const name = user?.displayName || "";

  const setThemeAndSave = (t: "light" | "dark" | "system") => {
    setTheme(t);
    onUpdateSettings({ ...settings, theme: t });
  };

  const handleForceSync = async () => {
    setIsSyncingNow(true);
    setSyncResult(null);
    try {
      if (onForceSync) await onForceSync();
      setLastSync(new Date());
      setSyncResult({ tone: "success", text: "Sync complete. Your notes match the server." });
    } catch {
      setSyncResult({ tone: "danger", text: "Sync failed. Check your connection and try again." });
    } finally {
      setIsSyncingNow(false);
    }
  };

  const handleClearCache = async () => {
    setIsSyncingNow(true);
    setSyncResult(null);
    setConfirmClear(false);
    try {
      if (onClearCache) await onClearCache();
      setLastSync(new Date());
      setSyncResult({ tone: "success", text: "Offline cache cleared and downloaded again from the server." });
    } catch {
      setSyncResult({ tone: "danger", text: "Could not clear the local cache. Try again." });
    } finally {
      setIsSyncingNow(false);
    }
  };

  const exportNotes = () => {
    const payload = { exportedAt: new Date().toISOString(), account: email, notes };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `aura-notes-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const syncBadge =
    syncStatus === "syncing" ? <Badge tone="accent">Syncing</Badge>
    : syncStatus === "error" ? <Badge tone="danger">Error</Badge>
    : syncStatus === "offline" ? <Badge tone="warning">Offline</Badge>
    : syncStatus === "idle" ? <Badge tone={pendingChanges ? "warning" : "success"}>{pendingChanges ? "Pending" : "Up to date"}</Badge>
    : null;

  const activeItem = ALL_ITEMS.find((t) => t.id === activeTab)!;

  return (
    <Dialog open={isOpen} onClose={onClose} title="Settings" size="xl" className="sm:h-[600px]">
      <div id="settings-modal-overlay" className="flex min-h-[420px] flex-col gap-4 sm:h-full sm:min-h-0 sm:flex-row sm:gap-6">
        <nav aria-label="Settings sections" className="shrink-0 sm:w-48 sm:overflow-y-auto sm:border-r sm:border-line sm:pr-3">
          <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-col sm:gap-4 sm:overflow-visible sm:px-0 sm:pb-0">
            {NAV.map((g) => (
              <div key={g.group} className="flex gap-1 sm:flex-col">
                <p className="hidden px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle sm:block">{g.group}</p>
                {g.items.map((t) => {
                  const on = t.id === activeTab;
                  return (
                    <button
                      key={t.id}
                      onClick={() => setActiveTab(t.id)}
                      aria-current={on ? "page" : undefined}
                      className={cn(
                        "flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium transition-colors sm:h-8",
                        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                        on ? "bg-accent-soft text-accent" : "text-fg-muted hover:bg-hover hover:text-fg",
                      )}
                    >
                      <t.icon size={14} />
                      {t.label}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </nav>

        <div className="min-w-0 flex-1 sm:overflow-y-auto sm:pr-1" role="region" aria-label={activeItem.label}>
          <h3 className="mb-3 text-[16px] font-semibold text-fg">{activeItem.label}</h3>

          {activeTab === "account" && (
            <div className="space-y-6">
              <div className="flex items-center gap-3 rounded-lg border border-line bg-panel p-4">
                <Avatar name={name || email || "?"} src={user?.photoURL || undefined} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium text-fg">{name || email}</p>
                  {name && <p className="truncate text-[13px] text-fg-muted">{email}</p>}
                </div>
                {user && (user.emailVerified ? <Badge tone="success">Email verified</Badge> : <Badge tone="warning">Email not verified</Badge>)}
              </div>
              <SettingsGroup>
                <SettingRow title="Display name" hint="Managed by your sign-in provider.">
                  <span className="text-[13px] text-fg-muted">{name || "Not set"}</span>
                </SettingRow>
                <SettingRow title="Email">
                  <span className="text-[13px] text-fg-muted">{email || "Unknown"}</span>
                </SettingRow>
                {user?.metadata?.lastSignInTime && (
                  <SettingRow title="Last sign-in">
                    <span className="text-[13px] text-fg-muted">{new Date(user.metadata.lastSignInTime).toLocaleString()}</span>
                  </SettingRow>
                )}
              </SettingsGroup>
              {!user && isFirebaseConfigured && (
                <Alert tone="warning" title="Not signed in">Profile details appear once you sign in.</Alert>
              )}
              {onSignOut && (
                <SettingsGroup title="Session">
                  <div>
                    <Button variant="secondary" leadingIcon={<LogOut size={13} />} onClick={onSignOut}>Sign out</Button>
                  </div>
                </SettingsGroup>
              )}
            </div>
          )}

          {activeTab === "workspace" && (
            <div className="space-y-6">
              {(workspace || importContext) && (
                <SettingsGroup title="Details">
                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {workspace?.name && <Meta label="Name">{workspace.name}</Meta>}
                    {workspace?.role && <Meta label="Your role">{workspace.role}</Meta>}
                    {importContext && <Meta label="Folders">{importContext.folders.length.toLocaleString()}</Meta>}
                  </dl>
                </SettingsGroup>
              )}
              <SettingsGroup title="Import" description="Bring in Markdown, text and exported notes from other tools.">
                {importContext ? (
                  <Suspense fallback={<div className="flex items-center gap-2 py-6 text-[13px] text-fg-muted"><Spinner size={14} /> Loading import</div>}>
                    <ImportPanel workspaceId={importContext.workspaceId} folders={importContext.folders} onImport={importContext.onImport} />
                  </Suspense>
                ) : (
                  <p className="text-[13px] text-fg-muted">Open a workspace to import notes into it.</p>
                )}
              </SettingsGroup>
            </div>
          )}

          {activeTab === "appearance" && (
            <div className="space-y-6">
              <SettingsGroup title="Aura mode" description="Changes the sidebar and accent colors. High contrast also strengthens text and borders.">
                <AuraModePicker />
              </SettingsGroup>
              <SettingsGroup title="Color scheme">
                <SettingRow title="Theme" hint="Light, dark, or follow your device.">
                  <Segmented
                    value={theme}
                    onChange={setThemeAndSave}
                    items={[
                      { id: "light", label: "Light", icon: <Sun size={13} /> },
                      { id: "dark", label: "Dark", icon: <Moon size={13} /> },
                      { id: "system", label: "System", icon: <Monitor size={13} /> },
                    ]}
                  />
                </SettingRow>
              </SettingsGroup>
            </div>
          )}

          {activeTab === "editor" && (
            <SettingsGroup>
              <SettingRow title="Font size" hint="Scale the editor text for comfortable reading.">
                <Segmented value={settings.fontSize} onChange={(sz) => onUpdateSettings({ ...settings, fontSize: sz })} items={FONT_ITEMS} />
              </SettingRow>
              <SettingRow title="Auto-save" hint="Save and sync edits as you type.">
                <Switch label="Auto-save" checked={!!settings.autoSave} onChange={() => onUpdateSettings({ ...settings, autoSave: !settings.autoSave })} />
              </SettingRow>
              <SettingRow title="Line wrapping" hint="Wrap long lines instead of scrolling horizontally.">
                <Switch label="Line wrapping" checked={settings.lineWrapping !== false} onChange={() => onUpdateSettings({ ...settings, lineWrapping: settings.lineWrapping === false })} />
              </SettingRow>
              <SettingRow title="Rich-text editor (beta)" hint="Wikilinks, task lists and tables. Notes are still stored as Markdown.">
                <Switch label="Rich-text editor (beta)" checked={tiptapOn} onChange={setTiptapOn} />
              </SettingRow>
            </SettingsGroup>
          )}

          {activeTab === "local-models" && (
            <Suspense fallback={<div className="flex items-center gap-2 py-6 text-[13px] text-fg-muted"><Spinner size={14} /> Loading</div>}>
              <ModelManagerSection />
            </Suspense>
          )}

          {activeTab === "developer" && (
            <Suspense fallback={<div className="flex items-center gap-2 py-6 text-[13px] text-fg-muted"><Spinner size={14} /> Loading</div>}>
              <DeveloperSettingsSection />
            </Suspense>
          )}

          {activeTab === "security" && (
            <div className="space-y-6">
              <SettingsGroup title="Sessions" description="Sign-in, multi-factor authentication and session length are managed by your identity provider.">
                <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Meta label="This device">{deviceLabel()}</Meta>
                  <Meta label="Signed in as">{email || "Unknown"}</Meta>
                </dl>
                <p className="text-[12px] text-fg-muted">To end sessions on other devices, sign out there or ask your administrator to revoke access.</p>
              </SettingsGroup>
              <SettingsGroup title="Encryption">
                <p className="text-[13px] text-fg-muted">
                  Notes travel to the server over HTTPS and every request carries a signed ID token. Storage encryption at rest is provided by your
                  deployment's database and is configured by your administrator. An offline copy of your notes is kept in this browser.
                </p>
              </SettingsGroup>
              <SettingsGroup title="Data export" description="Download every note available on this device as a JSON file.">
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="secondary" leadingIcon={<Download size={13} />} onClick={exportNotes} disabled={notes.length === 0}>
                    Export notes
                  </Button>
                  <span className="text-[12px] text-fg-muted">{notes.length.toLocaleString()} note{notes.length === 1 ? "" : "s"}</span>
                </div>
              </SettingsGroup>
            </div>
          )}

          {activeTab === "ai" && (
            <div className="space-y-6">
              <SettingsGroup title="Usage and policy" description="AI actions are metered per month. Your organization's policy decides where AI requests may run.">
                <div className="rounded-lg border border-line bg-panel p-4">
                  <UsageSummary state={usage} onRetry={refreshUsage} />
                </div>
              </SettingsGroup>
              <p className="text-[12px] text-fg-muted">The model and its settings are chosen by your workspace administrator on the server.</p>
            </div>
          )}

          {activeTab === "storage" && (
            <div className="space-y-6">
              <VaultSettings />
              <SettingsGroup title="Status" description="Notes sync to the server; an offline copy is kept in this browser.">
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Meta label="Sync">{syncBadge ?? <span className="text-fg-muted">Not reported</span>}</Meta>
                  <Meta label="Pending changes">{typeof pendingChanges === "number" ? pendingChanges.toLocaleString() : "Not reported"}</Meta>
                  <Meta label="Notes on this device">{notes.length.toLocaleString()}</Meta>
                  <Meta label="Local size">{formatBytes(localBytes)}</Meta>
                </dl>
                {lastSync && <p className="text-[12px] text-fg-muted">Last manual sync {lastSync.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>}
              </SettingsGroup>

              {syncResult && <Alert tone={syncResult.tone} title={syncResult.tone === "danger" ? "Sync problem" : "Done"}>{syncResult.text}</Alert>}

              <SettingsGroup title="Actions">
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" loading={isSyncingNow} onClick={handleForceSync} leadingIcon={<RefreshCw size={13} />} disabled={!onForceSync}>
                    {isSyncingNow ? "Syncing" : "Sync now"}
                  </Button>
                  <Button variant="secondary" disabled={isSyncingNow || !onClearCache} onClick={() => setConfirmClear(true)}>
                    Clear offline cache
                  </Button>
                </div>
                {confirmClear && (
                  <Alert
                    tone="danger"
                    title="Clear the offline cache?"
                    action={
                      <div className="flex gap-2">
                        <Button variant="ghost" size="sm" onClick={() => setConfirmClear(false)} data-autofocus>Cancel</Button>
                        <Button variant="danger" size="sm" onClick={handleClearCache}>Clear cache</Button>
                      </div>
                    }
                  >
                    Pending edits are uploaded first. Local copies of {notes.length.toLocaleString()} notes are then removed and downloaded again from the server.
                  </Alert>
                )}
              </SettingsGroup>
            </div>
          )}

          {activeTab === "shortcuts" && (
            <SettingsGroup description="On macOS, use Cmd in place of Ctrl.">
              <ul className="rounded-lg border border-line">
                {SHORTCUTS.map(([cmd, keys]) => (
                  <li key={cmd} className="flex items-center justify-between gap-3 border-b border-line px-3 py-2 last:border-b-0">
                    <span className="text-[13px] text-fg">{cmd}</span>
                    <span className="flex items-center gap-1">
                      {keys.map((k) => <Kbd key={k}>{k}</Kbd>)}
                    </span>
                  </li>
                ))}
              </ul>
            </SettingsGroup>
          )}
        </div>
      </div>
    </Dialog>
  );
}
