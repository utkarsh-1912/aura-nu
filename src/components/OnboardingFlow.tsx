import React, { useEffect, useRef, useState } from "react";
import { saveOnboardingRecord } from "../features/auth/onboarding";
import { useLocation } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Alert, Button, Field, Input, Logo, Progress, Select, cn } from "../ui";
import { useAuth } from "../features/auth/AuthProvider";
import { onboardingKey, readNext, workspaceHome, type OnboardingRecord } from "../features/auth/guards";
import { prefetchWorkspace } from "../features/auth/prefetch";
import { safeStorage } from "../features/auth/storage";

interface OnboardingFlowProps {
  theme: "light" | "dark";
  /** Called with the path to open once the onboarding record is saved. */
  onComplete: (to: string) => void;
}

const ROLES = ["Engineering", "Product", "Design", "Operations", "Sales or success", "Leadership", "Other"];
const TEAM_SIZES = ["Just me", "2-10", "11-50", "51-200", "201-1,000", "1,000+"];
const USE_CASES: { id: string; title: string; meta: string }[] = [
  { id: "knowledge-base", title: "Team knowledge base", meta: "Docs, runbooks and decisions in one place" },
  { id: "meeting-notes", title: "Meeting notes", meta: "Agendas, notes and follow-ups" },
  { id: "projects", title: "Project planning", meta: "Specs, plans and status" },
  { id: "research", title: "Research", meta: "Sources, findings and synthesis" },
  { id: "personal", title: "Personal notes", meta: "Your own notes and drafts" },
];

const STEPS = ["Workspace", "About you", "Use case"] as const;

export default function OnboardingFlow({ onComplete }: OnboardingFlowProps) {
  const { user } = useAuth();
  const location = useLocation();
  const [step, setStep] = useState(0);
  const [workspaceName, setWorkspaceName] = useState("");
  const [role, setRole] = useState("");
  const [teamSize, setTeamSize] = useState("");
  const [useCase, setUseCase] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    prefetchWorkspace();
  }, []);
  useEffect(() => {
    headingRef.current?.focus();
    setError("");
  }, [step]);

  if (!user) return null; // The route guard only renders onboarding for signed-in users.

  const validate = (): string => {
    if (step === 0) {
      const n = workspaceName.trim();
      if (!n) return "Enter a workspace name.";
      if (n.length > 60) return "Use 60 characters or fewer.";
    }
    if (step === 1 && (!role || !teamSize)) return "Choose your role and team size.";
    if (step === 2 && !useCase) return "Choose a primary use case.";
    return "";
  };

  const next = (e?: React.FormEvent) => {
    e?.preventDefault();
    const msg = validate();
    if (msg) {
      setError(msg);
      return;
    }
    if (step < STEPS.length - 1) {
      setStep(step + 1);
      return;
    }
    setSaving(true);
    const record: OnboardingRecord = {
      workspaceName: workspaceName.trim(),
      role,
      teamSize,
      useCase,
      completedAt: new Date().toISOString(),
    };
    saveOnboardingRecord(user.email, record); // also notifies the account sync so it reaches the server at once
    if (!safeStorage.getItem(onboardingKey(user.email))) {
      setSaving(false);
      setError("Could not save your setup because browser storage is blocked. Allow site data for this site and try again.");
      return;
    }
    onComplete(readNext(location.search) ?? workspaceHome(safeStorage, user.email));
  };

  return (
    <div className="flex min-h-screen flex-col items-center bg-surface px-4 py-6 text-fg">
      <header className="flex w-full max-w-[480px] items-center justify-between">
        <Logo size={24} />
        <span className="text-[12px] text-fg-muted">{user.email}</span>
      </header>

      <main className="flex w-full max-w-[480px] flex-1 flex-col justify-center py-8">
        <div className="mb-6 space-y-2">
          <p className="text-[12px] text-fg-muted">
            Step {step + 1} of {STEPS.length}: {STEPS[step]}
          </p>
          <Progress value={step + 1} max={STEPS.length} label={`Step ${step + 1} of ${STEPS.length}`} />
        </div>

        <form noValidate onSubmit={next} className="rounded-lg border border-line bg-panel p-6 shadow-soft sm:p-8">
          {step === 0 && (
            <div className="space-y-5">
              <div>
                <h1 ref={headingRef} tabIndex={-1} className="text-[20px] font-semibold tracking-tight outline-none">
                  Name your workspace
                </h1>
                <p className="mt-1 text-[13px] text-fg-muted">Usually your company or team name. You can change it later.</p>
              </div>
              <Field label="Workspace name" error={error || undefined}>
                {(p) => <Input {...p} size="lg" autoFocus value={workspaceName} maxLength={60} onChange={(e) => setWorkspaceName(e.target.value)} placeholder="Company or team name" />}
              </Field>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-5">
              <div>
                <h1 ref={headingRef} tabIndex={-1} className="text-[20px] font-semibold tracking-tight outline-none">
                  Tell us about your team
                </h1>
                <p className="mt-1 text-[13px] text-fg-muted">Used to tailor defaults. It is not shared.</p>
              </div>
              <Field label="Your role">
                {(p) => (
                  <Select {...p} className="!h-10" value={role} onChange={(e) => setRole(e.target.value)}>
                    <option value="">Select a role</option>
                    {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </Select>
                )}
              </Field>
              <Field label="Team size" error={error || undefined}>
                {(p) => (
                  <Select {...p} className="!h-10" value={teamSize} onChange={(e) => setTeamSize(e.target.value)}>
                    <option value="">Select team size</option>
                    {TEAM_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </Select>
                )}
              </Field>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h1 ref={headingRef} tabIndex={-1} className="text-[20px] font-semibold tracking-tight outline-none">
                  What will you use Aura for first?
                </h1>
                <p className="mt-1 text-[13px] text-fg-muted">Pick the closest match. Your workspace starts empty either way.</p>
              </div>
              <div role="radiogroup" aria-label="Primary use case" className="space-y-2">
                {USE_CASES.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    role="radio"
                    aria-checked={useCase === u.id}
                    onClick={() => setUseCase(u.id)}
                    className={cn(
                      "flex w-full flex-col items-start rounded-md border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-accent",
                      useCase === u.id ? "border-accent bg-accent-soft" : "border-line hover:bg-hover",
                    )}
                  >
                    <span className="text-[13px] font-medium text-fg">{u.title}</span>
                    <span className="text-[12px] text-fg-muted">{u.meta}</span>
                  </button>
                ))}
              </div>
              {error && <Alert tone="danger" title={error} />}
            </div>
          )}

          <div className="mt-8 flex items-center justify-between">
            {step > 0 ? (
              <Button variant="ghost" leadingIcon={<ArrowLeft size={14} />} onClick={() => setStep(step - 1)}>
                Back
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" variant="primary" size="lg" loading={saving}>
              {step < STEPS.length - 1 ? "Continue" : "Open workspace"}
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}
