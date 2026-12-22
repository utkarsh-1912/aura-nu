import React from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Activity, Archive, BarChart3, Building2, CreditCard, Fingerprint, Gavel, KeyRound, ShieldCheck, Users } from "lucide-react";
import { Alert, Breadcrumbs, PageHeader, Select, cn } from "../ui";
import { ErrorAlert, OrgGate, OrgTopBar } from "../components/org/OrgShell";
import { ApiError, useMembers, useOrg, useResolvedOrgId } from "../components/org/orgApi";
import { AdminProvider } from "../components/admin/common";
import MembersSection from "../components/admin/MembersSection";
import DepartmentsSection from "../components/admin/DepartmentsSection";
import AuditSection from "../components/admin/AuditSection";
import AiPolicySection from "../components/admin/AiPolicySection";
import ScimSection from "../components/admin/ScimSection";
import RetentionSection from "../components/admin/RetentionSection";
import LegalHoldSection from "../components/admin/LegalHoldSection";
import { SsoSettingsSection } from "../features/sso";
import { BillingSection, UsageSection } from "../components/admin/UsageBillingSection";

export interface AdminConsolePageProps {
  theme: "light" | "dark";
  orgId: string;
  userEmail: string;
  onNavigateBack: () => void;
}

type SectionId = "members" | "departments" | "audit" | "retention" | "legal-hold" | "ai-policy" | "sso" | "scim" | "usage" | "billing";

const SECTIONS: { id: SectionId; label: string; icon: React.ReactNode; group: string }[] = [
  { id: "members", label: "Members", icon: <Users size={15} />, group: "People" },
  { id: "departments", label: "Departments", icon: <Building2 size={15} />, group: "People" },
  { id: "ai-policy", label: "AI policy", icon: <ShieldCheck size={15} />, group: "Security" },
  { id: "sso", label: "Single sign-on", icon: <Fingerprint size={15} />, group: "Security" },
  { id: "scim", label: "SCIM provisioning", icon: <KeyRound size={15} />, group: "Security" },
  { id: "audit", label: "Audit log", icon: <Activity size={15} />, group: "Security" },
  { id: "retention", label: "Data retention", icon: <Archive size={15} />, group: "Compliance" },
  { id: "legal-hold", label: "Legal hold", icon: <Gavel size={15} />, group: "Compliance" },
  { id: "usage", label: "Usage and plan", icon: <BarChart3 size={15} />, group: "Plan" },
  { id: "billing", label: "Billing", icon: <CreditCard size={15} />, group: "Plan" },
];
const isSection = (v: string | null): v is SectionId => !!v && SECTIONS.some((s) => s.id === v);

export default function AdminConsolePage({ orgId: propOrgId, userEmail }: AdminConsolePageProps) {
  const resolution = useResolvedOrgId(propOrgId);
  return <OrgGate resolution={resolution}>{(orgId) => <AdminConsole orgId={orgId} userEmail={userEmail} />}</OrgGate>;
}

function AdminConsole({ orgId, userEmail }: { orgId: string; userEmail: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const section: SectionId = isSection(params.get("section")) ? (params.get("section") as SectionId) : "members";
  const openInvite = params.get("invite") === "1";
  const org = useOrg(orgId);
  const members = useMembers(orgId);

  const me = members.data?.find((m) => m.email.toLowerCase() === userEmail.toLowerCase());
  const myRole = me?.orgRole ?? null;
  const canManage = myRole === "OrgOwner" || myRole === "OrgAdmin";
  const readOnly = !!myRole && !canManage;

  const go = (id: SectionId) => setParams({ section: id }, { replace: true });

  if (org.error instanceof ApiError && org.error.status === 404) {
    return (
      <div className="min-h-screen bg-surface text-fg">
        <OrgTopBar orgId={null} />
        <main className="mx-auto max-w-xl px-4 py-12"><ErrorAlert error={org.error} /></main>
      </div>
    );
  }

  const groups = [...new Set(SECTIONS.map((s) => s.group))];

  return (
    <AdminProvider value={{ orgId, userEmail, myRole, canManage }}>
      <div className="min-h-screen bg-surface text-fg">
        <OrgTopBar orgId={orgId} />
        <PageHeader
          title="Admin console"
          description="Manage members, security and plan for this organisation."
          breadcrumbs={
            <Breadcrumbs items={[{ label: org.data?.name ?? "Organisation", onClick: () => navigate(`/org/${encodeURIComponent(orgId)}`) }, { label: "Admin" }]} />
          }
        />

        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6 md:flex-row md:gap-8">
          <div className="md:hidden">
            <Select aria-label="Admin section" value={section} onChange={(e) => go(e.target.value as SectionId)} className="h-10 w-full">
              {SECTIONS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </Select>
          </div>

          <aside className="hidden w-52 shrink-0 md:block">
            <nav aria-label="Admin sections" className="sticky top-16 space-y-4">
              {groups.map((g) => (
                <div key={g}>
                  <p className="px-2.5 pb-1 text-[11px] font-medium text-fg-subtle">{g}</p>
                  <div className="flex flex-col gap-0.5">
                    {SECTIONS.filter((s) => s.group === g).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        aria-current={section === s.id ? "page" : undefined}
                        onClick={() => go(s.id)}
                        className={cn(
                          "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                          section === s.id ? "bg-accent-soft text-accent" : "text-fg-muted hover:bg-hover hover:text-fg",
                        )}
                      >
                        <span aria-hidden>{s.icon}</span>
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </nav>
          </aside>

          <main className="min-w-0 flex-1 space-y-4 pb-12">
            {readOnly && (
              <Alert tone="info" title="Read-only access">
                Your role can view some settings here. Owners and admins can make changes.
              </Alert>
            )}
            {section === "members" && <MembersSection openInvite={openInvite} />}
            {section === "departments" && <DepartmentsSection />}
            {section === "audit" && <AuditSection />}
            {section === "retention" && <RetentionSection />}
            {section === "legal-hold" && <LegalHoldSection />}
            {section === "ai-policy" && <AiPolicySection />}
            {section === "sso" && <SsoSettingsSection orgId={orgId} />}
            {section === "scim" && <ScimSection />}
            {section === "usage" && <UsageSection />}
            {section === "billing" && <BillingSection />}
          </main>
        </div>
      </div>
    </AdminProvider>
  );
}
