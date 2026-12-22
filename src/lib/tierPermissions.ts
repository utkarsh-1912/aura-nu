import { UserTier, TierPermissions } from "../types";

export const TIER_PERMISSIONS: Record<UserTier, TierPermissions> = {
  personal: {
    maxWorkspaces: 3,
    maxMembersPerWorkspace: 1,
    maxDepartments: 0,
    canCreateDepts: false,
    canInviteMembers: false,
    canConfigureSSO: false,
    canExportAuditLogs: false,
    canAccessAdminConsole: false,
    canUseAdvancedAI: false,
    aiActionsPerMonth: 50,
    storageLimitGB: 1,
    canSetCustomDomain: false,
    prioritySupport: false,
  },
  team: {
    maxWorkspaces: 20,
    maxMembersPerWorkspace: 25,
    maxDepartments: 0,
    canCreateDepts: false,
    canInviteMembers: true,
    canConfigureSSO: false,
    canExportAuditLogs: false,
    canAccessAdminConsole: true,
    canUseAdvancedAI: true,
    aiActionsPerMonth: 500,
    storageLimitGB: 50,
    canSetCustomDomain: false,
    prioritySupport: false,
  },
  enterprise: {
    maxWorkspaces: -1, // unlimited
    maxMembersPerWorkspace: -1, // unlimited
    maxDepartments: -1, // unlimited
    canCreateDepts: true,
    canInviteMembers: true,
    canConfigureSSO: true,
    canExportAuditLogs: true,
    canAccessAdminConsole: true,
    canUseAdvancedAI: true,
    aiActionsPerMonth: -1, // unlimited
    storageLimitGB: -1, // unlimited
    canSetCustomDomain: true,
    prioritySupport: true,
  },
};

export function getTierPermissions(tier: UserTier): TierPermissions {
  return TIER_PERMISSIONS[tier];
}

export const TIER_LABELS: Record<UserTier, string> = {
  personal: "Personal",
  team: "Team",
  enterprise: "Enterprise",
};
