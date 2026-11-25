import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useDelayedLoading } from '../../hooks/useDelayedLoading';
import { useScrollLock } from '../../hooks/useScrollLock';
import apiClient from '../../services/apiClient';
import { ROLE_MAP, BUSINESS_ROLES as ROLES, type Role } from '../../config/permissions';

/* 日当 choices — 2,000 / 2,200 / 2,400 / 2,600 yen, the four rates the company
   actually uses. A fixed list rather than a number input: this feeds settlement
   money, and a free field invites 20000 for 2000. Add a value here if a new rate
   is introduced; the server accepts any integer up to 100,000 so nothing else
   needs changing. */
const DAILY_ALLOWANCE_OPTIONS = [2000, 2200, 2400, 2600] as const;
import { useRoles, useAssignableRoles, type RoleEntry } from '../../hooks/useRoles';
import { ALL_NAV_ROUTES, navRouteLabel, orderNavPages } from '../../config/navPages';
import InlineConfirm from '../common/InlineConfirm';
import RingoLoader from '../common/RingoLoader';
import CustomSelect from '../forms/CustomSelect';
import WorkLocationsPanel from './WorkLocationsPanel';
import { useWorkLocations } from '../../hooks/useWorkLocations';
import { useAuth } from '../../context/AuthContext';
import { useLang } from '../../context/LanguageContext';
import UserAvatar from '../common/UserAvatar';
import ApproverPicker from './ApproverPicker';
import DailyRateSchedule from './DailyRateSchedule';
import type { User, Department } from './adminTypes';

// ─── Departments panel — rename existing, add new. No delete (FK-referenced
//     everywhere; not requested). No code field: it's a DB-only unique
//     identifier the app never reads — server generates it, nobody types it.
//
//     Tile grid, not a list — the "add new" tile is always the first tile, so
//     it never scrolls out of reach no matter how many departments exist.

// Position → hue: terracotta (ringo) at the top transitioning to teal at the
// bottom, so a list reads as one gradient — same colour language as the route.
const posColor = (i: number, n: number): string =>
  `hsl(${Math.round(14 + (n <= 1 ? 0 : i / (n - 1)) * (172 - 14))}, 62%, 52%)`;

// ↑/↓ reorder buttons shared by both panels. Disabled at the ends.
function ReorderArrows({ i, n, disabled, onMove }: {
  i: number; n: number; disabled: boolean; onMove: (dir: -1 | 1) => void;
}) {
  const btn = 'w-6 h-6 flex items-center justify-center rounded-md text-warmgray-400 hover:text-ringo-500 hover:bg-white/70 disabled:opacity-25 disabled:hover:bg-transparent transition-colors text-xs';
  return (
    <div className="flex items-center">
      <button type="button" title="上へ" disabled={disabled || i === 0}     onClick={() => onMove(-1)} className={btn}>▲</button>
      <button type="button" title="下へ" disabled={disabled || i === n - 1} onClick={() => onMove(1)}  className={btn}>▼</button>
    </div>
  );
}

