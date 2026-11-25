/**
 * 監査ログ — company-wide audit trail.
 *
 * Answers "who did what, to which application, when, and under whose authority". Override
 * rows (代理承認 / 管理者代行 / 全社承認) are tinted so a scan finds them without filtering.
 *
 * 申請 / システム: application trail vs everything else — logins, failed logins, user and
 * permission changes, approval-route edits and every other admin write (backend
 * services/auditLog.ts + middlewares/auditAdminChanges.ts).
 */
import { useState } from 'react';
import { useQuery, useInfiniteQuery, keepPreviousData } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import apiClient from '../../services/apiClient';
import { useLang } from '../../context/LanguageContext';
import UserAvatar from '../common/UserAvatar';
import CustomSelect from '../forms/CustomSelect';
import CalendarPicker from '../forms/CalendarPicker';
import QueryState from '../common/QueryState';
import { ActedAsPill, isOverride } from '../common/ActedAs';

interface AuditRow {
  id:                 string;
  action:             string;
  entity_type:        string;
  entity_id:          string | null;
  metadata:           Record<string, unknown> | null;
  created_at:         string;
  actor_id:           string | null;
  actor_name:         string | null;
  actor_avatar:       string | null;
  application_number: string | null;
  template_name:      string | null;
  applicant_name:     string | null;
  assigned_name:      string | null;
  target_name:        string | null;
  ip_address:         string | null;
}

type Category = '' | 'application' | 'system';

const PAGE = 50;

// Japanese labels for the action names. Unknown actions fall back to the raw name — better a
// readable constant than a lookup that silently hides a new event type.
const ACTION_LABEL: Record<string, { ja: string; en: string }> = {
  APPLICATION_SUBMIT:         { ja: '申請提出',           en: 'Submitted' },
  DRAFT_SUBMIT:               { ja: '下書き提出',         en: 'Draft submitted' },
  RESUBMIT:                   { ja: '再提出',             en: 'Resubmitted' },
  APPROVAL_APPROVE:           { ja: '承認',               en: 'Approved' },
  APPROVAL_RETURN:            { ja: '差し戻し',           en: 'Returned' },
  APPROVAL_REJECT:            { ja: '却下',               en: 'Rejected' },
  OUT_OF_ROUTE_APPROVAL:      { ja: 'ルート外操作',       en: 'Out-of-route action' },
  SETTLEMENT_START:           { ja: '精算開始',           en: 'Settlement started' },
  SETTLEMENT_SUBMIT:          { ja: '精算提出',           en: 'Settlement submitted' },
  SETTLEMENT_RESUBMIT:        { ja: '精算再提出',         en: 'Settlement resubmitted' },
  SETTLEMENT_AMOUNT_ADJUSTED: { ja: '金額調整',           en: 'Amount adjusted' },
  ACCOUNTING_APPROVE:         { ja: '経理承認',           en: 'Accounting approved' },
  ACCOUNTING_CLOSE:           { ja: '精算完了',           en: 'Settlement closed' },
  APPLICATION_CANCELLED:      { ja: '申請取り消し',       en: 'Cancelled by applicant' },
  APPLICATION_PURGED:         { ja: '取り消し後の自動削除', en: 'Auto-purged after cancel' },
  FILE_REMOVED:               { ja: 'ファイル削除',       en: 'File removed' },
  DRIVE_AUDIT_RUN:            { ja: 'Drive点検',          en: 'Drive audit run' },
  APPLICATION_ARCHIVE:        { ja: 'アーカイブ',         en: 'Archived' },
  APPLICATION_UNARCHIVE:      { ja: 'アーカイブ解除',     en: 'Unarchived' },
  APPLICATION_HARD_DELETE:    { ja: '完全削除',           en: 'Hard deleted' },
  DEPARTMENT_CREATE:          { ja: '部署作成',           en: 'Department created' },
  DEPARTMENT_UPDATE:          { ja: '部署更新',           en: 'Department updated' },
  ROLE_CREATE:                { ja: '役職作成',           en: 'Role created' },
  ROLE_UPDATE:                { ja: '役職更新',           en: 'Role updated' },
  ADMIN_DELETE_APPLICATION:   { ja: '管理者削除',         en: 'Deleted by admin' },
  LOGIN:                      { ja: 'ログイン',           en: 'Signed in' },
  LOGIN_FAILED:               { ja: 'ログイン失敗',       en: 'Sign-in failed' },
  LOGOUT:                     { ja: 'ログアウト',         en: 'Signed out' },
  MASTER_ADMIN_LOGIN:         { ja: '管理者代行ログイン', en: 'Master admin sign-in' },
  USER_CREATE:                { ja: 'ユーザー作成',       en: 'User created' },
  USER_UPDATE:                { ja: 'ユーザー更新',       en: 'User updated' },
  USER_DELETE:                { ja: 'ユーザー削除・無効化', en: 'User deleted / disabled' },
  ADMIN_GRANTED:              { ja: '管理者を付与',       en: 'Admin granted' },
  ADMIN_REVOKED:              { ja: '管理者を解除',       en: 'Admin revoked' },
  PERMISSION_CHANGE:          { ja: '権限変更',           en: 'Permissions changed' },
  ROUTE_SLOTS_UPDATE:         { ja: '承認ルート変更',     en: 'Approval route changed' },
  PROFILE_UPDATE:             { ja: 'プロフィール更新',   en: 'Profile updated' },
  ADMIN_CHANGE:               { ja: '設定変更',           en: 'Settings changed' },
  DAILY_RATE_SCHEDULED:       { ja: '日当改定',           en: 'Daily rate scheduled' },
  DAILY_RATE_UNSCHEDULED:     { ja: '日当改定の取消',     en: 'Daily rate unscheduled' },
  REMINDER_SETTINGS_UPDATED:  { ja: 'リマインド設定',     en: 'Reminder settings' },
  WORK_LOCATION_CREATE:       { ja: '勤務地作成',         en: 'Work location created' },
  WORK_LOCATION_UPDATE:       { ja: '勤務地更新',         en: 'Work location updated' },
  WORK_LOCATION_DELETE:       { ja: '勤務地削除',         en: 'Work location deleted' },
  COMMUTE_RULES_VERSION_CREATE: { ja: '通勤ルール改定',   en: 'Commute rules revised' },
  COMMUTE_RULES_VERSION_DELETE: { ja: '通勤ルール改定の削除', en: 'Commute revision deleted' },
};

