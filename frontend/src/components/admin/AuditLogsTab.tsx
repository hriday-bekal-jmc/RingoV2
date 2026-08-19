/**
 * 監査ログ — company-wide audit trail.
 *
 * Answers "who did what, to which application, when, and under whose authority". Override
 * rows (代理承認 / 管理者代行 / 全社承認) are tinted so a scan finds them without filtering.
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
}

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
};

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
};

export default function AuditLogsTab({ showToast }: { showToast: (m: string, t?: 'success' | 'error') => void }) {
  const { lang } = useLang();
  const dateLocale = lang === 'en' ? 'en-US' : 'ja-JP';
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
    queryKey: ['auditLogs', action, actor, entity, from, to],
    queryFn: async ({ pageParam }) => {
      const p = new URLSearchParams({ limit: String(PAGE) });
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
  });

  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];

  const actionOptions = [
    { value: '', label: lang === 'en' ? 'All actions' : 'すべての操作' },
    ...(actionData?.items ?? []).map((a) => ({
      value: a.action,
      label: `${(ACTION_LABEL[a.action]?.[lang === 'en' ? 'en' : 'ja']) ?? a.action} (${a.n})`,
    })),
  ];

  const clearFilters = () => { setAction(''); setActor(''); setEntity(''); setFrom(''); setTo(''); };
  const hasFilters = Boolean(action || actor || entity || from || to);

  const copyId = (id: string | null) => {
    if (!id) return;
    void navigator.clipboard?.writeText(id);
    showToast(lang === 'en' ? 'ID copied' : 'IDをコピーしました');
  };

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="card flex flex-wrap items-end gap-3">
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
                <th>{lang === 'en' ? 'Application' : '申請'}</th>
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
                      {meta.label && <span className="block">{String(meta.label)}</span>}
                      {meta.step != null && (
                        <span className="block text-warmgray-400">
                          {lang === 'en' ? 'Step ' : 'ステップ '}{String(meta.step)}
                        </span>
                      )}
                      {meta.comment ? (
                        <span className="block mt-0.5 italic text-warmgray-500 break-words max-w-[280px]">「{String(meta.comment)}」</span>
                      ) : null}
                      {meta.reason ? (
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
