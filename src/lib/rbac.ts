// AXIOM — role-based access control.
// This module is the SINGLE SOURCE OF TRUTH for the permission MATRIX.
// The matrix is APPLIED by src/lib/route-guards.ts (authenticateRequest +
// authorizeUser), which every authenticated API route must call — see
// ADR-013. Frontend hiding is cosmetic only and never a security boundary.
//
// Roles: SUPER_ADMIN | ADMIN | TEACHER (see prisma/schema.prisma).

export type Role = "SUPER_ADMIN" | "ADMIN" | "TEACHER";

export const PERMISSIONS = [
  // school & platform
  "school.settings.read",
  "school.settings.write",
  "users.manage",
  "audit.read",
  "ai.configure",
  "mcp.manage",
  "backup.manage",
  // academic configuration
  "academic.read",
  "academic.write",
  "teachers.manage",
  "rooms.manage",
  // demands
  "demands.submit",
  "demands.read.own",
  "demands.review",
  // constraints & scheduling
  "constraints.manage",
  "timetable.read",
  "timetable.read.own",
  "timetable.generate",
  "timetable.edit",
  "timetable.publish",
  // reporting & sharing
  "export.run",
  "publiclinks.manage",
  "notifications.read",
  "announcements.manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const TEACHER: Permission[] = [
  "demands.submit",
  "demands.read.own",
  "timetable.read.own",
  "notifications.read",
];

const ADMIN: Permission[] = [
  "school.settings.read",
  "academic.read",
  "academic.write",
  "teachers.manage",
  "rooms.manage",
  "demands.review",
  "constraints.manage",
  "timetable.read",
  "timetable.generate",
  "timetable.edit",
  "timetable.publish",
  "export.run",
  "publiclinks.manage",
  "notifications.read",
  "announcements.manage",
];

const SUPER_ADMIN: Permission[] = [
  ...ADMIN,
  "school.settings.write",
  "users.manage",
  "audit.read",
  "ai.configure",
  "mcp.manage",
  "backup.manage",
];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  TEACHER,
  ADMIN,
  SUPER_ADMIN,
};

/** Backend authorization check (matrix lookup). Applied via route-guards. */
export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}