/* ADMIN_CHANGE rows carry the admin area they touched (first path segment). */
const AREA_LABEL: Record<string, { ja: string; en: string }> = {
  'form-templates':         { ja: 'フォーム',         en: 'Forms' },
  templates:                { ja: 'フォーム設定',     en: 'Form settings' },
  'approval-patterns':      { ja: '承認パターン',     en: 'Approval patterns' },
  'approval-slots':         { ja: '承認スロット',     en: 'Approval slots' },
  'notification-templates': { ja: '通知テンプレート', en: 'Notification templates' },
  users:                    { ja: 'ユーザー',         en: 'Users' },
  holidays:                 { ja: '会社休日',         en: 'Holidays' },
  routes:                   { ja: '承認ルート',       en: 'Routes' },
  reminders:                { ja: 'リマインド',       en: 'Reminders' },
  'role-permissions':       { ja: '役職権限',         en: 'Role permissions' },
};
const METHOD_LABEL: Record<string, { ja: string; en: string }> = {
  POST:   { ja: '作成', en: 'create' },
  PUT:    { ja: '更新', en: 'update' },
  PATCH:  { ja: '更新', en: 'update' },
  DELETE: { ja: '削除', en: 'delete' },
};

/* Field names in USER_UPDATE / PROFILE_UPDATE diffs, and capability names in PERMISSION_CHANGE. */
const FIELD_LABEL: Record<string, { ja: string; en: string }> = {
  full_name:            { ja: '氏名',         en: 'Name' },
  email:                { ja: 'メール',       en: 'Email' },
  role:                 { ja: '役職',         en: 'Role' },
  is_admin:             { ja: '管理者',       en: 'Admin' },
  department_id:        { ja: '部署',         en: 'Department' },
  is_active:            { ja: '有効',         en: 'Active' },
  daily_allowance_rate: { ja: '日当',         en: 'Daily rate' },
  work_location_id:     { ja: '勤務地',       en: 'Work location' },
  nav_pages:            { ja: '表示ページ',   en: 'Pages' },
  kot_employee_code:    { ja: 'KOT従業員コード', en: 'KOT code' },
  commuter_pass:        { ja: '定期区間',     en: 'Commuter pass' },
  password:             { ja: 'パスワード',   en: 'Password' },
  can_submit:           { ja: '申請の作成',   en: 'Submit' },
  can_approve:          { ja: '承認者として指名可能', en: 'Approver' },
  can_settle:           { ja: '精算管理アクセス', en: 'Settlement' },
  can_admin:            { ja: '管理者パネルアクセス', en: 'Admin panel' },
  can_view_all:         { ja: '全社閲覧',     en: 'View all' },
  can_approve_all:      { ja: '全社承認',     en: 'Approve all' },
};
const EFFECT_LABEL: Record<string, { ja: string; en: string }> = {
  NONE: { ja: 'なし', en: 'none' }, ALLOW: { ja: '付与', en: 'granted' }, DENY: { ja: '拒否', en: 'denied' },
};
const FAIL_REASON: Record<string, { ja: string; en: string }> = {
  unknown_email:      { ja: '未登録のメール',     en: 'unknown email' },
  wrong_password:     { ja: 'パスワード誤り',     en: 'wrong password' },
  account_disabled:   { ja: '無効なアカウント',   en: 'disabled account' },
  google_only:        { ja: 'Googleログイン専用', en: 'Google-only account' },
  domain_not_allowed: { ja: '許可外ドメイン',     en: 'domain not allowed' },
};
const L = (m: Record<string, { ja: string; en: string }>, k: unknown, en: boolean): string =>
  m[String(k)]?.[en ? 'en' : 'ja'] ?? String(k);

