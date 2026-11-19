// Shared admin types — used across multiple tab components

export interface User {
  id: string;
  full_name: string;
  email: string;
  role: string;
  is_admin: boolean;
  is_active: boolean;
  department_name?: string;
  department_id?: string;
  avatar_url?: string | null;
  notify_email:      boolean;
  notify_gchat:      boolean;
  gchat_webhook_url: string | null;
  /** 日当 (yen/day), set per user. Falls back to the role's rate when null. */
  daily_allowance_rate?: number | null;
  /** KOT（King of Time）の従業員コード。null = 未連携。 */
  kot_employee_code?: string | null;
  /** 定期区間 — pre-fills 外出届 legs. null = 未設定. */
  commuter_pass?: { from: string; to: string } | null;
  /** Pages this user may open. Per user, not per role (migration 104). */
  nav_pages?: string[] | null;
  /** 勤務地 — drives the 通勤手当 cap and distance bands (migration 113). */
  work_location_id?: string | null;
  work_location_name?: string | null;
}

export interface Department { id: string; name: string; code: string }

export interface RouteStep {
  id: string;
  step_order: number;
  label: string;
  action_type: string;
  approver_name?: string;
  approver_id?: string;
  approver_avatar?: string | null;
}

export interface ApprovalRoute {
  id: string;
  name: string;
  stage: string;
  is_active: boolean;
  template_name: string;
  template_code: string;
  template_id: string;
  department_name: string;
  department_id: string;
  steps: RouteStep[];
}

export interface Template { id: string; code: string; title_ja: string }
