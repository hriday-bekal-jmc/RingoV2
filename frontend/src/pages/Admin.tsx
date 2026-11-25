import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Layout from '../components/common/Layout';
import Toast, { useToast } from '../components/common/Toast';
import { useLang } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import FormsTab                    from '../components/admin/FormsTab';
import CommuteTab from '../components/admin/CommuteTab';
import NotificationTemplatesTab   from '../components/admin/NotificationTemplatesTab';
import PatternsTab                from '../components/admin/PatternsTab';
import UsersTab                   from '../components/admin/UsersTab';
import ApplicationsTab            from '../components/admin/ApplicationsTab';
import AuditLogsTab               from '../components/admin/AuditLogsTab';

// ─── Main ─────────────────────────────────────────────────────────────────────

/* 'allowance' removed: 日当 is set per user in ユーザー設定 (ロールの廃止), so a tab for
   editing rates per ROLE would edit a value nothing reads any more. */
/* 権限 tab removed with ロールの廃止: it edited role_permissions, which no longer
   grants anything. Permissions and page access are per user, in ユーザー設定. */
type Tab = 'users' | 'patterns' | 'applications' | 'forms' | 'commute' | 'notifications' | 'audit';

const VALID_TABS: Tab[] = ['users', 'patterns', 'applications', 'forms', 'commute', 'notifications', 'audit'];

export default function Admin() {
  const [searchParams] = useSearchParams();
  const initialTab = (searchParams.get('tab') ?? 'users') as Tab;
  const [tab, setTab] = useState<Tab>(VALID_TABS.includes(initialTab) ? initialTab : 'users');

  // Follow ?tab= on every change, not only at mount: links BETWEEN admin tabs (申請 detail
  // → 監査ログ) never remount this page, so a mount-only read would leave the tab put and
  // the link would look broken. Clicking a tab header does not touch the URL, so this
  // cannot fight a manual selection.
  useEffect(() => {
    const next = searchParams.get('tab') as Tab | null;
    if (next && VALID_TABS.includes(next)) setTab(next);
  }, [searchParams]);
  const { t, lang } = useLang();
  const { toast, show: showToast, dismiss } = useToast();
  const { isAdmin } = useAuth();

  const TAB_CONFIG: { key: Tab; label: string; icon: string }[] = [
    { key: 'users',        label: t('admin_users_tab'),   icon: '👥' },
    { key: 'patterns',     label: 'パターン設定',             icon: '🔀' },
    { key: 'applications', label: t('admin_apps_tab'),    icon: '📋' },
    { key: 'forms',        label: t('admin_forms_tab'),   icon: '📝' },
    { key: 'commute',      label: lang === 'ja' ? '通勤・勤務地' : 'Commute', icon: '🚃' },
    { key: 'notifications', label: lang === 'ja' ? '通知テンプレート' : 'Notifications', icon: '🔔' },
    { key: 'audit',        label: lang === 'ja' ? '監査ログ' : 'Audit Log', icon: '🧾' },
  ];

  return (
    <Layout title={t('title_admin')}>
      {toast && <Toast {...toast} onDismiss={dismiss} />}

      <div className="max-w-[1800px] mx-auto space-y-6">
        {/* Pill tab bar — scrolls horizontally on narrow viewports if too wide to fit */}
        <div className="animate-fade-up overflow-x-auto -mx-4 md:mx-0 px-4 md:px-0">
          <div className="inline-flex items-center gap-1 bg-white/50 backdrop-blur-sm border border-white/70 rounded-2xl p-1.5 shadow-sm whitespace-nowrap">
            {TAB_CONFIG.map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`flex items-center gap-1.5 px-3 md:px-4 py-2 rounded-xl text-xs md:text-sm font-semibold transition-all duration-150 ${
                  tab === t.key
                    ? 'bg-warmgray-800 text-white shadow-sm'
                    : 'text-warmgray-500 hover:text-warmgray-800 hover:bg-white/60'
                }`}
              >
                <span className="text-base leading-none">{t.icon}</span>
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* 管理者パネルアクセス (not a full admin): server refuses deletes and permission
            changes; say so once instead of letting buttons fail. */}
        {!isAdmin && (
          <p className="text-xs text-warmgray-500 bg-white/60 border border-white/70 rounded-xl px-3 py-2">
            {lang === 'ja'
              ? '閲覧・編集のみ — 削除、権限・管理者の付与、有効/無効の切り替え、管理者アカウントの変更は管理者のみ実行できます。'
              : 'View & edit only — deleting, granting permissions or admin, enabling/disabling users and changing admin accounts are admin-only.'}
          </p>
        )}

        <div key={tab} className="animate-fade-up min-h-[60vh]">
          {tab === 'patterns'     && <PatternsTab showToast={showToast} />}
          {tab === 'users'        && <UsersTab showToast={showToast} />}
          {tab === 'applications' && <ApplicationsTab showToast={showToast} />}
          {tab === 'forms'        && <FormsTab showToast={showToast} />}
          {tab === 'commute'      && <CommuteTab showToast={showToast} />}
          {tab === 'notifications' && <NotificationTemplatesTab showToast={showToast} />}
          {tab === 'audit'         && <AuditLogsTab showToast={showToast} />}
        </div>
      </div>
    </Layout>
  );
}