/* One value in a from → to pair, in words. */
function fmt(v: unknown, en: boolean, effect = false): string {
  if (v === null || v === undefined || v === '') return '—';
  if (effect) return L(EFFECT_LABEL, v, en);
  if (typeof v === 'boolean') return v ? (en ? 'yes' : 'あり') : (en ? 'no' : 'なし');
  if (Array.isArray(v)) return v.length ? v.join(', ') : '—';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('from' in o && 'to' in o) return `${o.from}–${o.to}`;      // 定期区間
    return JSON.stringify(o);
  }
  return String(v);
}

/** 「表示ページ: /dashboard → /dashboard, /admin」 lines for a diff in metadata.changes. */
function Changes({ changes, en, effect }: { changes: Record<string, { from: unknown; to: unknown }>; en: boolean; effect?: boolean }) {
  return (
    <>
      {Object.entries(changes).map(([k, c]) => (
        <span key={k} className="block break-words max-w-[340px]">
          <span className="text-warmgray-400">{L(FIELD_LABEL, k, en)}: </span>
          <span className="line-through decoration-warmgray-300 text-warmgray-400">{fmt(c.from, en, effect)}</span>
          <span className="mx-1 text-warmgray-300">→</span>
          <span className="font-semibold text-warmgray-700">{fmt(c.to, en, effect)}</span>
        </span>
      ))}
    </>
  );
}

// Tone by severity: destructive red, out-of-route ringo, money mustard, rest neutral.
const ACTION_TONE: Record<string, string> = {
  APPLICATION_PURGED:         'bg-red-100 text-red-700',
  FILE_REMOVED:               'bg-red-100 text-red-700',
  APPLICATION_CANCELLED:      'bg-amber-100 text-amber-800',
  APPLICATION_HARD_DELETE:    'bg-red-100 text-red-700',
  ADMIN_DELETE_APPLICATION:   'bg-red-100 text-red-700',
  APPROVAL_REJECT:            'bg-red-100 text-red-700',
  OUT_OF_ROUTE_APPROVAL:      'bg-ringo-100 text-ringo-700',
  APPROVAL_RETURN:            'bg-amber-100 text-amber-800',
  ACCOUNTING_CLOSE:           'bg-mustard-100 text-mustard-700',
  SETTLEMENT_AMOUNT_ADJUSTED: 'bg-mustard-100 text-mustard-700',
  APPROVAL_APPROVE:           'bg-emerald-100 text-emerald-700',
  LOGIN_FAILED:               'bg-red-100 text-red-700',
  USER_DELETE:                'bg-red-100 text-red-700',
  ADMIN_GRANTED:              'bg-ringo-100 text-ringo-700',
  ADMIN_REVOKED:              'bg-ringo-100 text-ringo-700',
  PERMISSION_CHANGE:          'bg-ringo-100 text-ringo-700',
  MASTER_ADMIN_LOGIN:         'bg-ringo-100 text-ringo-700',
  ROUTE_SLOTS_UPDATE:         'bg-amber-100 text-amber-800',
  LOGIN:                      'bg-sky-50 text-sky-700',
  LOGOUT:                     'bg-sky-50 text-sky-700',
};