function DepartmentsPanel({ departments, onClose, showToast }: {
  departments: Department[];
  onClose: () => void;
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const queryClient = useQueryClient();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [newName, setNewName] = useState('');

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['admin', 'departments'] });

  const renameMutation = useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) =>
      (await apiClient.patch(`/admin/departments/${id}`, { name })).data,
    onSuccess: () => { invalidate(); setEditingId(null); showToast('部署名を変更しました'); },
    onError: (err: any) => showToast(`変更失敗: ${err.message}`, 'error'),
  });

  const createMutation = useMutation({
    mutationFn: async () => (await apiClient.post('/admin/departments', { name: newName.trim() })).data,
    onSuccess: () => { invalidate(); setNewName(''); showToast('部署を作成しました'); },
    onError: (err: any) => showToast(`作成失敗: ${err.response?.data?.error ?? err.message}`, 'error'),
  });

  const reorderMutation = useMutation({
    mutationFn: async (ids: string[]) => (await apiClient.put('/admin/departments/reorder', { ids })).data,
    onSuccess: () => invalidate(),
    onError: (err: any) => showToast(`並び替え失敗: ${err.message}`, 'error'),
  });
  const move = (i: number, dir: -1 | 1) => {
    const next = [...departments];
    [next[i], next[i + dir]] = [next[i + dir], next[i]];
    reorderMutation.mutate(next.map((d) => d.id));
  };

  const startEdit = (d: Department) => { setEditingId(d.id); setEditName(d.name); };
  const saveEdit = (id: string) => {
    if (!editName.trim()) return;
    renameMutation.mutate({ id, name: editName.trim() });
  };
  const submitNew = () => { if (newName.trim()) createMutation.mutate(); };

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-warmgray-900/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative glass rounded-3xl w-full max-w-2xl max-h-[85vh] flex flex-col shadow-2xl animate-scale-in">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/40 shrink-0">
          <div>
            <p className="text-base font-bold text-warmgray-800">部署管理</p>
            <p className="text-xs text-warmgray-400 mt-0.5">名称変更・新規追加ができます</p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center text-warmgray-400 hover:text-warmgray-700 hover:bg-white/60 transition-colors text-lg leading-none">×</button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          <table className="w-full">
            <tbody className="divide-y divide-warmgray-100">
              {/* Add-new row — always first, never requires scrolling to find */}
              <tr className="bg-ringo-50/30">
                <td className="py-3 pr-3">
                  <input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') submitNew(); }}
                    placeholder="新しい部署名"
                    className="input text-sm py-1.5 bg-white/80 w-full"
                  />
                </td>
                <td className="py-3 w-28">
                  <button
                    disabled={!newName.trim() || createMutation.isPending}
                    onClick={submitNew}
                    className="btn-primary text-xs py-1.5 w-full disabled:opacity-40"
                  >
                    {createMutation.isPending ? '作成中...' : '＋ 追加'}
                  </button>
                </td>
              </tr>

              {departments.map((d, i) => (
                <tr key={d.id}>
                  <td className="py-3 pr-3">
                    {editingId === d.id ? (
                      <input
                        autoFocus
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(d.id); if (e.key === 'Escape') setEditingId(null); }}
                        className="input text-sm py-1.5 w-full"
                      />
                    ) : (
                      <div className="flex items-center gap-2.5">
                        <span className="w-1 h-5 rounded-full shrink-0" style={{ background: posColor(i, departments.length) }} />
                        <span className="text-sm font-semibold text-warmgray-800">{d.name}</span>
                      </div>
                    )}
                  </td>
                  <td className="py-3 w-40">
                    {editingId === d.id ? (
                      <div className="flex gap-2">
                        <button disabled={renameMutation.isPending} onClick={() => saveEdit(d.id)} className="flex-1 text-xs font-bold text-white bg-ringo-500 hover:bg-ringo-600 rounded-lg py-1.5 disabled:opacity-40">保存</button>
                        <button onClick={() => setEditingId(null)} className="text-xs text-warmgray-400 hover:text-warmgray-600 px-1">✕</button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-end gap-2">
                        <ReorderArrows i={i} n={departments.length} disabled={reorderMutation.isPending} onMove={(dir) => move(i, dir)} />
                        <button onClick={() => startEdit(d)} className="text-xs text-warmgray-400 hover:text-ringo-500 transition-colors">編集</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ─── Roles panel — rename existing, add new, delete unused custom roles.
//     Mirrors DepartmentsPanel exactly. A new role gets submit-only default
//     capabilities (role_permissions row); fine-tune can_approve/settle/admin
//     + nav pages in the Permissions tab, same as every other role.
//     No code field — same reasoning as departments: server-generated,
//     nothing in the app ever displays it, so nobody has to invent one.

function RolesPanel({ roles, onClose, showToast }: {
  roles: RoleEntry[];
  onClose: () => void;
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const queryClient = useQueryClient();
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [editJa, setEditJa] = useState('');
  const [newJa, setNewJa] = useState('');
  const [confirmDeleteCode, setConfirmDeleteCode] = useState<string | null>(null);
  const canDelete = useAuth().isAdmin;   // deletes are full-admin only (server: blockDelegatedDeletes)

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['admin', 'roles'] });
  };

  const renameMutation = useMutation({
    mutationFn: async ({ code, label_ja }: { code: string; label_ja: string }) =>
      (await apiClient.patch(`/admin/roles/${code}`, { label_ja })).data,
    onSuccess: () => { invalidate(); setEditingCode(null); showToast('ロール名を変更しました'); },
    onError: (err: any) => showToast(`変更失敗: ${err.response?.data?.error ?? err.message}`, 'error'),
  });

  const createMutation = useMutation({
    mutationFn: async () => (await apiClient.post('/admin/roles', { label_ja: newJa.trim() })).data,
    onSuccess: () => { invalidate(); setNewJa(''); showToast('ロールを作成しました'); },
    onError: (err: any) => showToast(`作成失敗: ${err.response?.data?.error ?? err.message}`, 'error'),
  });

  const deleteMutation = useMutation({
    mutationFn: async (code: string) => (await apiClient.delete(`/admin/roles/${code}`)).data,
    onSuccess: () => { invalidate(); setConfirmDeleteCode(null); showToast('ロールを削除しました'); },
    onError: (err: any) => { showToast(`削除失敗: ${err.response?.data?.error ?? err.message}`, 'error'); setConfirmDeleteCode(null); },
  });

  const reorderMutation = useMutation({
    mutationFn: async (codes: string[]) => (await apiClient.put('/admin/roles/reorder', { codes })).data,
    onSuccess: () => invalidate(),
    onError: (err: any) => showToast(`並び替え失敗: ${err.response?.data?.error ?? err.message}`, 'error'),
  });
  const move = (i: number, dir: -1 | 1) => {
    const next = [...roles];
    [next[i], next[i + dir]] = [next[i + dir], next[i]];
    reorderMutation.mutate(next.map((r) => r.code));
  };

  const startEdit = (r: RoleEntry) => { setEditingCode(r.code); setEditJa(r.label_ja); };
  const saveEdit = (code: string) => {
    if (!editJa.trim()) return;
    renameMutation.mutate({ code, label_ja: editJa.trim() });
  };
  const submitNew = () => { if (newJa.trim()) createMutation.mutate(); };

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-warmgray-900/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative glass rounded-3xl w-full max-w-2xl max-h-[85vh] flex flex-col shadow-2xl animate-scale-in">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/40 shrink-0">
          <div>
            <p className="text-base font-bold text-warmgray-800">ロール管理</p>
            <p className="text-xs text-warmgray-400 mt-0.5">名称変更・新規追加ができます。権限（承認・精算・管理・表示ページ）は権限タブで設定してください。</p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center text-warmgray-400 hover:text-warmgray-700 hover:bg-white/60 transition-colors text-lg leading-none">×</button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          <table className="w-full">
            <tbody className="divide-y divide-warmgray-100">
              {/* Add-new row — always first, never requires scrolling to find */}
              <tr className="bg-ringo-50/30">
                <td className="py-3 pr-2">
                  <input
                    value={newJa}
                    onChange={(e) => setNewJa(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') submitNew(); }}
                    placeholder="ロール名"
                    className="input text-sm py-1.5 bg-white/80 w-full"
                  />
                </td>
                <td className="py-3 w-28">
                  <button
                    disabled={!newJa.trim() || createMutation.isPending}
                    onClick={submitNew}
                    className="btn-primary text-xs py-1.5 w-full disabled:opacity-40"
                  >
                    {createMutation.isPending ? '作成中...' : '＋ 追加'}
                  </button>
                </td>
              </tr>

              {roles.map((r, i) => (
                <tr key={r.code}>
                  <td className="py-3 pr-2">
                    {editingCode === r.code ? (
                      <input
                        autoFocus
                        value={editJa}
                        onChange={(e) => setEditJa(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(r.code); if (e.key === 'Escape') setEditingCode(null); }}
                        className="input text-sm py-1.5 w-full"
                      />
                    ) : (
                      <div className="flex items-center gap-2.5">
                        <span className="w-1 h-5 rounded-full shrink-0" style={{ background: posColor(i, roles.length) }} />
                        <span className="text-sm font-semibold text-warmgray-800">{r.label_ja}</span>
                      </div>
                    )}
                  </td>
                  <td className="py-3 w-44">
                    {editingCode === r.code ? (
                      <div className="flex gap-2">
                        <button disabled={renameMutation.isPending} onClick={() => saveEdit(r.code)} className="flex-1 text-xs font-bold text-white bg-ringo-500 hover:bg-ringo-600 rounded-lg py-1.5 disabled:opacity-40">保存</button>
                        <button onClick={() => setEditingCode(null)} className="text-xs text-warmgray-400 hover:text-warmgray-600 px-1">✕</button>
                      </div>
                    ) : confirmDeleteCode === r.code ? (
                      <div className="flex gap-1.5">
                        <button disabled={deleteMutation.isPending} onClick={() => deleteMutation.mutate(r.code)} className="flex-1 text-xs font-bold text-white bg-red-500 hover:bg-red-600 rounded-lg py-1.5 disabled:opacity-40">削除</button>
                        <button onClick={() => setConfirmDeleteCode(null)} className="text-xs text-warmgray-400 hover:text-warmgray-600 px-1">✕</button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 justify-end">
                        <ReorderArrows i={i} n={roles.length} disabled={reorderMutation.isPending} onMove={(dir) => move(i, dir)} />
                        <button onClick={() => startEdit(r)} className="text-xs text-warmgray-400 hover:text-ringo-500 transition-colors">編集</button>
                        {!r.is_system && canDelete && (
                          <button onClick={() => setConfirmDeleteCode(r.code)} className="text-xs text-warmgray-300 hover:text-red-500 transition-colors">削除</button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ─── User Edit Modal ──────────────────────────────────────────────────────────

interface UserModalProps {
  user?: User;
  departments: Department[];
  allUsers: User[];
  onClose: () => void;
  onSave: (data: Record<string, any>) => void;
  isSaving: boolean;
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}

// ── Approval-route (slot) editor — embedded in the user edit modal ────────────
interface ApprovalSlot { id: string; slot_code: string; label_ja: string; slot_type: string; sort_order: number }
interface SlotAssignment { slot_id: string; approver_id: string | null }

export interface SlotPayloadItem { slot_id: string; approver_id: string | null }

// Route editor. Owns its own data + dirty state and emits the full save payload
// up to the parent (null when clean) — the parent's single "保存" performs the PUT.
// No imperative refs: the emitted payload is always the latest committed render.
/* userId is null while creating: the account does not exist yet, so there are no
   assignments to fetch and every slot starts blank. The payload still flows up, and
   the parent PUTs it right after the POST that mints the id. */
function UserSlotsEditor({ userId, allUsers, departments, onPayloadChange }: {
  userId: string | null;
  allUsers: User[];
  departments: Department[];
  onPayloadChange: (payload: SlotPayloadItem[] | null) => void;
}) {
  const [dirty, setDirty] = useState<Record<string, string | null>>({});

  const { data: slots = [] } = useQuery<ApprovalSlot[]>({
    queryKey: ['admin', 'approval-slots'],
    queryFn: async () => (await apiClient.get('/admin/approval-slots')).data,
    // 60s, not 30min: this list changes when an admin adds/deletes a slot or a
    // migration re-phases one, and a 30-minute window (persisted to localStorage)
    // meant the UI kept showing the OLD phase layout long after the data changed.
    // 5 min: this endpoint is ETag-backed, so a revalidation costs a ~100-byte
    // 304, and SSE (ROUTE_CHANGED / PERMISSIONS_UPDATED) refreshes it instantly on
    // real changes. The window only exists for what SSE cannot see (migrations).
    staleTime: 5 * 60_000,
  });

  const { data: assignments = [], isLoading } = useQuery<SlotAssignment[]>({
    queryKey: ['admin', 'user-slots', userId],
    queryFn: async () => (await apiClient.get(`/admin/users/${userId}/approval-slots`)).data,
    enabled: !!userId,
    staleTime: 60_000,
  });

  const assignmentMap = Object.fromEntries(assignments.map(a => [a.slot_id, a.approver_id]));
  const effectiveMap: Record<string, string | null> = { ...assignmentMap, ...dirty };
  const isDirty = Object.keys(dirty).length > 0;

  // Emit the full payload upward whenever the selection changes (null = no edits).
  useEffect(() => {
    if (!isDirty || slots.length === 0) { onPayloadChange(null); return; }
    onPayloadChange(slots.map(s => ({ slot_id: s.id, approver_id: effectiveMap[s.id] ?? null })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, slots, assignments]);

  const groups: { title: string; type: string }[] = [
    { title: '稟議フェーズ', type: 'RINGI' },
    { title: '精算フェーズ', type: 'SETTLEMENT' },
    // Acknowledge-only phases — these approvers press 確認, never 承認, and never
    // block 精算承認済.
    { title: '精算管理フェーズ（確認のみ）', type: 'SETTLE_MGR' },
    { title: '確認フェーズ（確認のみ）',     type: 'CONFIRM' },
  ];

  /* A disabled query stays `isLoading` forever in TanStack v5 (pending + not
     fetching), so the create modal would show 読み込み中 and never render the slots. */
  if (userId && isLoading) return <div className="text-center text-warmgray-400 text-sm py-8">読み込み中...</div>;

  return (
    <div className="space-y-5">
      {isDirty && (
        <p className="text-xs text-amber-600">未保存の変更があります。「保存」で確定します。</p>
      )}
      {groups.map(({ title, type }) => {
        const groupSlots = slots.filter(s => s.slot_type === type);
        if (groupSlots.length === 0) return null;
        return (
          <div key={type} className="space-y-2">
            <p className="text-xs font-bold uppercase tracking-widest text-warmgray-400">{title}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {groupSlots.map(slot => {
                const current = effectiveMap[slot.id] ?? null;
                const isChanged = dirty[slot.id] !== undefined;
                return (
                  <div
                    key={slot.id}
                    className={`flex items-center gap-3 px-3 py-2.5 rounded-xl border transition-colors ${
                      isChanged ? 'border-amber-300 bg-amber-50/40' : 'border-warmgray-100 bg-white/40'
                    }`}
                  >
                    <div className="w-28 shrink-0">
                      <p className="text-xs font-semibold text-warmgray-700">{slot.label_ja}</p>
                      <p className="text-[10px] text-warmgray-400">{slot.slot_code}</p>
                    </div>
                    <div className="flex-1 min-w-0">
                      <ApproverPicker
                        users={allUsers}
                        departments={departments}
                        value={current ?? ''}
                        onChange={(v) => setDirty(prev => ({ ...prev, [slot.id]: v || null }))}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* What a NEW account starts with. The role grants nothing (ロールの廃止), so these
   are plain defaults rather than an inherited set — and there is no "ロールに含む"
   state left to show on a toggle, nor a /permissions fetch to make. */
const NEW_USER_CAPS = ['can_submit'];
const NEW_USER_PAGES = ['/dashboard', '/history'];

function UserModal({ user, departments, allUsers, onClose, onSave, isSaving, showToast }: UserModalProps) {
  const isNew = !user;
  const { user: authUser } = useAuth();
  const isSuperAdmin = Boolean(authUser?.is_admin);
  /* 管理者パネルアクセス only: the server refuses permission / admin / 有効 changes, and any
     change to a full admin's account. Lock those controls instead of failing on save. */
  const locked = !isSuperAdmin;
  const targetLocked = locked && Boolean(user?.is_admin);
  const queryClient = useQueryClient();
  const [showSlots, setShowSlots] = useState(false);
  const [slotsOpened, setSlotsOpened] = useState(false);   // mount editor once, keep mounted so edits survive collapse
  const [slotPayload, setSlotPayload] = useState<SlotPayloadItem[] | null>(null);
  const [flushing, setFlushing] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const slotsDirty = slotPayload !== null;
  const { t, lang } = useLang();
  const { data: modalLocations = [] } = useWorkLocations();
  /* Role is still selectable, but it is now only a LABEL: it no longer decides pay
     (日当 is per user) and, once migration 104 lands, no longer decides permissions
     either. It is kept because approval conditions match on it — migration 101's
     「保健のSM未満」 is a ROLE_IN rule — and because an org chart is worth recording.
     Sorted by rank, so the lowest (一般 / MEMBER) is the natural default. */
  const { data: assignableRoles = [] } = useAssignableRoles();
  const roleOptions = (assignableRoles.length > 0
    ? [...assignableRoles].sort((a, b) => a.sort_order - b.sort_order)
    : ROLES.map((r) => ({ code: r, sort_order: 0,
        label_ja: (ROLE_MAP as any)[r]?.label ?? r,
        label_en: (ROLE_MAP as any)[r]?.label_en ?? r }))
  ).map((r: any) => ({
    value: r.code ?? r,
    label: lang === 'en' ? (r.label_en ?? r.label_ja ?? r) : (r.label_ja ?? r),
  }));

  /* Lowest-ranked role = the default for a new account. Read from the live list
     rather than hardcoding 'MEMBER', so a company that renames or reorders its
     roles still gets its own bottom rung instead of a code constant. */
  /* Page access. Seeded from the user's own list; a user created before migration 104
     has none, so fall back to the dashboard rather than an empty sidebar. */
  const [navPages, setNavPages] = useState<string[]>(
    orderNavPages(user?.nav_pages ?? NEW_USER_PAGES));

  const byRank = [...assignableRoles].sort((a, b) => a.sort_order - b.sort_order);
  const defaultRole = byRank.length > 0 ? byRank[byRank.length - 1].code : 'MEMBER';

  // Per-user capability overrides
  // Local state = the EFFECTIVE on/off the admin sees. What gets stored (grant vs
  // deny vs nothing) is derived on save by comparing against what the role gives.
  const [capOverrides, setCapOverrides] = useState<string[]>([]);
  const { data: existingOverrides } = useQuery<{ capability: string; effect?: string }[]>({
    queryKey: ['admin', 'user-overrides', user?.id],
    queryFn: async () => (await apiClient.get(`/admin/users/${user!.id}/capability-overrides`)).data,
    enabled: !isNew && !!user?.id,
    staleTime: 60_000,
  });
  // Seed the local edit state ONCE per user, not on every query result.
  //
  // This effect used to run on every `existingOverrides` change, so any refetch
  // (mount, window focus, or our own post-save invalidation) overwrote the toggles
  // the admin had just flipped — the switch visibly snapped back and the save sent
  // the server's old set. Local edit state must not be clobbered by background
  // revalidation while a form is open.
  /* A capability whose only entry point is one page. Granting 精算管理アクセス while
     精算管理 stays unticked used to "work" because the sidebar quietly added the page
     back; nav is now exactly 表示ページ, so the grant ticks it here instead. Removing
     the capability does NOT untick the page — an admin may want the page visible for
     other reasons, and silently taking things away on an unrelated toggle is worse. */
  const CAP_PAGES: Record<string, string[]> = {
    can_settle:      ['/accounting'],
    can_admin:       ['/admin'],
    can_approve:     ['/approvals', '/approval-history'],
  };
  const toggleCap = (cap: string) => {
    const turningOn = !capOverrides.includes(cap);
    setCapOverrides((prev) => turningOn ? [...prev, cap] : prev.filter((c) => c !== cap));
    if (turningOn && CAP_PAGES[cap]) {
      setNavPages((pages) => orderNavPages([...new Set([...pages, ...CAP_PAGES[cap]])]));
    }
  };

  // Lock page scroll while this modal is open — same reason as ConfirmDialog
  useScrollLock(true);
  const [form, setForm] = useState({
    full_name:         user?.full_name ?? '',
    email:             user?.email ?? '',
    password:          '',
    /* ROLE IS NO LONGER EDITED HERE (ロールの廃止). It stays in the form so the
       PATCH keeps sending the value the account already has — dropping it would
       make the server fall back to `before.role`, which is the same thing, but
       keeping it explicit means the capability preview below still has a role to
       read. The picker was replaced by 日当. */
    role:              user?.role ?? '',   /* '' -> defaultRole once the role list loads */
    daily_allowance_rate: user?.daily_allowance_rate ?? 2000,
    kot_employee_code: user?.kot_employee_code ?? '',
    pass_from:         user?.commuter_pass?.from ?? '',
    pass_to:           user?.commuter_pass?.to ?? '',
    is_admin:          user?.is_admin ?? false,
    department_id:     user?.department_id ?? '',
    work_location_id:  user?.work_location_id ?? '',
    is_active:         user?.is_active ?? true,
    gchat_webhook_url: user?.gchat_webhook_url ?? '',
    notify_email:      user?.notify_email      ?? true,
    notify_gchat:      user?.notify_gchat      ?? false,
  });

  const set = (k: string, v: any) => setForm((p) => ({ ...p, [k]: v }));


  /* All six. can_submit used to live only on the role: it was absent from this list,
     from the API whitelist, and from the DB CHECK, so it could not be expressed per
     user at all. Migration 104 + the whitelist fix closed the other two. */
  const ALL_CAPS = ['can_approve_all', 'can_view_all', 'can_settle', 'can_admin',
                    'can_approve', 'can_submit'] as const;

  // Seed once per user from that user's own rows: explicit ALLOWs, minus explicit
  // DENYs. Never re-seeds while the modal is open — background revalidation must not
  // clobber in-progress edits.
  const seededForUserRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isNew && !existingOverrides) return;
    if (seededForUserRef.current === (user?.id ?? null)) return;
    seededForUserRef.current = user?.id ?? null;
    /* Creating: a fixed default, not an inherited one — the role has no say. */
    if (isNew) { setCapOverrides([...NEW_USER_CAPS]); return; }
    const rows = existingOverrides ?? [];
    const deny = new Set(rows.filter((o) => o.effect === 'DENY').map((o) => o.capability));
    const allow = new Set(rows.filter((o) => o.effect !== 'DENY').map((o) => o.capability));
    setCapOverrides(ALL_CAPS.filter((c) => !deny.has(c) && allow.has(c)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingOverrides, user?.id]);


  // Single save: commit the route edits first (if any), then user fields.
  // If the route save fails, keep the modal open so nothing is silently lost.
  const handleSave = async () => {
    if (slotPayload && user) {
      setFlushing(true);
      try {
        await apiClient.put(`/admin/users/${user.id}/approval-slots`, { slots: slotPayload });
        queryClient.invalidateQueries({ queryKey: ['admin', 'user-slots', user.id] });
        setSlotPayload(null);
      } catch (e: any) {
        showToast(`承認ルートの保存に失敗しました: ${e.message}`, 'error');
        setFlushing(false);
        return;
      }
      setFlushing(false);
    }
    // Only send cap_overrides when they actually changed. Sending them on every
    // save would (a) make a delegated admin's ordinary user edit fail, because
    // granting capabilities is restricted to true admins, and (b) rewrite the rows
    // for no reason.
    // Store only DIFFERENCES from the role: ALLOW where the user has it and the role
    // doesn't, DENY where the role has it and the user shouldn't. Matching the role
    // stores nothing, so later role changes keep flowing through (inherit).
    /* One row per ON toggle. There is no role to differ from any more, so OFF simply
       means "no row" — a DENY row would be indistinguishable in effect and would only
       matter if some lower tier granted, which is exactly what was removed.
       (Existing DENY rows keep working; the resolver still checks them first.) */
    const rows = ALL_CAPS
      .filter((cap) => capOverrides.includes(cap))
      .map((cap) => ({ capability: cap, effect: 'ALLOW' }));
    const key = (r: { capability: string; effect: string }[]) =>
      r.map((x) => `${x.capability}:${x.effect}`).sort().join(',');
    const existingRows = (existingOverrides ?? []).map((o) => ({
      capability: o.capability, effect: o.effect === 'DENY' ? 'DENY' : 'ALLOW',
    }));
    const { pass_from, pass_to, ...formFields } = form;
    const payload: Record<string, any> = {
      ...formFields,
      /* 定期区間: both stations or nothing (the server enforces the same). */
      commuter_pass: pass_from.trim() && pass_to.trim() ? { from: pass_from.trim(), to: pass_to.trim() } : null,
      department_id: form.department_id || null,
      work_location_id: form.work_location_id || null,
      /* '' would fail users_role_fkey. An untouched picker means "the default", which
         is the lowest-ranked role, not an empty string. */
      role: form.role || defaultRole,
      nav_pages: navPages,
    };
    if (key(rows) !== key(existingRows)) payload.cap_overrides = rows;
    /* A NEW account stores every ON toggle as an explicit ALLOW, not just the
       differences from its role. Migration 104 materialised the existing users the
       same way; storing only differences here would leave accounts created after it
       with no rows at all, and they would lose everything the moment the resolver
       stops consulting the role. */
    /* Only a true admin may write capability rows (requireSuperAdmin on the PUT). A
       delegated admin creating a user would otherwise fail every time on a payload
       they never asked for; the new account simply inherits its role until a real
       admin adjusts it. */
    if (isNew && isSuperAdmin) {
      payload.cap_overrides = capOverrides.map((capability) => ({ capability, effect: 'ALLOW' }));
    }
    /* Creating: there is no id to PUT against yet, so the route edits ride along in
       the payload and the parent applies them once the POST returns the id. An
       existing user's slots were already PUT above. */
    if (isNew && slotPayload) payload.slots = slotPayload;
    if (!payload.password) delete payload.password;
    onSave(payload);
  };

  // Guard against discarding unsaved route edits — app-styled confirm, not window.confirm.
  const requestClose = () => {
    if (slotsDirty) { setConfirmDiscard(true); return; }
    onClose();
  };

  // Portal to document.body so the modal escapes any parent's stacking/
  // containing-block context (.glass uses backdrop-filter which would
  // otherwise make `fixed inset-0` resolve against the nearest glass parent
  // instead of the viewport — causing offset placement + no proper scroll).
  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center bg-warmgray-900/50 backdrop-blur-sm px-3 md:px-4 overflow-y-auto [scrollbar-gutter:stable] py-6">
      <div className={`glass rounded-3xl w-full p-5 md:p-8 space-y-5 shadow-2xl animate-scale-in my-auto ${showSlots ? 'max-w-4xl' : 'max-w-lg'}`}>
        <div className="flex items-center gap-3">
          {!isNew && <UserAvatar name={form.full_name || '?'} avatarUrl={user?.avatar_url} size={10} />}
          <div>
            <h3 className="text-lg font-bold text-warmgray-800">
              {isNew ? t('admin_create_user') : t('admin_edit_user')}
            </h3>
            {!isNew && <p className="text-xs text-warmgray-400">{user?.email}</p>}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label className="label">{t('admin_field_name')} *</label>
            <input className="input" value={form.full_name} onChange={(e) => set('full_name', e.target.value)} />
          </div>
          <div className="sm:col-span-2">
            <label className="label">{t('admin_field_email')} *</label>
            <input className="input" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} />
          </div>
          <div className="sm:col-span-2">
            <label className="label">{isNew ? t('admin_field_password') : t('admin_field_password_chg')}</label>
            <input className="input" type="password" value={form.password} onChange={(e) => set('password', e.target.value)} placeholder="••••••••" />
          </div>
          <div>
            {/* 日当 replaces the ROLE picker. A rate is now per person rather than a
                property of their rank, so two 一般 can be paid differently — which is
                what the sheet already assumed. The role still exists in the database
                and still drives capability defaults; it is simply not set from here
                any more. */}
            <label className="label">{lang === 'en' ? 'Daily allowance' : '日当'}</label>
            <CustomSelect
              options={DAILY_ALLOWANCE_OPTIONS.map((v) => ({
                value: String(v),
                label: `${v.toLocaleString('ja-JP')}円`,
              }))}
              value={String(form.daily_allowance_rate ?? 2000)}
              onChange={(v) => set('daily_allowance_rate', Number(v))}
            />
            <p className="text-[10px] text-warmgray-400 mt-1">
              {lang === 'en'
                ? 'Used for the per-day allowance in settlements (base rate, before any dated change below).'
                : '精算の日当計算に使われます（下の改定がない期間の基本単価）。'}
            </p>
            {user?.id && (
              <DailyRateSchedule userId={user.id} base={form.daily_allowance_rate ?? 2000}
                options={DAILY_ALLOWANCE_OPTIONS} lang={lang} />
            )}
          </div>
          {/* Right-hand column beside the tall 日当 cell: KOT, then 定期区間 — one cell, so
              neither leaves an empty gap next to the 日当 改定 box. */}
          <div className="space-y-5">
          <div>
            {/* KOT の従業員コード。未入力でも何も壊れない — 勤怠取得ボタンが出ないだけ。 */}
            <label className="label">
              {lang === 'en' ? 'King of Time employee code' : 'KOT 従業員コード'}
            </label>
            <input
              type="text"
              className="input w-full"
              value={form.kot_employee_code ?? ''}
              onChange={(e) => set('kot_employee_code', e.target.value)}
              placeholder={lang === 'en' ? 'e.g. 1001' : '例）1001'}
            />
            <p className="text-[10px] text-warmgray-400 mt-1">
              {lang === 'en'
                ? 'Links this account to King of Time so an approver can pull their attendance. Leave blank to unlink — nothing breaks, the button simply does not appear.'
                : 'KOT と紐づけると、承認者がこの人の勤怠（打刻・GPS・申請）を取得できます。空欄＝未連携（取得ボタンが表示されないだけで、他に影響はありません）。'}
            </p>
          </div>
          <div>
            {/* 定期区間 — same value the user edits on their profile; pre-fills 外出届 legs. */}
            <label className="label">{lang === 'en' ? 'Commuter pass' : '定期区間'}</label>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
              <input type="text" className="input w-full min-w-0" maxLength={50} value={form.pass_from}
                onChange={(e) => set('pass_from', e.target.value)} placeholder={lang === 'en' ? 'From' : '乗車駅'}
                aria-label={lang === 'en' ? 'Pass from' : '定期の乗車駅'} />
              <span className="text-warmgray-400 shrink-0">→</span>
              <input type="text" className="input w-full min-w-0" maxLength={50} value={form.pass_to}
                onChange={(e) => set('pass_to', e.target.value)} placeholder={lang === 'en' ? 'To' : '降車駅'}
                aria-label={lang === 'en' ? 'Pass to' : '定期の降車駅'} />
            </div>
            {(!!form.pass_from.trim()) !== (!!form.pass_to.trim()) && (
              <p className="text-[10px] text-red-600 mt-1">{lang === 'en' ? 'Enter both stations (or leave both empty).' : '乗車駅と降車駅の両方を入力してください（未設定は両方空欄）。'}</p>
            )}
            <p className="text-[10px] text-warmgray-400 mt-1">
              {lang === 'en' ? 'Pre-fills the pass section on outing legs.' : '外出届の「定期 一部区間」に自動入力されます。'}
            </p>
          </div>
          </div>
          <div>
            <label className="label">{t('admin_field_dept')}</label>
            <CustomSelect
              options={[
                { value: '', label: t('admin_unset') },
                ...departments.map((d) => ({ value: d.id, label: d.name })),
              ]}
              value={form.department_id}
              onChange={(v) => set('department_id', v)}
            />
          </div>
          <div>
            {/* 勤務地 drives the 通勤手当 cap and the distance bands. Unset means a
                cap of 0 rather than "no limit" — see commuteRates.ts — so the helper
                line says so instead of letting it look merely optional. */}
            <label className="label">{lang === 'en' ? 'Work location' : '勤務地'}</label>
            <CustomSelect
              options={[
                { value: '', label: t('admin_unset') },
                ...modalLocations.map((l) => ({ value: l.id, label: l.name })),
              ]}
              value={form.work_location_id ?? ''}
              onChange={(v) => set('work_location_id', v)}
            />
            <p className="text-[10px] text-warmgray-400 mt-1">
              未設定の場合、通勤手当は0円として計算されます
            </p>
          </div>
          <div>
            <label className="label">{t('admin_field_role')}</label>
            <CustomSelect
              options={roleOptions}
              value={form.role || defaultRole}
              onChange={(v) => set('role', v)}
            />
            <p className="text-[10px] text-warmgray-400 mt-1">
              {lang === 'en'
                ? 'Label only — it does not affect allowance or permissions. Used by approval conditions that match on role.'
                : '表示用の区分です。日当・権限には影響しません（役職で分岐する承認条件のみ参照）。'}
            </p>
          </div>
          <div className="sm:col-span-2 flex items-center justify-between gap-4 bg-white/60 border border-white/70 rounded-xl px-4 py-3">
            <div>
              <p className="text-sm font-semibold text-warmgray-800">
                {lang === 'en' ? 'Admin access' : '管理者権限'}
              </p>
              <p className="text-xs text-warmgray-400">
                {lang === 'en'
                  ? 'Grants every permission and every page. Cannot be narrowed.'
                  : 'すべての権限とすべてのページを含みます。個別の制限はできません。'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={form.is_admin}
              onClick={() => set('is_admin', !form.is_admin)}
              disabled={locked}
              title={locked ? (lang === 'en' ? 'Admin only' : '管理者のみ変更できます') : undefined}
              className={`relative h-6 w-11 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${form.is_admin ? 'bg-ringo-500' : 'bg-warmgray-300'}`}
            >
              <span
                className={`absolute top-[3px] left-[3px] h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200 ${form.is_admin ? 'translate-x-[20px]' : 'translate-x-0'}`}
              />
            </button>
          </div>
          {!isNew && (
            <div className="sm:col-span-2 flex items-center gap-3 bg-surface-100/50 rounded-xl px-4 py-3">
              <input
                type="checkbox"
                id="is_active"
                checked={form.is_active}
                onChange={(e) => set('is_active', e.target.checked)}
                disabled={locked}
                className="w-4 h-4 accent-ringo-500 disabled:opacity-50"
              />
              <label htmlFor="is_active" className="text-sm font-medium text-warmgray-700">{t('admin_field_active')}</label>
            </div>
          )}
          {/* Notification settings */}
          <div className="sm:col-span-2 space-y-2">
            <p className="text-xs font-semibold text-warmgray-500 uppercase tracking-wider">
              {lang === 'ja' ? '通知設定' : 'Notifications'}
            </p>
            <div>
              <label className="label text-xs">{lang === 'ja' ? 'Google Chat Webhook URL' : 'Google Chat Webhook URL'}</label>
              <input
                className="input text-xs"
                type="url"
                value={form.gchat_webhook_url ?? ''}
                onChange={(e) => set('gchat_webhook_url', e.target.value)}
                placeholder="https://chat.googleapis.com/v1/spaces/..."
              />
              {form.gchat_webhook_url && !form.gchat_webhook_url.startsWith('https://chat.googleapis.com/') && (
                <p className="text-[11px] text-red-500 mt-0.5">{lang === 'ja' ? '無効なURLです' : 'Invalid URL'}</p>
              )}
            </div>
            <div className="flex gap-4">
              {(['notify_email', 'notify_gchat'] as const).map((field) => (
                <label key={field} className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(form[field] ?? (field === 'notify_email'))}
                    onChange={(e) => set(field, e.target.checked)}
                    className="w-4 h-4 accent-ringo-500"
                  />
                  <span className="text-xs text-warmgray-700">
                    {field === 'notify_email'
                      ? (lang === 'ja' ? 'メール通知' : 'Email')
                      : (lang === 'ja' ? 'Google Chat通知' : 'Google Chat')}
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>

        {/* Page access — which pages this user may open. Per user, not per role
            (ロールの廃止): users.nav_pages, seeded from the role's list by migration 104
            so nobody's sidebar changed. Shown for a new user too — an account created
            with no pages would log in to an empty app. */}
        <div className="border-t border-white/30 pt-4">
          <p className="text-xs font-bold uppercase tracking-widest text-warmgray-500 mb-3">
            {lang === 'en' ? 'Page access' : '表示ページ'}
          </p>
          <div className={`flex flex-wrap gap-1.5 ${form.is_admin ? 'opacity-60' : ''}`}>
            {ALL_NAV_ROUTES.map((route) => {
              /* Admin sees every page server-side and in usePermissions, so the pills
                 show ON and locked rather than letting an admin deselect one and then
                 wonder why it is still in their sidebar. Same treatment as the
                 capability toggles below; nothing derived is written to nav_pages. */
              const on = form.is_admin || navPages.includes(route);
              return (
                <button
                  key={route}
                  type="button"
                  aria-pressed={on}
                  disabled={form.is_admin}
                  onClick={() => setNavPages((prev) => orderNavPages(
                    prev.includes(route) ? prev.filter((r) => r !== route) : [...prev, route]))}
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-colors ${
                    on ? 'bg-ringo-500 text-white border-ringo-500'
                       : 'bg-white text-warmgray-500 border-warmgray-200 hover:border-ringo-300'
                  } ${form.is_admin ? 'cursor-default' : ''}`}
                >
                  {navRouteLabel(route, lang)}
                </button>
              );
            })}
          </div>
          {form.is_admin ? (
            <p className="text-[11px] text-warmgray-500 mt-2">
              {lang === 'en'
                ? 'Admin access includes every page.'
                : '管理者権限はすべてのページを含みます。'}
            </p>
          ) : navPages.length === 0 && (
            <p className="text-[11px] text-amber-700 mt-2">
              {lang === 'en'
                ? 'No pages selected — this user would sign in to an empty app.'
                : 'ページが未選択です。このままではログイン後に何も表示されません。'}
            </p>
          )}
        </div>

        {/* Additional access — per-user capability overrides. Available while creating
            too, so an admin can build a complete profile in one pass instead of
            saving, reopening, and editing. */}
        {(
          <div className="border-t border-white/30 pt-4">
            <p className="text-xs font-bold uppercase tracking-widest text-warmgray-500 mb-3">
              {lang === 'en' ? 'Additional Access' : '追加アクセス権限'}
            </p>
            <p className="text-[11px] text-warmgray-400 mb-3">
              {lang === 'en'
                ? 'What this user may do. Set per user - the role grants nothing.'
                : 'このユーザーができることです。ロールは権限に影響しません。'}
            </p>
            <div className="space-y-2">
              {([
                /* 全社承認 removed (管理者代行承認も廃止): acting on someone else's route is
                   env MASTER_ADMIN_EMAILS only. Existing can_approve_all rows stay in
                   ALL_CAPS and are saved back untouched — the server now reads them as
                   view-only, so nobody loses 閲覧. */
                { cap: 'can_view_all',    labelJa: '全社閲覧（閲覧のみ）', labelEn: 'Company-wide view (read-only)',
                  hintJa: '全ての申請を閲覧できます。操作はできません',
                  hintEn: 'View any application. No actions.' },
                { cap: 'can_settle',      labelJa: '精算管理アクセス',     labelEn: 'Accounting / Settlement access',
                  hintJa: '精算管理ページ。振込日・金額の登録と、精算対象の申請の閲覧',
                  hintEn: 'Accounting page: transfer dates, amounts, and the settlements listed there' },
                { cap: 'can_admin',       labelJa: '管理者パネルアクセス', labelEn: 'Admin panel access',
                  hintJa: '管理画面を操作できます。権限付与・管理者の作成はできません',
                  hintEn: 'Use the admin panel. Cannot grant permissions or create admins.' },
                { cap: 'can_approve',     labelJa: '承認者として指名可能', labelEn: 'Eligible as approver',
                  hintJa: 'ルートに割り当てられた申請は、この権限がなくても承認できます',
                  hintEn: 'Route-assigned approvals work without this; used for eligibility.' },
                { cap: 'can_submit',      labelJa: '申請の作成',           labelEn: 'Submit applications',
                  hintJa: '申請を作成・提出できます。外すとフォームを開けなくなります',
                  hintEn: 'Create and submit applications. Off means no form can be opened.' },
              ] as const).map(({ cap, labelJa, labelEn, hintJa, hintEn }) => {
                // Admin is a superset server-side, so show these as ON and locked
                // rather than writing 5 override rows. Persisting derived state would
                // leave stale grants behind if Admin is later turned off.
                // Admin stays locked (is_admin is an absolute superset server-side).
                // A ROLE grant is only a default: the admin may switch it off for this
                // one person, which is stored as an explicit DENY.
                const viaAdmin = form.is_admin;
                const implied  = viaAdmin || locked;   // locked: delegated admins cannot grant
                const on = viaAdmin || capOverrides.includes(cap);
                return (
                  <label key={cap} className={`flex items-start gap-3 select-none group ${implied ? 'opacity-60' : 'cursor-pointer'}`}>
                    <div
                      onClick={() => { if (!implied) toggleCap(cap); }}
                      className={`mt-0.5 shrink-0 w-9 h-5 rounded-full transition-colors duration-200 flex items-center px-0.5 ${on ? 'bg-ringo-500' : 'bg-warmgray-200'}`}
                    >
                      <div className={`w-4 h-4 rounded-full bg-white shadow-sm transition-transform duration-200 ${on ? 'translate-x-4' : 'translate-x-0'}`} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`text-xs font-medium transition-colors ${on ? 'text-ringo-700' : 'text-warmgray-600'}`}>
                          {lang === 'en' ? labelEn : labelJa}
                        </span>
                        {viaAdmin ? (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-warmgray-100 text-warmgray-500 border border-warmgray-200/70">
                            {lang === 'en' ? 'VIA ADMIN' : '管理者に含む'}
                          </span>
                        ) : on && (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-ringo-50 text-ringo-600 border border-ringo-200/60">
                            {lang === 'en' ? 'GRANTED' : '付与済み'}
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-warmgray-400 leading-snug mt-0.5">
                        {lang === 'en' ? hintEn : hintJa}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
            {form.is_admin ? (
              <p className="text-[11px] text-warmgray-500 mt-3">
                {lang === 'en'
                  ? 'Admin access already includes every capability and page above.'
                  : '管理者権限は上記すべての権限・ページを含みます。'}
              </p>
            ) : null}
          </div>
        )}

        {/* Approval-route (slot) editor — expands the modal to ~2x width. Also
            available while creating; the PUT happens after the POST returns an id. */}
        {(
          <div className="border-t border-white/30 pt-4">
            <button
              type="button"
              aria-expanded={showSlots}
              onClick={() => { setShowSlots((s) => !s); setSlotsOpened(true); }}
              className="w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-white/60 border border-white/70 hover:bg-white/90 transition-colors group"
            >
              <div className="flex items-center gap-2.5 text-left">
                <span className="text-lg leading-none">🔀</span>
                <div>
                  <p className="text-sm font-semibold text-warmgray-800">
                    {lang === 'en' ? 'Approval route' : '承認ルート設定'}
                    {slotsDirty && <span className="ml-2 text-[10px] font-bold text-amber-600 align-middle">● 未保存</span>}
                  </p>
                  <p className="text-[11px] text-warmgray-400">
                    {lang === 'en' ? 'Assign approvers per slot for this user' : 'このユーザーのスロット別承認者を設定'}
                  </p>
                </div>
              </div>
              <span className={`text-warmgray-400 transition-transform ${showSlots ? 'rotate-90' : ''}`}>▸</span>
            </button>
            {/* Mounted once opened, hidden (not unmounted) on collapse so in-progress edits survive. */}
            {slotsOpened && (
              <div className={showSlots ? 'mt-4' : 'hidden'}>
                <UserSlotsEditor
                  userId={user?.id ?? null}
                  allUsers={allUsers}
                  departments={departments}
                  onPayloadChange={setSlotPayload}
                />
              </div>
            )}
          </div>
        )}

        {targetLocked && (
          <p className="text-xs text-amber-700 text-right">
            {lang === 'en' ? 'Admin accounts can only be changed by an admin.' : '管理者アカウントは管理者のみ変更できます。'}
          </p>
        )}
        <div className="flex justify-end gap-3 pt-2">
          <button className="btn-outline" onClick={requestClose}>{t('btn_cancel')}</button>
          <button
            className="btn-primary"
            onClick={handleSave}
            disabled={isSaving || flushing || targetLocked || !form.full_name || !form.email
              /* 定期区間 half-filled would silently clear it — the red hint says why. */
              || (!!form.pass_from.trim()) !== (!!form.pass_to.trim())}
          >
            {isSaving || flushing ? t('admin_saving') : t('btn_save')}
          </button>
        </div>
      </div>

      {/* Discard-changes confirm — app-styled, portaled to body so its fixed
          positioning escapes the modal backdrop's backdrop-filter containing block. */}
      {confirmDiscard && createPortal(
        <div className="fixed inset-0 z-dialog flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={() => setConfirmDiscard(false)} />
          <div className="relative glass rounded-2xl shadow-2xl w-full max-w-sm p-5 space-y-4 animate-scale-in">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-100 flex items-center justify-center shrink-0">
                <svg className="w-5 h-5 text-amber-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
              </div>
              <div className="min-w-0">
                <p className="text-base font-bold text-warmgray-800">
                  {lang === 'en' ? 'Discard unsaved changes?' : '未保存の変更を破棄しますか？'}
                </p>
                <p className="text-xs text-warmgray-500 mt-1">
                  {lang === 'en'
                    ? 'You have unsaved approval-route edits. Closing will discard them.'
                    : '承認ルートに未保存の変更があります。閉じると破棄されます。'}
                </p>
              </div>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                onClick={() => { setConfirmDiscard(false); onClose(); }}
                className="flex-1 text-sm font-bold px-4 py-2 rounded-xl bg-red-500 text-white hover:bg-red-600 transition-colors"
              >
                {lang === 'en' ? 'Discard' : '破棄して閉じる'}
              </button>
              <button onClick={() => setConfirmDiscard(false)} className="btn-ghost text-warmgray-500">
                {lang === 'en' ? 'Keep editing' : '編集を続ける'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>,
    document.body,
  );
}

// ─── Users Tab ────────────────────────────────────────────────────────────────

export default function UsersTab({ showToast }: {
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const queryClient = useQueryClient();
  const { t } = useLang();
  const [editUser, setEditUser] = useState<User | null | 'new'>(null);
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'inactive'>('all');
  // Inline confirm — only one row can be in confirm state at a time
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [routeConflict, setRouteConflict] = useState<{
    userId: string;
    routes?: { id: string; name: string }[];
    pending_steps?: { application_number: string; label: string; stage: string }[];
    slot_assignments?: { owner_name: string; slot_label: string }[];
  } | null>(null);
  const [replaceToId, setReplaceToId] = useState<string>('__null__');
  const [replacing, setReplacing] = useState(false);
  const [showDeptPanel, setShowDeptPanel] = useState(false);
  const [locationFilter, setLocationFilter] = useState('');
  const { data: workLocations = [] } = useWorkLocations();
  const [showLocationPanel, setShowLocationPanel] = useState(false);
  const [showRolePanel, setShowRolePanel] = useState(false);

  // Admin reference data — changes rarely (few times/month). Cache aggressively.
  const { data: users = [], isLoading } = useQuery<User[]>({
    queryKey: ['admin', 'users'],
    queryFn:  async () => (await apiClient.get('/admin/users')).data,
    staleTime: 5 * 60_000,
    gcTime:    10 * 60_000,
  });

  const showLoader = useDelayedLoading(isLoading);

  const { data: departments = [] } = useQuery<Department[]>({
    queryKey: ['admin', 'departments'],
    queryFn:  async () => (await apiClient.get('/admin/departments')).data,
    staleTime: 10 * 60_000,
    gcTime:    15 * 60_000,
  });

  const { data: roles = [] } = useRoles();
  // ADMIN excluded — it's the separate is_admin flag, not a role users are assigned.
  const businessRoles = roles.filter((r) => r.code !== 'ADMIN');
  // Role filter/select options: live DB roles when loaded, static ROLE_MAP as
  // instant fallback before the first fetch resolves (same pattern as the
  // user-edit modal's roleOptions).
  const roleOptions = businessRoles.length > 0
    ? businessRoles.map((r) => ({ value: r.code, label: r.label_ja }))
    : ROLES.map((r) => ({ value: r, label: ROLE_MAP[r as Role]?.label ?? r }));

  const createUser = useMutation({
    /* One "保存" builds the whole profile. The account has to exist before its
       capability rows, route slots and notification prefs can be written, so those
       three go out right after the POST, using the id it returns.
       Sequential, not Promise.all: if the POST fails there is nothing to attach to,
       and if an attachment fails the account still exists — so the error names which
       part is missing instead of silently leaving a half-configured user. */
    mutationFn: async ({ cap_overrides, slots, notify_email, notify_gchat, gchat_webhook_url, ...data }:
                       Record<string, any>) => {
      const step = async (label: string, fn: () => Promise<unknown>) => {
        try { await fn(); } catch (e: any) {
          throw new Error(`${label}: ${e.response?.data?.error ?? e.message}`);
        }
      };
      const { id } = (await apiClient.post('/admin/users', data)).data as { id: string };
      if (cap_overrides?.length) {
        await step('権限', () =>
          apiClient.put(`/admin/users/${id}/capability-overrides`, { capabilities: cap_overrides }));
      }
      if (slots?.length) {
        await step('承認ルート', () => apiClient.put(`/admin/users/${id}/approval-slots`, { slots }));
      }
      /* Notifications are a separate endpoint; the create POST ignores these fields,
         so without this call a webhook typed into the create form was thrown away. */
      await step('通知設定', () => apiClient.patch(`/admin/users/${id}/notifications`, {
        notify_email, notify_gchat, gchat_webhook_url: gchat_webhook_url || null,
      }));
      return { id };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'user-overrides'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'user-slots'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'approval-slots'] });
      setEditUser(null);
      showToast('ユーザーを作成しました');
    },
    /* The account may already exist when a later step failed, so the message says
       which part did not apply rather than implying nothing was created. */
    onError: (err: any) => showToast(
      `作成失敗: ${err.response?.data?.error ?? err.message}`, 'error'),
  });

  const updateUser = useMutation({
    mutationFn: async ({ id, notify_email, notify_gchat, gchat_webhook_url, cap_overrides, ...patch }: { id: string } & Record<string, any>) => {
      await Promise.all([
        apiClient.patch(`/admin/users/${id}`, patch),
        apiClient.patch(`/admin/users/${id}/notifications`, { notify_email, notify_gchat, gchat_webhook_url: gchat_webhook_url || null }),
        // Undefined = untouched → don't call the admin-only endpoint at all.
        ...(cap_overrides === undefined
          ? []
          : [apiClient.put(`/admin/users/${id}/capability-overrides`, { capabilities: cap_overrides })]),
      ]);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
      // The per-user capability list is its own query (['admin','user-overrides', id])
      // with a 60s staleTime AND localStorage persistence. Without invalidating it the
      // modal re-opened showing the OLD toggles even though the save succeeded, which
      // looked exactly like "it never saved".
      queryClient.invalidateQueries({ queryKey: ['admin', 'user-overrides'] });
      setEditUser(null);
      showToast('ユーザーを更新しました');
    },
    // Surface the SERVER's message. err.message is only "Request failed with status
    // code 500", which hid the real cause (e.g. a capability the DB rejects because
    // migration 088 has not been run yet).
    onError: (err: any) => showToast(
      `更新失敗: ${err.response?.data?.error ?? err.message}`, 'error',
    ),
  });

  const authIsAdmin = useAuth().isAdmin;   // 削除 / 無効化 are full-admin only
  const deleteUser = useMutation({
    mutationFn: async ({ id, hard }: { id: string; hard: boolean }) =>
      (await apiClient.delete(`/admin/users/${id}${hard ? '?hard=true' : ''}`)).data,
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
      setConfirmingId(null);
      if (variables.hard) setRouteConflict(null);
      showToast(data.message);
    },
    onError: (err: any, variables) => {
      const body = err?.data;
      if (variables.hard && body?.error === 'route_assignments' && Array.isArray(body.routes)) {
        setRouteConflict({ userId: variables.id, routes: body.routes });
        setConfirmingId(null);
      } else if (variables.hard && body?.error === 'slot_and_step_assignments') {
        setRouteConflict({ userId: variables.id, pending_steps: body.pending_steps, slot_assignments: body.slot_assignments });
        setConfirmingId(null);
      } else {
        showToast(`削除失敗: ${err.message}`, 'error');
      }
    },
  });

  const filtered = users.filter((u) => {
    if (search && !u.full_name.toLowerCase().includes(search.toLowerCase()) &&
        !u.email.toLowerCase().includes(search.toLowerCase()) &&
        !u.role.includes(search.toUpperCase()) &&
        !(u.is_admin && 'ADMIN'.includes(search.toUpperCase()))) return false;
    if (deptFilter && u.department_id !== deptFilter) return false;
    if (locationFilter && u.work_location_id !== locationFilter) return false;
    if (roleFilter && u.role !== roleFilter) return false;
    if (activeFilter === 'active' && !u.is_active) return false;
    if (activeFilter === 'inactive' && u.is_active) return false;
    return true;
  });

  return (
    <>
      {/* User edit modal */}
      {editUser === 'new' && (
        <UserModal
          departments={departments}
          allUsers={users}
          onClose={() => setEditUser(null)}
          onSave={(data) => createUser.mutate(data)}
          isSaving={createUser.isPending}
          showToast={showToast}
        />
      )}
      {editUser && editUser !== 'new' && (
        <UserModal
          user={editUser}
          departments={departments}
          allUsers={users}
          onClose={() => setEditUser(null)}
          onSave={(data) => updateUser.mutate({ id: editUser.id, ...data })}
          isSaving={updateUser.isPending}
          showToast={showToast}
        />
      )}

      {showLocationPanel && (
        <WorkLocationsPanel showToast={showToast} onClose={() => setShowLocationPanel(false)} />
      )}

      {showDeptPanel && (
        <DepartmentsPanel
          departments={departments}
          onClose={() => setShowDeptPanel(false)}
          showToast={showToast}
        />
      )}
      {showRolePanel && (
        <RolesPanel
          roles={roles}
          onClose={() => setShowRolePanel(false)}
          showToast={showToast}
        />
      )}

      {/* Filters — full-width on mobile, inline on tablet+ */}
      <div className="space-y-3 mb-5">
        <div className="flex flex-wrap items-center gap-2 md:gap-3">
          <input
            className="input w-full sm:w-auto sm:max-w-xs"
            placeholder="氏名 / メール / ロールで検索..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="flex items-center gap-1 w-full sm:w-auto">
            <CustomSelect
              className="w-full sm:w-40"
              options={[
                { value: '', label: t('admin_filter_all_dept') },
                ...departments.map((d) => ({ value: d.id, label: d.name })),
              ]}
              value={deptFilter}
              onChange={setDeptFilter}
            />
            <button
              type="button"
              onClick={() => setShowDeptPanel(true)}
              title="部署を管理"
              className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg text-warmgray-400 hover:text-ringo-600 hover:bg-white/60 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 011.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.56.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.893.149c-.425.07-.765.383-.93.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 01-1.449.12l-.738-.526c-.35-.25-.806-.272-1.203-.107-.397.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 01-.12-1.45l.527-.737c.25-.35.272-.806.107-1.203-.165-.397-.505-.71-.929-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.764-.383.93-.78.165-.398.143-.854-.107-1.204l-.527-.738a1.125 1.125 0 01.12-1.45l.773-.773a1.125 1.125 0 011.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            </button>
          </div>
          {/* 勤務地 — same filter + gear pairing as 部署 above. The gear opens the
              SAME WorkLocationsPanel the 通勤 tab embeds, so a place added here is
              immediately complete rather than a half-made row to finish elsewhere. */}
          <div className="flex items-center gap-1 w-full sm:w-auto">
            <CustomSelect
              className="w-full sm:w-40"
              options={[
                { value: '', label: '勤務地すべて' },
                ...workLocations.map((l) => ({ value: l.id, label: l.name })),
              ]}
              value={locationFilter}
              onChange={setLocationFilter}
            />
            <button
              type="button"
              onClick={() => setShowLocationPanel(true)}
              title="勤務地を管理"
              className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg text-warmgray-400 hover:text-ringo-600 hover:bg-white/60 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z" />
              </svg>
            </button>
          </div>
          <div className="flex items-center gap-1 w-full sm:w-auto">
            <CustomSelect
              className="w-full sm:w-36"
              options={[
                { value: '', label: t('admin_filter_all_role') },
                ...roleOptions,
              ]}
              value={roleFilter}
              onChange={setRoleFilter}
            />
            <button
              type="button"
              onClick={() => setShowRolePanel(true)}
              title="ロールを管理"
              className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg text-warmgray-400 hover:text-ringo-600 hover:bg-white/60 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 011.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.56.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.893.149c-.425.07-.765.383-.93.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 01-1.449.12l-.738-.526c-.35-.25-.806-.272-1.203-.107-.397.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 01-.12-1.45l.527-.737c.25-.35.272-.806.107-1.203-.165-.397-.505-.71-.929-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.764-.383.93-.78.165-.398.143-.854-.107-1.204l-.527-.738a1.125 1.125 0 01.12-1.45l.773-.773a1.125 1.125 0 011.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            </button>
          </div>
          <div className="flex rounded-xl overflow-hidden border border-white/70 w-full sm:w-auto">
            {(['all', 'active', 'inactive'] as const).map((v) => (
              <button
                key={v}
                onClick={() => setActiveFilter(v)}
                className={`flex-1 sm:flex-initial px-3 py-1.5 text-xs font-semibold transition-colors ${activeFilter === v ? 'bg-warmgray-800 text-white' : 'bg-white/60 text-warmgray-500 hover:bg-white/90'}`}
              >
                {v === 'all' ? t('admin_filter_all_people') : v === 'active' ? t('admin_filter_active') : t('admin_filter_inactive')}
              </button>
            ))}
          </div>
          <span className="text-sm text-warmgray-400">{filtered.length} {t('admin_users_count')}</span>
          <div className="flex-1 hidden sm:block" />
          <button className="btn-primary w-full sm:w-auto" onClick={() => setEditUser('new')}>
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            {t('admin_add_user')}
          </button>
        </div>
      </div>

      {routeConflict && createPortal(
        <div className="fixed inset-0 z-dialog flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={() => setRouteConflict(null)} />
          <div className="relative glass rounded-2xl shadow-2xl w-full max-w-sm p-5 animate-scale-in">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-100 flex items-center justify-center shrink-0">
                <svg className="w-5 h-5 text-amber-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-warmgray-800">アーカイブできません</p>
                <p className="text-xs text-warmgray-600 mt-1">このユーザーは以下の承認設定に関連しています。先に解除してください。</p>
                <ul className="mt-2.5 space-y-1">
                  {routeConflict.routes?.map((r) => (
                    <li key={r.id} className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200/70 rounded-lg px-2.5 py-1">
                      {r.name}
                    </li>
                  ))}
                  {routeConflict.pending_steps && routeConflict.pending_steps.length > 0 && (
                    <>
                      <li className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 pt-1">承認待ちステップ</li>
                      {routeConflict.pending_steps.map((s, i) => (
                        <li key={i} className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200/70 rounded-lg px-2.5 py-1">
                          {s.application_number} — {s.label}
                        </li>
                      ))}
                    </>
                  )}
                  {routeConflict.slot_assignments && routeConflict.slot_assignments.length > 0 && (
                    <>
                      <li className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 pt-1">スロット割り当て</li>
                      {routeConflict.slot_assignments.map((s, i) => (
                        <li key={i} className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200/70 rounded-lg px-2.5 py-1">
                          {s.owner_name} の {s.slot_label}
                        </li>
                      ))}
                    </>
                  )}
                </ul>
              </div>
            </div>
            {/* Quick bulk-replace tool — only shown when slot assignments exist */}
            {(routeConflict.slot_assignments?.length ?? 0) > 0 && (
              <div className="mt-3 pt-3 border-t border-white/40 space-y-2">
                <p className="text-xs font-bold text-warmgray-700">スロット一括置き換え</p>
                <p className="text-[10px] text-warmgray-500">このユーザーが担当するスロットを全て別の人に置き換えます。</p>
                <CustomSelect
                  options={[
                    { value: '__null__', label: '─ 空き（スキップ）にする ─' },
                    ...users.filter(u => u.is_active && u.id !== routeConflict.userId)
                      .map(u => ({ value: u.id, label: u.full_name })),
                  ]}
                  value={replaceToId}
                  onChange={setReplaceToId}
                />
                <button
                  disabled={replacing}
                  onClick={async () => {
                    setReplacing(true);
                    try {
                      await apiClient.post('/admin/approval-slots/replace-approver', {
                        from_user_id: routeConflict.userId,
                        to_user_id:   replaceToId === '__null__' ? null : replaceToId,
                      });
                      showToast('スロットを一括置き換えしました');
                      setRouteConflict(null);
                      setReplaceToId('__null__');
                    } catch (e: any) {
                      showToast(`置き換え失敗: ${e.message}`, 'error');
                    } finally {
                      setReplacing(false);
                    }
                  }}
                  className="btn-primary w-full text-xs"
                >
                  {replacing ? '処理中...' : '一括置き換え実行'}
                </button>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 mt-3 pt-3 border-t border-white/40">
              <button
                onClick={() => setRouteConflict(null)}
                className="btn-ghost text-xs text-warmgray-500"
              >
                閉じる
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {showLoader ? (
        <RingoLoader.Block label="読み込み中..." />
      ) : isLoading ? null /* loader-delay window — blank, never flash empty table */ : (
        <div className="card !p-0 md:overflow-hidden">
          <table className="table-base table-responsive">
            <thead>
              <tr>
                <th>{t('admin_col_user')}</th>
                {/* ロール column removed (ロールの廃止): a role no longer decides pay or
                    permissions, so a column for it was three characters of noise on every
                    row. Admin is what a reader actually scans for, so that badge moved
                    next to the name. The role itself is still editable in ユーザー設定. */}
                <th>{t('admin_field_dept')}</th>
                <th>{t('admin_col_status')}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((u, i) => (
                <tr
                  key={u.id}
                  className="animate-fade-up"
                  style={{ animationDelay: `${Math.min(i, 14) * 35}ms` }}
                >
                  <td data-label={t('admin_col_user')}>
                    <div className="flex items-center gap-3 min-w-0">
                      <UserAvatar name={u.full_name} avatarUrl={u.avatar_url} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <p className="font-semibold text-warmgray-800 truncate">{u.full_name}</p>
                          {/* Kept from the removed ロール column: admin is the one thing on that
                              row worth spotting at a glance, and it is not a role. */}
                          {u.is_admin && (
                            <span className="shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-ringo-50 text-ringo-700 border border-ringo-200">
                              Admin
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-warmgray-400 truncate">{u.email}</p>
                      </div>
                    </div>
                  </td>
                  <td data-label={t('admin_field_dept')} className="text-warmgray-500 text-xs">{u.department_name ?? '—'}</td>
                  <td data-label={t('admin_col_status')}>
                    <span className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      u.is_active
                        ? 'bg-emerald-100/80 text-emerald-700 border border-emerald-200/80'
                        : 'bg-surface-100 text-warmgray-500 border border-surface-200'
                    }`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${u.is_active ? 'bg-emerald-500' : 'bg-warmgray-400'}`} />
                      {u.is_active ? t('admin_status_active') : t('admin_status_inactive')}
                    </span>
                  </td>
                  <td>
                    <div className="flex items-center gap-3 justify-end flex-wrap">
                      <button
                        className="text-xs font-semibold text-ringo-500 hover:text-ringo-700 transition-colors"
                        onClick={() => setEditUser(u)}
                      >
                        編集
                      </button>
                      {authIsAdmin && <InlineConfirm
                        isActive={confirmingId === u.id}
                        onTrigger={() => setConfirmingId(u.id)}
                        onConfirm={() => deleteUser.mutate({ id: u.id, hard: true })}
                        onCancel={() => setConfirmingId(null)}
                        message="完全削除しますか？"
                        confirmLabel="完全削除"
                        triggerClass="text-xs text-warmgray-400 hover:text-red-500 transition-colors"
                        disabled={deleteUser.isPending}
                        reservedWidth={280}
                        extraActions={
                          <button
                            type="button"
                            onClick={() => deleteUser.mutate({ id: u.id, hard: false })}
                            disabled={deleteUser.isPending}
                            className="text-[11px] font-semibold text-warmgray-700 bg-white border border-warmgray-300 hover:bg-surface-100 disabled:opacity-50 rounded-md px-2 py-0.5 transition-colors"
                          >
                            {t('admin_disable_only')}
                          </button>
                        }
                      />}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <div className="py-12 text-center text-warmgray-400 text-sm">ユーザーが見つかりません</div>
          )}
        </div>
      )}
    </>
  );
}
