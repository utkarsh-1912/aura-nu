import type { Mongoose } from "mongoose";

/** Mongoose models for the legacy REST surface (notes/folders whole-set sync) and the org admin API. */
export function createModels(mongoose: Mongoose) {
  const reuse = (name: string, schema: InstanceType<Mongoose["Schema"]>): any => mongoose.models[name] || mongoose.model(name, schema);

  const NoteSchema = new mongoose.Schema({
    userEmail: { type: String, required: true },
    id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    departmentId: String,
    projectId: String,
    title: String,
    content: String,
    tags: [String],
    isPinned: Boolean,
    isShared: Boolean,
    isFavorite: Boolean,
    folder: String,
    createdAt: String,
    updatedAt: String,
    wordCount: Number,
    readingTime: Number,
    isArchived: Boolean,
    isTrashed: Boolean,
    isLocked: Boolean,
    status: String,
    versionHistory: [{ timestamp: String, content: String }],
  });
  NoteSchema.index({ userEmail: 1, id: 1 }, { unique: true });

  const FolderSchema = new mongoose.Schema({
    userEmail: { type: String, required: true },
    id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    name: { type: String, required: true },
    color: String,
    icon: String,
    isExpanded: Boolean,
  });
  FolderSchema.index({ userEmail: 1, id: 1 }, { unique: true });

  const OrgSchema = new mongoose.Schema({
    id: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    domain: String,
    logoUrl: String,
    tier: { type: String, enum: ["personal", "team", "enterprise"], default: "personal" },
    ownerId: { type: String, required: true },
    ownerEmail: { type: String, required: true },
    seats: { type: Number, default: 1 },
    usedSeats: { type: Number, default: 1 },
    storageUsedGB: { type: Number, default: 0 },
    storageLimitGB: { type: Number, default: 1 },
    ssoProvider: { type: String, default: null },
    ssoClientId: String,
    createdAt: { type: String, default: () => new Date().toISOString() },
    updatedAt: { type: String, default: () => new Date().toISOString() },
  });

  const DepartmentSchema = new mongoose.Schema({
    id: { type: String, required: true },
    orgId: { type: String, required: true },
    name: { type: String, required: true },
    icon: { type: String, default: "🏢" },
    color: { type: String, default: "#6366f1" },
    leadEmail: String,
    memberCount: { type: Number, default: 0 },
    workspaceCount: { type: Number, default: 0 },
    createdAt: { type: String, default: () => new Date().toISOString() },
  });
  DepartmentSchema.index({ orgId: 1, id: 1 }, { unique: true });

  const OrgMemberSchema = new mongoose.Schema({
    id: { type: String, required: true },
    orgId: { type: String, required: true },
    email: { type: String, required: true },
    displayName: String,
    orgRole: { type: String, enum: ["OrgOwner", "OrgAdmin", "BillingAdmin", "DeptLead", "Member"], default: "Member" },
    joinedAt: { type: String, default: () => new Date().toISOString() },
    lastActiveAt: String,
    departmentIds: [String],
    isOwner: { type: Boolean, default: false },
  });
  OrgMemberSchema.index({ orgId: 1, email: 1 }, { unique: true });
  OrgMemberSchema.index({ email: 1 });
  OrgMemberSchema.index({ orgId: 1, id: 1 });

  const AuditLogSchema = new mongoose.Schema({
    id: { type: String, required: true },
    orgId: { type: String, required: true },
    userEmail: { type: String, required: true },
    action: { type: String, required: true },
    resource: { type: String, required: true },
    resourceId: String,
    ipAddress: { type: String, default: "0.0.0.0" },
    userAgent: String,
    timestamp: { type: String, default: () => new Date().toISOString() },
    severity: { type: String, enum: ["info", "warning", "critical"], default: "info" },
    metadata: mongoose.Schema.Types.Mixed,
  });
  AuditLogSchema.index({ orgId: 1, timestamp: -1 });
  AuditLogSchema.index({ orgId: 1, severity: 1, timestamp: -1 });

  return {
    Note: reuse("Note", NoteSchema),
    Folder: reuse("Folder", FolderSchema),
    Org: reuse("Org", OrgSchema),
    Dept: reuse("Department", DepartmentSchema),
    OrgMember: reuse("OrgMember", OrgMemberSchema),
    AuditLog: reuse("AuditLog", AuditLogSchema),
  };
}
export type Models = ReturnType<typeof createModels>;