export default function AuditLogsTab({ showToast }: { showToast: (m: string, t?: 'success' | 'error') => void }) {
  const { lang } = useLang();
  const dateLocale = lang === 'en' ? 'en-US' : 'ja-JP';
  const en = lang === 'en';
  const [category, setCategory] = useState<Category>('');
  const [action, setAction] = useState('');
  const [actor,  setActor]  = useState('');
  const [from,   setFrom]   = useState('');
  const [to,     setTo]     = useState('');
  // Seeded from the URL so 「監査ログ」 on an application lands here already filtered to it.
  // Read once as the initial value — re-seeding on every searchParams change would fight the
  // admin the moment they edit or clear the box.
  const [searchParams] = useSearchParams();
  const [entity, setEntity] = useState(() => searchParams.get('entity_id') ?? '');

  const { data: actionData } = useQuery<{ items: { action: string; n: number }[] }>({
    queryKey: ['auditActions'],
    queryFn: async () => (await apiClient.get('/admin/audit-logs/actions')).data,
    staleTime: 5 * 60_000,
  });

  const q = useInfiniteQuery<{ items: AuditRow[]; hasMore: boolean; nextBeforeId: string | null }>({
    queryKey: ['auditLogs', category, action, actor, entity, from, to],
    queryFn: async ({ pageParam }) => {
      const p = new URLSearchParams({ limit: String(PAGE) });
      if (category) p.set('category', category);
      if (action) p.set('action', action);
      if (actor)  p.set('actor', actor);
      if (entity) p.set('entity_id', entity);
      if (from)   p.set('from', from);
      if (to)     p.set('to', to);
      if (pageParam) p.set('before_id', String(pageParam));
      return (await apiClient.get(`/admin/audit-logs?${p}`)).data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBeforeId ?? undefined,
    placeholderData: keepPreviousData,
    /* A trail is read while things happen: refresh while the tab is on screen. Approval
       events are written by many code paths, so polling the newest page is the one
       mechanism that covers all of them. Paused when the browser tab is hidden. */
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });

  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];

  const actionOptions = [
    { value: '', label: lang === 'en' ? 'All actions' : 'すべての操作' },
    ...(actionData?.items ?? []).map((a) => ({
      value: a.action,
      label: `${(ACTION_LABEL[a.action]?.[lang === 'en' ? 'en' : 'ja']) ?? a.action} (${a.n})`,
    })),
  ];

  const clearFilters = () => { setCategory(''); setAction(''); setActor(''); setEntity(''); setFrom(''); setTo(''); };
  const hasFilters = Boolean(category || action || actor || entity || from || to);

  const copyId = (id: string | null) => {
    if (!id) return;
    void navigator.clipboard?.writeText(id);
    showToast(lang === 'en' ? 'ID copied' : 'IDをコピーしました');
  };

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="card flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-[11px] font-bold text-warmgray-500 mb-1">
            {en ? 'Category' : '種類'}
          </label>
          {/* Small segmented control — same pattern as 全員 / 有効 / 無効 in ユーザー管理. */}
          <div className="inline-flex rounded-lg bg-warmgray-100 p-0.5 text-xs font-semibold" role="group">
            {([['', en ? 'All' : 'すべて'], ['application', en ? 'Applications' : '申請'], ['system', en ? 'System' : 'システム']] as const).map(([v, label]) => (
              <button key={v || 'all'} type="button" onClick={() => setCategory(v)} aria-pressed={category === v}
                className={`px-3 py-1.5 rounded-md transition-colors ${category === v ? 'bg-warmgray-800 text-white shadow-sm' : 'text-warmgray-500 hover:text-warmgray-800'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="min-w-[200px]">
          <label className="block text-[11px] font-bold text-warmgray-500 mb-1">
            {lang === 'en' ? 'Action' : '操作種別'}
          </label>
          <CustomSelect value={action} onChange={setAction} options={actionOptions} />
        </div>
        <div className="min-w-[160px]">
          <label className="block text-[11px] font-bold text-warmgray-500 mb-1">
            {lang === 'en' ? 'Actor' : '実行者'}
          </label>
          <input
            value={actor}
            onChange={(e) => setActor(e.target.value)}
            placeholder={lang === 'en' ? 'Name or user ID…' : '氏名 / ユーザーID…'}
            className="input w-full text-sm"
          />
        </div>
        <div className="min-w-[210px]">
          <label className="block text-[11px] font-bold text-warmgray-500 mb-1">
            {lang === 'en' ? 'Application' : '申請'}
          </label>
          <input
            value={entity}
            onChange={(e) => setEntity(e.target.value)}
            placeholder={lang === 'en' ? 'App ID or number…' : '申請ID / 申請番号…'}
            className="input w-full text-sm font-mono"
          />
        </div>
        <div>
          <label className="block text-[11px] font-bold text-warmgray-500 mb-1">
            {lang === 'en' ? 'From' : '開始日'}
          </label>
          <CalendarPicker value={from} onChange={setFrom} />
        </div>
        <div>
          <label className="block text-[11px] font-bold text-warmgray-500 mb-1">
            {lang === 'en' ? 'To' : '終了日'}
          </label>
          <CalendarPicker value={to} onChange={setTo} />
        </div>
        {hasFilters && (
          <button onClick={clearFilters} className="btn btn-ghost text-sm">
            {lang === 'en' ? 'Clear' : 'クリア'}
          </button>
        )}
        <span className="ml-auto text-xs text-warmgray-400">
          {rows.length}{q.hasNextPage ? '+' : ''} {lang === 'en' ? 'entries' : '件'}
        </span>
      </div>

      <QueryState
        isLoading={q.isLoading}
        isError={q.isError}
        isEmpty={rows.length === 0}
        error={q.error}
        onRetry={() => void q.refetch()}
        empty={
          <div className="card py-14 text-center text-sm text-warmgray-400">
            {lang === 'en' ? 'No audit entries match these filters' : '条件に一致する監査ログはありません'}
          </div>
        }
      >
        <div className="card overflow-x-auto">
          <table className="table-base w-full">
            <thead>
              <tr>
                <th className="whitespace-nowrap">{lang === 'en' ? 'When' : '日時'}</th>
                <th>{lang === 'en' ? 'Actor' : '実行者'}</th>
                <th>{lang === 'en' ? 'Action' : '操作'}</th>
                <th>{lang === 'en' ? 'Target' : '対象'}</th>
                <th>{lang === 'en' ? 'Details' : '詳細'}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const meta = (r.metadata ?? {}) as Record<string, any>;
                const override = isOverride(meta.acted_as) || r.action === 'OUT_OF_ROUTE_APPROVAL';
                const assigned = r.assigned_name ?? null;
                return (
                  <tr key={r.id} className={override ? 'bg-ringo-50/50' : undefined}>
                    <td className="whitespace-nowrap text-xs text-warmgray-500 align-top">
                      {new Date(r.created_at).toLocaleString(dateLocale)}
                    </td>
                    <td className="align-top">
                      {r.actor_name ? (
                        <span className="flex items-center gap-1.5">
                          <UserAvatar name={r.actor_name} avatarUrl={r.actor_avatar} size={5} />
                          <span className="text-sm text-warmgray-700 truncate max-w-[130px]">{r.actor_name}</span>
                        </span>
                      ) : (
                        // Never invent an actor: pre-fix rows recorded none.
                        <span className="text-xs text-warmgray-400 italic">
                          {lang === 'en' ? 'not recorded' : '記録なし'}
                        </span>
                      )}
                    </td>
                    <td className="align-top">
                      <span className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-bold whitespace-nowrap ${ACTION_TONE[r.action] ?? 'bg-warmgray-100 text-warmgray-600'}`}>
                        {ACTION_LABEL[r.action]?.[lang === 'en' ? 'en' : 'ja'] ?? r.action}
                      </span>
                      {isOverride(meta.acted_as) && (
                        <span className="block mt-1"><ActedAsPill actedAs={meta.acted_as} lang={lang} /></span>
                      )}
                    </td>
                    <td className="align-top">
                      {r.entity_id && r.entity_type === 'application' ? (
                        <span className="flex items-center gap-1.5">
                          <Link to={`/applications/${r.entity_id}`} className="text-sm font-semibold text-ringo-600 hover:underline">
                            {r.application_number ?? (lang === 'en' ? '(no number)' : '(番号なし)')}
                          </Link>
                          {/* Isolate this record's whole trail without copy-pasting its id. */}
                          <button
                            onClick={() => setEntity(r.entity_id!)}
                            title={lang === 'en' ? 'Only this application' : 'この申請のみ表示'}
                            className="text-[11px] text-warmgray-300 hover:text-ringo-500"
                          >
                            ⌕
                          </button>
                        </span>
                      ) : r.target_name || meta.email ? (
                        <span className="text-sm text-warmgray-700">
                          {r.target_name ?? String(meta.email)}
                        </span>
                      ) : r.action === 'ADMIN_CHANGE' ? (
                        <span className="text-sm text-warmgray-700">{L(AREA_LABEL, meta.area, en)}</span>
                      ) : (
                        <button onClick={() => copyId(r.entity_id)} className="text-xs text-warmgray-400 hover:text-warmgray-700">
                          {r.entity_type}
                        </button>
                      )}
                      {r.template_name && (
                        <span className="block text-[11px] text-warmgray-400 truncate max-w-[160px]">{r.template_name}</span>
                      )}
                      {r.applicant_name && (
                        <span className="block text-[11px] text-warmgray-400 truncate max-w-[160px]">
                          {lang === 'en' ? 'by ' : '申請者: '}{r.applicant_name}
                        </span>
                      )}
                    </td>
                    <td className="align-top text-xs text-warmgray-600">
                      {/* Who was bypassed matters most — say it in words, not raw JSON. */}
                      {assigned && (
                        <span className="block">
                          {lang === 'en' ? 'Acted for: ' : '本来の承認者: '}
                          <span className="font-semibold text-warmgray-700">{assigned}</span>
                        </span>
                      )}
                      {meta.changes && typeof meta.changes === 'object' && (
                        <Changes changes={meta.changes} en={en} effect={r.action === 'PERMISSION_CHANGE'} />
                      )}
                      {(r.action === 'LOGIN' || r.action === 'LOGIN_FAILED' || r.action === 'MASTER_ADMIN_LOGIN') && (
                        <span className="block">
                          {meta.method === 'google' ? 'Google' : (en ? 'Password' : 'パスワード')}
                          {meta.first_login ? (en ? ' · first sign-in (account created)' : ' ・初回ログイン（アカウント作成）') : ''}
                          {meta.reason ? <span className="text-red-600"> ・{L(FAIL_REASON, meta.reason, en)}</span> : null}
                        </span>
                      )}
                      {r.action === 'ADMIN_CHANGE' && (
                        <span className="block">
                          {L(AREA_LABEL, meta.area, en)} {L(METHOD_LABEL, meta.method, en)}
                          <span className="block font-mono text-[10px] text-warmgray-400 break-all">{String(meta.method)} {String(meta.path)}</span>
                        </span>
                      )}
                      {r.action === 'USER_DELETE' && (
                        <span className="block">{meta.hard ? (en ? 'Deleted' : '完全削除') : (en ? 'Disabled' : '無効化')}</span>
                      )}
                      {r.ip_address && (r.entity_type === 'user' || r.action === 'ADMIN_CHANGE') && (
                        <span className="block text-[10px] text-warmgray-400 font-mono">IP {r.ip_address}</span>
                      )}
                      {meta.label && <span className="block">{String(meta.label)}</span>}
                      {meta.step != null && (
                        <span className="block text-warmgray-400">
                          {lang === 'en' ? 'Step ' : 'ステップ '}{String(meta.step)}
                        </span>
                      )}
                      {meta.comment ? (
                        <span className="block mt-0.5 italic text-warmgray-500 break-words max-w-[280px]">「{String(meta.comment)}」</span>
                      ) : null}
                      {meta.reason && r.action !== 'LOGIN_FAILED' ? (
                        <span className="block mt-0.5 italic text-warmgray-500 break-words max-w-[280px]">「{String(meta.reason)}」</span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {q.hasNextPage && (
          <div className="flex justify-center">
            <button
              onClick={() => void q.fetchNextPage()}
              disabled={q.isFetchingNextPage}
              className="btn btn-ghost text-sm"
            >
              {q.isFetchingNextPage
                ? '…'
                : (lang === 'en' ? 'Load more' : 'さらに読み込む')}
            </button>
          </div>
        )}
      </QueryState>
    </div>
  );
}
