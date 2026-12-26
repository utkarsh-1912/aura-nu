import React, { Suspense, lazy, useMemo, useState } from "react";
import {
  Layout, Sliders, Keyboard, HardDrive, Sparkles, Sun, Moon, Monitor, Shield, RefreshCw, User, Briefcase, Download, LogOut,
  CodeXml, Cpu, MoreHorizontal, Trash2,
} from "lucide-react";
import type { Settings, Folder } from "../types";
import { Dialog, Button, IconButton, Menu, Switch, Segmented, Badge, Kbd, Alert, Avatar, Spinner, AuraModePicker, cn } from "../ui";
import { SettingsGroup, SettingRow, SettingValue } from "./settings/parts";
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
  ] },
  { group: "Preferences", items: [
    { id: "appearance", label: "Appearance", icon: Layout },
    { id: "editor", label: "Editor", icon: Sliders },
    { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
  ] },
  { group: "Workspace", items: [
    { id: "workspace", label: "General", icon: Briefcase },
    { id: "ai", label: "AI", icon: Sparkles },
    { id: "local-models", label: "Local models", icon: Cpu },
    { id: "storage", label: "Sync & storage", icon: HardDrive },
  ] },
  { group: "Advanced", items: [
    { id: "developer", label: "Developer", icon: CodeXml },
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
  const loading = (label = "Loading") => (
    <div className="flex items-center gap-2 py-4 text-[13px] text-fg-muted"><Spinner size={14} /> {label}</div>
  );

  return (
    <Dialog open={isOpen} onClose={onClose} title="Settings" size="xl" className="sm:h-[600px]">
      {/* Full-bleed two-pane layout: cancels the dialog body padding so the nav runs edge to edge. */}
      <div id="settings-modal-overlay" className="-mx-5 -mb-4 flex min-h-[420px] flex-col border-t border-line sm:h-full sm:min-h-0 sm:flex-row">
        <nav aria-label="Settings sections" className="shrink-0 border-b border-line sm:w-44 sm:overflow-y-auto sm:border-b-0 sm:border-r sm:py-2">
          <div className="flex gap-0.5 overflow-x-auto px-2 py-1.5 sm:flex-col sm:gap-3 sm:overflow-visible sm:py-0">
            {NAV.map((g) => (
              <div key={g.group} className="flex gap-0.5 sm:flex-col">
                <p className="hidden px-2 pb-0.5 text-[11px] font-medium text-fg-subtle sm:block">{g.group}</p>
                {g.items.map((t) => {
                  const on = t.id === activeTab;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActiveTab(t.id)}
                      aria-current={on ? "page" : undefined}
                      className={cn(
                        "flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2 text-[13px] transition-colors sm:h-7",
                        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                        on ? "bg-hover font-medium text-fg" : "text-fg-muted hover:bg-hover hover:text-fg",
                      )}
                    >
                      <span className={cn("flex", on ? "text-accent" : "text-fg-subtle")} aria-hidden><t.icon size={14} /></span>
                      {t.label}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </nav>

        <div className="min-w-0 flex-1 px-5 py-3 sm:overflow-y-auto" role="region" aria-label={activeItem.label}>
          <h3 className="mb-2 text-[15px] font-semibold text-fg">{activeItem.label}</h3>

          {activeTab === "account" && (
            <div className="space-y-5">
              <div className="flex items-center gap-3 border-b border-line pb-3">
                <Avatar name={name || email || "?"} src={user?.photoURL || undefined} size={36} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium text-fg">{name || email}</p>
                  {name && <p className="truncate text-[12px] text-fg-muted">{email}</p>}
                </div>
                {user && (user.emailVerified ? <Badge tone="success">Email verified</Badge> : <Badge tone="warning">Email not verified</Badge>)}
              </div>
              {!user && isFirebaseConfigured && (
                <Alert tone="warning" title="Not signed in">Profile details appear once you sign in.</Alert>
              )}
              <SettingsGroup>
                <SettingRow title="Display name" hint="Managed by your sign-in provider.">
                  <SettingValue>{name || "Not set"}</SettingValue>
                </SettingRow>
                <SettingRow title="Email">
                  <SettingValue>{email || "Unknown"}</SettingValue>
                </SettingRow>
                {user?.metadata?.lastSignInTime && (
                  <SettingRow title="Last sign-in">
                    <SettingValue>{new Date(user.metadata.lastSignInTime).toLocaleString()}</SettingValue>
                  </SettingRow>
                )}
                {onSignOut && (
                  <SettingRow title="Session" hint="Sign out of Aura on this device.">
                    <Button size="sm" variant="secondary" leadingIcon={<LogOut size={13} />} onClick={onSignOut} className="max-md:!h-10">Sign out</Button>
                  </SettingRow>
                )}
              </SettingsGroup>
            </div>
          )}

          {activeTab === "workspace" && (
            <div className="space-y-5">
              {(workspace || importContext) && (
                <SettingsGroup>
                  {workspace?.name && <SettingRow title="Name"><SettingValue>{workspace.name}</SettingValue></SettingRow>}
                  {workspace?.role && <SettingRow title="Your role"><SettingValue>{workspace.role}</SettingValue></SettingRow>}
                  {importContext && <SettingRow title="Folders"><SettingValue>{importContext.folders.length.toLocaleString()}</SettingValue></SettingRow>}
                </SettingsGroup>
              )}
              <SettingsGroup title="Import" description="Bring in Markdown, text and exported notes from other tools.">
                {importContext ? (
                  <Suspense fallback={loading("Loading import")}>
                    <ImportPanel workspaceId={importContext.workspaceId} folders={importContext.folders} onImport={importContext.onImport} />
                  </Suspense>
                ) : (
                  <p className="text-[13px] text-fg-muted">Open a workspace to import notes into it.</p>
                )}
              </SettingsGroup>
            </div>
          )}

          {activeTab === "appearance" && (
            <div className="space-y-5">
              <SettingsGroup>
                <SettingRow title="Theme" hint="Light, dark, or follow your device.">
                  <Segmented
                    size="sm"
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
              <SettingsGroup title="Aura mode" description="Changes the sidebar and accent colors. High contrast also strengthens text and borders.">
                <AuraModePicker />
              </SettingsGroup>
            </div>
          )}

          {activeTab === "editor" && (
            <SettingsGroup>
              <SettingRow title="Font size" hint="Scale the editor text for comfortable reading.">
                <Segmented size="sm" value={settings.fontSize} onChange={(sz) => onUpdateSettings({ ...settings, fontSize: sz })} items={FONT_ITEMS} />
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
            <Suspense fallback={loading()}>
              <ModelManagerSection />
            </Suspense>
          )}

          {activeTab === "developer" && (
            <Suspense fallback={loading()}>
              <DeveloperSettingsSection />
            </Suspense>
          )}

          {activeTab === "security" && (
            <div className="space-y-5">
              <SettingsGroup title="Sessions" description="Sign-in, multi-factor authentication and session length are managed by your identity provider.">
                <SettingRow title="This device"><SettingValue>{deviceLabel()}</SettingValue></SettingRow>
                <SettingRow title="Signed in as"><SettingValue>{email || "Unknown"}</SettingValue></SettingRow>
                <p className="pt-1 text-[12px] text-fg-muted">To end sessions on other devices, sign out there or ask your administrator to revoke access.</p>
              </SettingsGroup>
              <SettingsGroup title="Encryption">
                <p className="text-[13px] leading-relaxed text-fg-muted">
                  Notes travel to the server over HTTPS and every request carries a signed ID token. Storage encryption at rest is provided by your
                  deployment's database and is configured by your administrator. An offline copy of your notes is kept in this browser.
                </p>
              </SettingsGroup>
              <SettingsGroup title="Data">
                <SettingRow title="Export notes" hint={`Download every note on this device as JSON (${notes.length.toLocaleString()} note${notes.length === 1 ? "" : "s"}).`}>
                  <Button size="sm" variant="secondary" leadingIcon={<Download size={13} />} onClick={exportNotes} disabled={notes.length === 0} className="max-md:!h-10">
                    Export
                  </Button>
                </SettingRow>
              </SettingsGroup>
            </div>
          )}

          {activeTab === "ai" && (
            <div className="space-y-4">
              <SettingsGroup title="Usage and policy" description="AI actions are metered per month. Your organization's policy decides where AI requests may run.">
                <div className="pt-1.5">
                  <UsageSummary state={usage} onRetry={refreshUsage} />
                </div>
              </SettingsGroup>
              <p className="border-t border-line pt-3 text-[12px] text-fg-muted">The model and its settings are chosen by your workspace administrator on the server.</p>
            </div>
          )}

          {activeTab === "storage" && (
            <div className="space-y-5">
              <VaultSettings />
              <SettingsGroup title="Status" description="Notes sync to the server; an offline copy is kept in this browser.">
                <SettingRow title="Sync">
                  <div className="flex items-center gap-1.5">
                    {syncBadge ?? <SettingValue>Not reported</SettingValue>}
                    <Button size="sm" variant="secondary" loading={isSyncingNow} onClick={handleForceSync} leadingIcon={<RefreshCw size={13} />} disabled={!onForceSync} className="max-md:!h-10">
                      {isSyncingNow ? "Syncing" : "Sync now"}
                    </Button>
                    <Menu
                      align="end"
                      items={[
                        { id: "clear-cache", label: "Clear offline cache...", icon: <Trash2 size={13} />, danger: true, disabled: isSyncingNow || !onClearCache, onSelect: () => setConfirmClear(true) },
                      ]}
                      trigger={({ props }) => (
                        <IconButton {...props} size="sm" label="More sync actions" className="max-md:!h-10 max-md:!w-10">
                          <MoreHorizontal size={15} />
                        </IconButton>
                      )}
                    />
                  </div>
                </SettingRow>
                <SettingRow title="Pending changes"><SettingValue>{typeof pendingChanges === "number" ? pendingChanges.toLocaleString() : "Not reported"}</SettingValue></SettingRow>
                <SettingRow title="Notes on this device"><SettingValue>{notes.length.toLocaleString()}</SettingValue></SettingRow>
                <SettingRow title="Local size"><SettingValue>{formatBytes(localBytes)}</SettingValue></SettingRow>
                {lastSync && (
                  <SettingRow title="Last manual sync"><SettingValue>{lastSync.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</SettingValue></SettingRow>
                )}
              </SettingsGroup>

              {syncResult && <Alert tone={syncResult.tone} title={syncResult.tone === "danger" ? "Sync problem" : "Done"}>{syncResult.text}</Alert>}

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
            </div>
          )}

          {activeTab === "shortcuts" && (
            <SettingsGroup description="On macOS, use Cmd in place of Ctrl.">
              <ul>
                {SHORTCUTS.map(([cmd, keys]) => (
                  <li key={cmd} className="flex min-h-9 items-center justify-between gap-3 border-b border-line py-1.5 last:border-b-0">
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
