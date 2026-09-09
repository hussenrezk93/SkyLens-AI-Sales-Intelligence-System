import type { UserRole } from '../generated/prisma/enums.js';

/**
 * The role/permission matrix from BRD section 5, expressed once so that route
 * handlers ask "may this principal do X?" instead of re-deriving policy from a
 * role name. Adding a role later means editing this table and nothing else.
 */

export const Permission = {
  /** View company data and leads — both roles. */
  COMPANY_VIEW: 'company:view',
  COMPANY_EDIT: 'company:edit',

  /** Company Brain: Admin edits, Sales views and uses. */
  BRAIN_VIEW: 'brain:view',
  BRAIN_EDIT: 'brain:edit',

  /** Services: Admin manages, Sales views and uses. */
  SERVICE_VIEW: 'service:view',
  SERVICE_MANAGE: 'service:manage',

  CAMPAIGN_VIEW: 'campaign:view',
  CAMPAIGN_CREATE: 'campaign:create',
  CAMPAIGN_EDIT: 'campaign:edit',

  /** Generate Leads — both roles (FR-CA-01, BR-12). */
  LEADS_GENERATE: 'leads:generate',
  LEAD_VIEW: 'lead:view',
  /** Printable lead list — both roles (BRD 7.9). */
  LEAD_PRINT: 'lead:print',

  /** Budget: Admin sees everything, Sales only a limited summary. */
  BUDGET_VIEW_SUMMARY: 'budget:view-summary',
  BUDGET_VIEW_FULL: 'budget:view-full',
  BUDGET_MANAGE: 'budget:manage',

  /** Recording outcomes and answering adaptive feedback — both roles. */
  OUTCOME_RECORD: 'outcome:record',
  FEEDBACK_ANSWER: 'feedback:answer',

  /** Learning: everyone may read, only Admin may accept or ignore (BR-11). */
  LEARNING_VIEW: 'learning:view',
  LEARNING_DECIDE: 'learning:decide',

  /** User and role administration — Admin only. */
  USER_MANAGE: 'user:manage',

  /** Source connectors — Admin only. */
  CONNECTOR_MANAGE: 'connector:manage',

  DASHBOARD_VIEW: 'dashboard:view',
} as const;

export type PermissionValue = (typeof Permission)[keyof typeof Permission];

/**
 * Note what is absent: no role holds a "edit score" permission. BR-02 forbids
 * manual score changes for everyone, including Admin, so the capability simply
 * does not exist rather than being granted and then blocked.
 */
const SALES_PERMISSIONS: PermissionValue[] = [
  Permission.COMPANY_VIEW,
  Permission.BRAIN_VIEW,
  Permission.SERVICE_VIEW,
  Permission.CAMPAIGN_VIEW,
  Permission.CAMPAIGN_CREATE,
  Permission.CAMPAIGN_EDIT,
  Permission.LEADS_GENERATE,
  Permission.LEAD_VIEW,
  Permission.LEAD_PRINT,
  Permission.BUDGET_VIEW_SUMMARY,
  Permission.OUTCOME_RECORD,
  Permission.FEEDBACK_ANSWER,
  Permission.LEARNING_VIEW,
  Permission.DASHBOARD_VIEW,
];

const ADMIN_PERMISSIONS: PermissionValue[] = [
  ...SALES_PERMISSIONS,
  Permission.COMPANY_EDIT,
  Permission.BRAIN_EDIT,
  Permission.SERVICE_MANAGE,
  Permission.BUDGET_VIEW_FULL,
  Permission.BUDGET_MANAGE,
  Permission.LEARNING_DECIDE,
  Permission.USER_MANAGE,
  Permission.CONNECTOR_MANAGE,
];

const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<PermissionValue>> = {
  ADMIN: new Set(ADMIN_PERMISSIONS),
  SALES: new Set(SALES_PERMISSIONS),
};

export const hasPermission = (role: UserRole, permission: PermissionValue): boolean =>
  ROLE_PERMISSIONS[role]?.has(permission) ?? false;

/** The full permission list for a role — returned by `/auth/me` so the UI can
 *  hide actions the user cannot perform instead of guessing from the role. */
export const permissionsForRole = (role: UserRole): PermissionValue[] => [
  ...(ROLE_PERMISSIONS[role] ?? new Set<PermissionValue>()),
];
