import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { createPortal } from 'react-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import CustomSelect, { type OptionTone } from '../forms/CustomSelect';
import { MoneyInput } from '../forms/StandardInput';
import type { Department, User } from './adminTypes';
import { useAssignableRoles, type RoleEntry } from '../../hooks/useRoles';
import {
  conditionTypeDef, CONDITION_TYPES, describeCondition, targetPhase,
  conditionWarnings, type Seg, type ConditionCtx,
} from './conditionRules';

interface PatternSlot { slot_id: string; slot_code: string; label_ja: string; slot_type: string }
interface Pattern { id: string; name: string; description: string | null; is_active: boolean; slots: PatternSlot[] }
interface Template { id: string; code: string; title_ja: string }
interface ApprovalSlot { id: string; slot_code: string; label_ja: string; slot_type: string; sort_order: number;
  /** 振込予定日・金額調整 are entered when THIS slot approves (migration 123). */
  payment_entry?: boolean }
interface TemplatePattern { pattern_id: string; pattern_name: string; is_default: boolean; priority: number }
interface Condition {
  id?: string;
  pattern_id: string;
  user_id?: string | null;
  /** Deliberately `string`, not a union: an unknown type from a newer backend must still render
   *  and round-trip. See conditionRules.ts → conditionTypeDef. */
  condition_type: string;
  condition_value: string;
  /** Exactly one of these is set: stop after a slot, or skip a whole phase. */
  stop_at_slot_id: string | null;
  skip_phase?: string | null;
  /** AMOUNT rules only. null = the schema's amount_field. */
  amount_field_name?: string | null;
  /** Departments this rule is limited to; null = all (migration 100). ANDed with the criterion. */
  dept_scope?: string | null;
  /** Read-only, resolved by the API for display. */
  user_name?: string | null;
  pattern_name?: string | null;
}

// System slot codes that cannot be deleted (mirrors backend SYSTEM_SLOT_CODES).
const SYSTEM_SLOT_CODES = new Set([
  'ringi_1','ringi_2','ringi_2_5','ringi_3','ringi_4','ringi_5','ringi_6',
  'settle_1','settle_2','settle_3','settle_4','settle_5','settle_6','settle_mgr',
  'confirm_1','confirm_2','confirm_3',
]);

interface SlotUsage { label_ja: string; is_system: boolean; user_assignments: number; pattern_count: number; condition_count: number }

const SLOT_TYPE_COLOR: Record<string, string> = {
  RINGI:      'bg-ringo-50 text-ringo-700 border-ringo-200/60',
  SETTLEMENT: 'bg-teal-50 text-teal-700 border-teal-200/60',
  SETTLE_MGR: 'bg-amber-50 text-amber-700 border-amber-200/60',
  CONFIRM:    'bg-violet-50 text-violet-700 border-violet-200/60',
};

// ── Pattern editor (create / edit) ───────────────────────────────────────────

function PatternEditor({ pattern, slots: initialSlots, onClose, showToast }: {
  pattern: Pattern | null;   // null = create new
  slots: ApprovalSlot[];
  onClose: () => void;
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(pattern?.name ?? '');
  const [description, setDescription] = useState(pattern?.description ?? '');
  const [activeSlotIds, setActiveSlotIds] = useState<Set<string>>(
    new Set(pattern?.slots.map(s => s.slot_id) ?? []),
  );
  // Local slots list — grows when user adds new slots via "+"
  const [localSlots, setLocalSlots] = useState<ApprovalSlot[]>(initialSlots);
  const [slotToDelete, setSlotToDelete] = useState<ApprovalSlot | null>(null);
  const [slotUsage, setSlotUsage] = useState<SlotUsage | null>(null);

  const isCreate = !pattern;

  const handleNewSlot = async (slotType: string, label: string) => {
    try {
      const res = await apiClient.post('/admin/approval-slots', { label_ja: label, slot_type: slotType });
      const newSlot: ApprovalSlot = res.data;
      // Add to local list + auto-activate in this pattern
      setLocalSlots(prev => [...prev, newSlot]);
      setActiveSlotIds(prev => new Set([...prev, newSlot.id]));
      // Invalidate global slots cache so other views see it too
      queryClient.invalidateQueries({ queryKey: ['admin', 'approval-slots'] });
    } catch (err: any) {
      showToast(`スロット作成失敗: ${err.message}`, 'error');
      throw err;
    }
  };

  const handleDeleteSlot = async (slot: ApprovalSlot) => {
    try {
      const res = await apiClient.get(`/admin/approval-slots/${slot.id}/usage`);
      setSlotUsage(res.data as SlotUsage);
      setSlotToDelete(slot);
    } catch (err: any) {
      showToast(`使用状況の取得失敗: ${err.message}`, 'error');
    }
  };

  const confirmDeleteSlot = async () => {
    if (!slotToDelete) return;
    try {
      await apiClient.delete(`/admin/approval-slots/${slotToDelete.id}`);
      setLocalSlots(prev => prev.filter(s => s.id !== slotToDelete.id));
      setActiveSlotIds(prev => { const next = new Set(prev); next.delete(slotToDelete.id); return next; });
      queryClient.invalidateQueries({ queryKey: ['admin', 'approval-slots'] });
      showToast('スロットを削除しました');
    } catch (err: any) {
      showToast(`削除失敗: ${err.message}`, 'error');
    } finally {
      setSlotToDelete(null);
      setSlotUsage(null);
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const body = { name: name.trim(), description: description.trim() || null, slot_ids: [...activeSlotIds] };
      if (isCreate) {
        await apiClient.post('/admin/approval-patterns', body);
      } else {
        await apiClient.put(`/admin/approval-patterns/${pattern.id}`, body);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'approval-patterns'] });
      showToast(isCreate ? 'パターンを作成しました' : 'パターンを更新しました');
      onClose();
    },
    onError: (err: any) => showToast(`失敗: ${err.message}`, 'error'),
  });

  const toggleSlot = (id: string) => {
    setActiveSlotIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const ringiSlots     = localSlots.filter(s => s.slot_type === 'RINGI');
  const settleSlots    = localSlots.filter(s => s.slot_type === 'SETTLEMENT');
  // 精算管理 is its own phase: acknowledge-only (確認), never approve, and it does
  // not hold up 精算承認済 / the accounting page.
  const settleMgrSlots = localSlots.filter(s => s.slot_type === 'SETTLE_MGR');
  const confirmSlots   = localSlots.filter(s => s.slot_type === 'CONFIRM');

  return (
    <>
      {slotToDelete && slotUsage && (
        <SlotDeleteConfirm
          usage={slotUsage}
          onConfirm={confirmDeleteSlot}
          onCancel={() => { setSlotToDelete(null); setSlotUsage(null); }}
        />
      )}

      {/* Centered glass modal — matches DepartmentsPanel's design.
          Portaled to body: without this, an ancestor .card/.glass using
          backdrop-filter becomes a containing block for `fixed`, trapping the
          modal inside the page's scroll instead of the viewport. */}
      {createPortal(
      <div className="fixed inset-0 z-modal flex items-center justify-center p-4">
        <div className="absolute inset-0 bg-warmgray-900/40 backdrop-blur-sm" onClick={onClose} />

        <div className="relative glass rounded-3xl w-full max-w-2xl max-h-[85vh] flex flex-col shadow-2xl animate-scale-in">

          {/* Header */}
          <div className="flex items-center justify-between px-6 py-4 border-b border-white/40 shrink-0">
            <div>
              <p className="text-base font-bold text-warmgray-800">
                {isCreate ? '新規パターン作成' : 'パターン編集'}
              </p>
              <p className="text-xs text-warmgray-400 mt-0.5">
                {isCreate ? 'スロットを選択してパターンを定義します' : 'スロット構成を変更できます'}
              </p>
            </div>
            <button
              onClick={onClose}
              className="w-8 h-8 rounded-full flex items-center justify-center text-warmgray-400 hover:text-warmgray-700 hover:bg-white/60 transition-colors text-lg leading-none"
            >
              ×
            </button>
          </div>

          {/* Scrollable body */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
            <div>
              <label className="label">パターン名 <span className="text-ringo-500">*</span></label>
              <input
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="例：稟議→精算（購入）"
                className="input"
              />
            </div>

            <div>
              <label className="label">説明（任意）</label>
              <input
                type="text"
                value={description}
                onChange={e => setDescription(e.target.value)}
                placeholder="このパターンの用途"
                className="input"
              />
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <label className="label mb-0">有効スロット（承認ポジション）</label>
                <span className="text-xs text-warmgray-400">{activeSlotIds.size} 件選択</span>
              </div>
              <SlotToggleGroup title="稟議フェーズ"  slotType="RINGI"      slots={ringiSlots}   active={activeSlotIds} onToggle={toggleSlot} onNewSlot={handleNewSlot} onDeleteSlot={handleDeleteSlot} />
              <SlotToggleGroup title="精算フェーズ"  slotType="SETTLEMENT" slots={settleSlots}  active={activeSlotIds} onToggle={toggleSlot} onNewSlot={handleNewSlot} onDeleteSlot={handleDeleteSlot} />
              <SlotToggleGroup title="精算管理フェーズ（確認のみ）" slotType="SETTLE_MGR" slots={settleMgrSlots} active={activeSlotIds} onToggle={toggleSlot} onNewSlot={handleNewSlot} onDeleteSlot={handleDeleteSlot} />
              <SlotToggleGroup title="確認フェーズ（確認のみ）"     slotType="CONFIRM"    slots={confirmSlots}   active={activeSlotIds} onToggle={toggleSlot} onNewSlot={handleNewSlot} onDeleteSlot={handleDeleteSlot} />
            </div>
          </div>

          {/* Footer */}
          <div className="px-6 py-4 border-t border-white/40 flex gap-2 shrink-0">
            <button
              disabled={!name.trim() || saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
              className="btn-primary flex-1"
            >
              {saveMutation.isPending ? '保存中...' : isCreate ? '作成する' : '変更を保存'}
            </button>
            <button onClick={onClose} className="btn-ghost text-warmgray-500 px-4">
              キャンセル
            </button>
          </div>
        </div>
      </div>,
      document.body,
      )}
    </>
  );
}

function SlotDeleteConfirm({ usage, onConfirm, onCancel }: {
  usage: SlotUsage;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const hasImpact = usage.user_assignments > 0 || usage.pattern_count > 0 || usage.condition_count > 0;
  return createPortal(
    <div className="fixed inset-0 z-dialog flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={onCancel} />
      <div className="relative glass rounded-2xl shadow-2xl w-full max-w-sm p-5 space-y-4 animate-scale-in">
        <p className="text-base font-bold text-warmgray-800">スロットを削除しますか？</p>
        <p className="text-sm text-warmgray-600">
          「<span className="font-semibold">{usage.label_ja}</span>」を完全に削除します。この操作は取り消せません。
        </p>
        {hasImpact && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-1 text-xs text-amber-800">
            <p className="font-bold">影響範囲：</p>
            {usage.user_assignments > 0 && <p>・ユーザースロット割り当て {usage.user_assignments} 件が削除されます</p>}
            {usage.pattern_count > 0    && <p>・パターンから除外されます（{usage.pattern_count} パターン）</p>}
            {usage.condition_count > 0  && <p>・条件設定 {usage.condition_count} 件が削除されます</p>}
          </div>
        )}
        <div className="flex gap-2 pt-1">
          <button onClick={onConfirm} className="flex-1 text-sm font-bold px-4 py-2 rounded-xl bg-red-500 text-white hover:bg-red-600 transition-colors">
            削除する
          </button>
          <button onClick={onCancel} className="btn-ghost text-warmgray-500">キャンセル</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function SlotToggleGroup({ title, slotType, slots, active, onToggle, onNewSlot, onDeleteSlot }: {
  title: string;
  slotType: string;
  slots: ApprovalSlot[];
  active: Set<string>;
  onToggle: (id: string) => void;
  onNewSlot: (slotType: string, label: string) => Promise<void>;
  onDeleteSlot: (slot: ApprovalSlot) => void;
}) {
  const canDelete = useAuth().isAdmin;   // slot delete is full-admin only
  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const submit = async () => {
    if (!newLabel.trim()) return;
    setSaving(true);
    try {
      await onNewSlot(slotType, newLabel.trim());
      setNewLabel('');
      setAdding(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <p className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">{title}</p>
      <div className="flex flex-wrap gap-2 items-center">
        {slots.map(s => {
          const on = active.has(s.id);
          const isSystem = SYSTEM_SLOT_CODES.has(s.slot_code);
          const hovered = hoveredId === s.id;
          return (
            <div
              key={s.id}
              className="relative inline-flex"
              onMouseEnter={() => setHoveredId(s.id)}
              onMouseLeave={() => setHoveredId(null)}
            >
              <button
                type="button"
                onClick={() => onToggle(s.id)}
                className={`text-xs font-semibold px-2.5 py-1 rounded-full border transition-all ${
                  on
                    ? SLOT_TYPE_COLOR[s.slot_type] + ' border opacity-100 shadow-sm'
                    : 'bg-warmgray-50 text-warmgray-400 border-warmgray-200 opacity-60'
                }`}
              >
                {on ? '✓ ' : ''}{s.label_ja}
              </button>
              {!isSystem && hovered && canDelete && (
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); onDeleteSlot(s); }}
                  title="スロットを削除"
                  className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center hover:bg-red-600 shadow-sm transition-colors leading-none"
                >
                  ×
                </button>
              )}
            </div>
          );
        })}

        {/* Inline add */}
        {adding ? (
          <div className="flex items-center gap-1">
            <input
              autoFocus
              type="text"
              value={newLabel}
              onChange={e => setNewLabel(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') { setAdding(false); setNewLabel(''); } }}
              placeholder="名前を入力"
              className="text-xs border border-warmgray-300 rounded-full px-2.5 py-1 outline-none focus:border-ringo-400 w-28"
            />
            <button
              type="button"
              disabled={!newLabel.trim() || saving}
              onClick={submit}
              className="text-xs font-bold text-ringo-600 hover:text-ringo-700 disabled:opacity-40"
            >
              {saving ? '…' : '追加'}
            </button>
            <button
              type="button"
              onClick={() => { setAdding(false); setNewLabel(''); }}
              className="text-xs text-warmgray-400 hover:text-warmgray-600"
            >
              ✕
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="text-xs font-bold px-2 py-0.5 rounded-full border border-dashed border-warmgray-300 text-warmgray-400 hover:border-ringo-400 hover:text-ringo-500 transition-colors"
          >
            +
          </button>
        )}
      </div>
    </div>
  );
}

// ── Main tab ──────────────────────────────────────────────────────────────────

export default function PatternsTab({ showToast }: {
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const queryClient = useQueryClient();
  const [editingPattern, setEditingPattern] = useState<Pattern | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [activeSection, setActiveSection] = useState<'assignments' | 'conditions'>('assignments');
  const [pendingAssignments, setPendingAssignments] = useState<TemplatePattern[] | null>(null);
  const [pendingConditions, setPendingConditions] = useState<Condition[] | null>(null);

  const { data: patterns = [] } = useQuery<Pattern[]>({
    queryKey: ['admin', 'approval-patterns'],
    queryFn: async () => (await apiClient.get('/admin/approval-patterns')).data,
    staleTime: 5 * 60_000,
  });

  const { data: templates = [] } = useQuery<Template[]>({
    queryKey: ['admin', 'templates'],
    queryFn: async () => (await apiClient.get('/admin/templates')).data,
    staleTime: 10 * 60_000,
  });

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

  const { data: departments = [] } = useQuery<Department[]>({
    queryKey: ['admin', 'departments'],
    queryFn: async () => (await apiClient.get('/admin/departments')).data,
    staleTime: 10 * 60_000,
  });

  // Role conditions must offer the roles that actually exist, in org order. ADMIN is excluded:
  // it is a capability flag, not a rank, and a route rule keyed on it means nothing.
  const { data: roles = [] } = useAssignableRoles();

  const { data: users = [] } = useQuery<User[]>({
    queryKey: ['admin', 'users'],
    queryFn: async () => (await apiClient.get('/admin/users')).data,
    staleTime: 5 * 60_000,
  });

  const { data: templatePatterns = [], isLoading: tpLoading } = useQuery<TemplatePattern[]>({
    queryKey: ['admin', 'template-patterns', selectedTemplateId],
    queryFn: async () => (await apiClient.get(`/admin/templates/${selectedTemplateId}/patterns`)).data,
    enabled: !!selectedTemplateId,
    staleTime: 60_000,
  });

  const { data: conditions = [], isLoading: condLoading } = useQuery<Condition[]>({
    queryKey: ['admin', 'template-conditions', selectedTemplateId],
    queryFn: async () => (await apiClient.get(`/admin/templates/${selectedTemplateId}/conditions`)).data,
    enabled: !!selectedTemplateId,
    staleTime: 60_000,
  });

  // Number fields an AMOUNT rule can read, so the editor can say WHAT it compares against.
  const { data: amountFields = [] } = useQuery<AmountField[]>({
    queryKey: ['admin', 'template-amount-fields', selectedTemplateId],
    queryFn: async () => (await apiClient.get(`/admin/templates/${selectedTemplateId}/amount-fields`)).data,
    enabled: !!selectedTemplateId,
    staleTime: 60_000,
  });

  const effectiveAssignments = pendingAssignments ?? templatePatterns;
  const effectiveConditions  = pendingConditions  ?? conditions;

  const saveAssignmentsMutation = useMutation({
    mutationFn: async () => (await apiClient.put(`/admin/templates/${selectedTemplateId}/patterns`, {
      patterns: effectiveAssignments.map(({ pattern_id, is_default, priority }) => ({
        pattern_id, is_default, priority,
      })),
    })).data as { message: string; warning?: string },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'template-patterns', selectedTemplateId] });
      setPendingAssignments(null);
      showToast('パターン割り当てを保存しました');
      // Out-of-phase slots were kept but won't run for this form — flag it.
      if (data?.warning) showToast(data.warning, 'error');
    },
    onError: (err: any) => showToast(`保存失敗: ${err.message}`, 'error'),
  });

  const saveConditionsMutation = useMutation({
    mutationFn: async () => {
      await apiClient.put(`/admin/templates/${selectedTemplateId}/conditions`, {
        conditions: effectiveConditions.map((c) => ({
          // '' from the "all routes" option must go over the wire as null.
          pattern_id:        c.pattern_id || null,
          user_id:           c.user_id ?? null,
          condition_type:    c.condition_type,
          condition_value:   c.condition_value,
          // The single dropdown encodes either a slot uuid or `skip:<PHASE>`; split it here so
          // the server always receives exactly one of the two (its CHECK enforces that).
          stop_at_slot_id:   c.skip_phase ? null : c.stop_at_slot_id,
          skip_phase:        c.skip_phase ?? null,
          amount_field_name: c.condition_type.startsWith('AMOUNT') ? (c.amount_field_name ?? null) : null,
          // A DEPT rule already names its departments; a scope on top would be a second copy of
          // the same fact that could contradict it. The server drops it there too.
          dept_scope:        c.condition_type.startsWith('DEPT') ? null : (c.dept_scope || null),
        })),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'template-conditions', selectedTemplateId] });
      setPendingConditions(null);
      showToast('条件を保存しました');
    },
    onError: (err: any) => showToast(`保存失敗: ${err.message}`, 'error'),
  });

  const openCreate = () => { setEditingPattern(null); setEditorOpen(true); };
  const openEdit   = (p: Pattern) => { setEditingPattern(p); setEditorOpen(true); };
  const closeEditor = () => setEditorOpen(false);

  const templateOptions = [
    { value: '', label: '─ フォームを選択 ─' },
    ...templates.map(t => ({ value: t.id, label: t.title_ja })),
  ];

  return (
    <div className="space-y-5">
      {/* Pattern editor modal */}
      {editorOpen && (
        <PatternEditor
          pattern={editingPattern as Pattern | null}
          slots={slots}
          onClose={closeEditor}
          showToast={showToast}
        />
      )}

      {/* Pattern catalog */}
      <div className="card space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="section-title">承認パターン一覧</p>
            <p className="text-xs text-warmgray-500 mt-0.5">パターン = 承認ポジションの組み合わせ。フォームごとに割り当てます。</p>
          </div>
          <button onClick={openCreate} className="btn-primary text-sm shrink-0">
            + 新規パターン
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {patterns.filter(p => p.is_active).map(p => (
            <div key={p.id} className="rounded-xl border border-warmgray-100 bg-white/40 p-3 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-warmgray-800 truncate">{p.name}</p>
                  {p.description && <p className="text-xs text-warmgray-500 mt-0.5 line-clamp-2">{p.description}</p>}
                </div>
                <button
                  onClick={() => openEdit(p)}
                  className="text-xs text-warmgray-400 hover:text-ringo-500 shrink-0 border border-warmgray-200 rounded-lg px-2 py-0.5 transition-colors"
                >
                  編集
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {p.slots.length === 0 ? (
                  <span className="text-[10px] text-warmgray-400">スロットなし</span>
                ) : (
                  p.slots.map(s => (
                    <span
                      key={s.slot_id}
                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${SLOT_TYPE_COLOR[s.slot_type] ?? 'bg-warmgray-50 text-warmgray-500 border-warmgray-200'}`}
                    >
                      {s.label_ja}
                    </span>
                  ))
                )}
              </div>
              <p className="text-[10px] text-warmgray-400">{p.slots.length} スロット有効</p>
            </div>
          ))}
        </div>
      </div>


      {/* 振込予定日の入力スロット — a property of the SLOT, not of a pattern, which
          is why it sits in its own card rather than inside the pattern editor. Ticking
          it here applies to every form and every applicant whose route includes that
          slot; there is nothing to set per form. */}
      <PaymentEntryCard slots={slots} showToast={showToast} />

      {/* Template-level settings */}
      <div className="card space-y-4">
        <div>
          <p className="section-title">フォーム設定</p>
          <p className="text-xs text-warmgray-500 mt-0.5">フォームにパターンを割り当て、条件を設定します。</p>
        </div>

        <div className="max-w-sm">
          <label className="label">フォームを選択</label>
          <CustomSelect
            options={templateOptions}
            value={selectedTemplateId}
            onChange={(v) => { setSelectedTemplateId(v); setPendingAssignments(null); setPendingConditions(null); }}
          />
        </div>

        {selectedTemplateId ? (
          <>
            <div className="flex gap-2 border-b border-warmgray-100">
              {(['assignments', 'conditions'] as const).map(s => (
                <button
                  key={s}
                  onClick={() => setActiveSection(s)}
                  className={`text-sm font-semibold pb-2 px-1 border-b-2 transition-colors ${
                    activeSection === s
                      ? 'border-warmgray-800 text-warmgray-800'
                      : 'border-transparent text-warmgray-400 hover:text-warmgray-600'
                  }`}
                >
                  {s === 'assignments' ? 'パターン割り当て' : '条件設定'}
                  {/* Whether a form shortens anybody's route is worth knowing without opening
                      the tab — an unexpected condition is exactly what you go looking for when
                      an approver says they never received something. */}
                  {s === 'conditions' && effectiveConditions.length > 0 && (
                    <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-mustard-100 text-mustard-700">
                      {effectiveConditions.length}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {activeSection === 'assignments' && (
              <AssignmentsSection
                patterns={patterns}
                assignments={effectiveAssignments}
                onChange={setPendingAssignments}
                loading={tpLoading}
                dirty={pendingAssignments !== null}
                onSave={() => saveAssignmentsMutation.mutate()}
                saving={saveAssignmentsMutation.isPending}
              />
            )}
            {activeSection === 'conditions' && (
              <ConditionsSection
                conditions={effectiveConditions}
                roles={roles}
                patterns={patterns}
                templatePatterns={effectiveAssignments}
                amountFields={amountFields}
                slots={slots}
                departments={departments}
                onChange={setPendingConditions}
                loading={condLoading}
                dirty={pendingConditions !== null}
                onSave={() => saveConditionsMutation.mutate()}
                saving={saveConditionsMutation.isPending}
              />
            )}
          </>
        ) : (
          <div className="text-center py-10 text-warmgray-400 text-sm">フォームを選択してください</div>
        )}
      </div>

      {/* Approver replacement — retirement / transfer handling */}
      <ReplaceApproverSection users={users.filter(u => u.is_active)} showToast={showToast} />
    </div>
  );
}

// ── Approver replacement section ──────────────────────────────────────────────

interface ReplaceImpact { slot_count: number; pending_step_count: number }

function ReplaceApproverSection({ users, showToast }: {
  users: User[];
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const queryClient = useQueryClient();
  const [fromUserId, setFromUserId] = useState('');
  const [toUserId, setToUserId] = useState('__null__');
  const [impact, setImpact] = useState<ReplaceImpact | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(false);

  const fromUser = users.find(u => u.id === fromUserId);
  const toUser   = toUserId === '__null__' ? null : users.find(u => u.id === toUserId);
  const isNull   = toUserId === '__null__';

  const userOptions = users.map(u => ({ value: u.id, label: `${u.full_name}${u.department_name ? ` (${u.department_name})` : ''}` }));
  const toOptions = [{ value: '__null__', label: '─ 空き（スキップ）にする ─' }, ...userOptions];

  // Dry-run: fetch impact counts whenever the source user changes.
  const loadImpact = async (uid: string) => {
    setImpact(null);
    if (!uid) return;
    try {
      const res = await apiClient.post('/admin/approval-slots/replace-approver', { from_user_id: uid, to_user_id: null, dry_run: true });
      setImpact(res.data as ReplaceImpact);
    } catch { /* preview is best-effort; execute still guards */ }
  };

  const execute = async () => {
    if (!fromUserId) return;
    setLoading(true);
    try {
      const res = await apiClient.post('/admin/approval-slots/replace-approver', {
        from_user_id: fromUserId,
        to_user_id:   isNull ? null : toUserId,
      });
      // Chain previews for affected applicants changed — drop cached user-slot queries.
      queryClient.invalidateQueries({ queryKey: ['admin', 'user-slots'] });
      showToast(`${res.data.updated_count} 件のスロットを置き換えました`);
      setConfirming(false);
      setFromUserId('');
      setToUserId('__null__');
      setImpact(null);
    } catch (e: any) {
      showToast(`置き換え失敗: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="card space-y-5">
      <div>
        <p className="section-title">承認者一括置き換え</p>
        <p className="text-xs text-warmgray-500 mt-0.5">
          退職・異動時に、ある承認者が担当するすべてのユーザースロットを一括で別の人に変更します。
          空きを選ぶとそのスロットはスキップされます。
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="label">置き換え元（退職者・異動者）</label>
          <CustomSelect
            options={[{ value: '', label: '─ 選択 ─' }, ...userOptions]}
            value={fromUserId}
            onChange={v => { setFromUserId(v); void loadImpact(v); }}
          />
        </div>
        <div>
          <label className="label">置き換え先（後任者）</label>
          <CustomSelect
            options={toOptions.filter(o => o.value !== fromUserId)}
            value={toUserId}
            onChange={setToUserId}
          />
        </div>
      </div>

      {fromUserId && impact && (
        <div className="rounded-xl border border-warmgray-200 bg-white/50 p-3 text-xs space-y-1.5">
          <p className="text-warmgray-700">
            <span className="font-bold">{impact.slot_count}</span> 件のスロットが変更されます（今後の申請に反映）。
          </p>
          {impact.pending_step_count > 0 && (
            <p className="text-amber-700">
              ⚠️ 現在承認待ちの <span className="font-bold">{impact.pending_step_count}</span> 件は変更されません（進行中の承認は元の承認者のまま）。
            </p>
          )}
          {impact.slot_count === 0 && (
            <p className="text-warmgray-400">このユーザーは承認者として割り当てられていません。</p>
          )}
        </div>
      )}

      <button
        disabled={!fromUserId || !impact || impact.slot_count === 0}
        onClick={() => setConfirming(true)}
        className="btn-primary"
      >
        一括置き換え
      </button>

      {confirming && fromUser && createPortal(
        <div className="fixed inset-0 z-dialog flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={() => !loading && setConfirming(false)} />
          <div className="relative glass rounded-2xl shadow-2xl w-full max-w-md p-5 space-y-4 animate-scale-in">
            <p className="text-base font-bold text-warmgray-800">承認者を置き換えますか？</p>
            <div className={`rounded-xl border p-3 text-sm ${isNull ? 'border-amber-200 bg-amber-50/60 text-amber-800' : 'border-teal-200 bg-teal-50/60 text-teal-800'}`}>
              {isNull
                ? <><span className="font-semibold">{fromUser.full_name}</span> が担当する全スロットを「未設定（スキップ）」にします。</>
                : <><span className="font-semibold">{fromUser.full_name}</span> → <span className="font-semibold">{toUser?.full_name}</span> に全スロットを置き換えます。</>}
            </div>
            <ul className="text-xs text-warmgray-600 space-y-1 list-disc pl-4">
              <li><span className="font-bold text-warmgray-800">{impact?.slot_count ?? 0}</span> 件のスロットが変更され、今後の申請に反映されます。</li>
              {(impact?.pending_step_count ?? 0) > 0 && (
                <li className="text-amber-700">現在承認待ちの <span className="font-bold">{impact!.pending_step_count}</span> 件は変更されません。進行中の承認は個別に対応してください。</li>
              )}
              <li>この操作は元に戻せません。</li>
            </ul>
            <div className="flex gap-2 pt-1">
              <button onClick={execute} disabled={loading} className="btn-primary flex-1">
                {loading ? '処理中...' : '置き換える'}
              </button>
              <button onClick={() => setConfirming(false)} disabled={loading} className="btn-ghost text-warmgray-500">
                キャンセル
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

// ── Assignments section ───────────────────────────────────────────────────────

function AssignmentsSection({ patterns, assignments, onChange, loading, dirty, onSave, saving }: {
  patterns: Pattern[];
  assignments: TemplatePattern[];
  onChange: (a: TemplatePattern[]) => void;
  loading: boolean;
  dirty: boolean;
  onSave: () => void;
  saving: boolean;
}) {
  if (loading) return <div className="text-center text-warmgray-400 text-sm py-6">読み込み中...</div>;

  const assignedIds = new Set(assignments.map(a => a.pattern_id));
  const defaultId   = assignments.find(a => a.is_default)?.pattern_id;

  const toggle = (p: Pattern) => {
    if (assignedIds.has(p.id)) {
      const next = assignments.filter(a => a.pattern_id !== p.id);
      if (p.id === defaultId && next.length > 0) next[0] = { ...next[0], is_default: true };
      onChange(next);
    } else {
      onChange([...assignments, { pattern_id: p.id, pattern_name: p.name, is_default: assignments.length === 0, priority: assignments.length }]);
    }
  };

  const setDefault = (patternId: string) => {
    onChange(assignments.map(a => ({ ...a, is_default: a.pattern_id === patternId })));
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-warmgray-500">チェックでパターンを有効化。デフォルトは申請時に最初に選択されるパターンです。</p>
      <div className="space-y-2">
        {patterns.filter(p => p.is_active).map(p => {
          const assigned  = assignedIds.has(p.id);
          const isDefault = p.id === defaultId;
          return (
            <div
              key={p.id}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-xl border transition-colors ${
                assigned ? 'border-ringo-200 bg-ringo-50/30' : 'border-warmgray-100 bg-white/30'
              }`}
            >
              <input type="checkbox" checked={assigned} onChange={() => toggle(p)} className="w-4 h-4 accent-ringo-500" />
              <p className="flex-1 text-sm font-semibold text-warmgray-800">{p.name}</p>
              {assigned && (
                <button
                  onClick={() => setDefault(p.id)}
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full border transition-colors ${
                    isDefault
                      ? 'bg-ringo-500 text-white border-ringo-500'
                      : 'bg-white text-warmgray-500 border-warmgray-200 hover:border-ringo-300'
                  }`}
                >
                  {isDefault ? 'デフォルト ✓' : 'デフォルトに設定'}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex justify-end gap-2 pt-1">
        {dirty && <span className="text-xs text-amber-600 self-center">未保存</span>}
        <button disabled={saving} onClick={onSave} className="btn-primary">
          {saving ? '保存中...' : '保存'}
        </button>
      </div>
    </div>
  );
}

// ── Conditions section ────────────────────────────────────────────────────────

// Multi-select pill toggle for roles - stores comma-separated role codes in condition_value.
// Roles come from the DB (useRoles), not a hardcoded map: an admin can add a role, and a role
// they cannot select is a rule they cannot write.
function RoleMultiSelect({ value, onChange, roles }: {
  value: string;
  onChange: (v: string) => void;
  roles: RoleEntry[];
}) {
  const selected = new Set(value ? value.split(',').map(s => s.trim()).filter(Boolean) : []);
  const toggle = (role: string) => {
    const next = new Set(selected);
    next.has(role) ? next.delete(role) : next.add(role);
    onChange([...next].join(','));
  };
  return (
    <div className="flex flex-wrap gap-1.5 pt-1">
      {roles.map(role => {
        const on = selected.has(role.code);
        return (
          <button
            key={role.code}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(role.code)}
            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border transition-colors ${
              on
                ? 'bg-ringo-500 text-white border-ringo-500'
                : 'bg-white text-warmgray-500 border-warmgray-200 hover:border-ringo-300'
            }`}
          >
            {role.label_ja}
          </button>
        );
      })}
      {roles.length === 0 && (
        <span className="text-[10px] text-warmgray-400">役職を読み込み中...</span>
      )}
    </div>
  );
}

function DeptMultiSelect({ value, onChange, departments }: {
  value: string;
  onChange: (v: string) => void;
  departments: Department[];
}) {
  const selected = new Set(value ? value.split(',').map(s => s.trim()).filter(Boolean) : []);
  const toggle = (id: string) => {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    onChange([...next].join(','));
  };
  return (
    <div className="flex flex-wrap gap-1.5 pt-1">
      {departments.map(dept => {
        const on = selected.has(dept.id);
        return (
          <button
            key={dept.id}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(dept.id)}
            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border transition-colors ${
              on
                ? 'bg-teal-500 text-white border-teal-500'
                : 'bg-white text-warmgray-500 border-warmgray-200 hover:border-teal-300'
            }`}
          >
            {dept.name}
          </button>
        );
      })}
      {departments.length === 0 && (
        <span className="text-[10px] text-warmgray-400">部署を読み込み中...</span>
      )}
    </div>
  );
}


/**
 * 「振込予定日・金額調整を入力する承認者」を選ぶカード。
 *
 * SETTLEMENT slots only: buildChain ignores the flag anywhere else, so offering it on
 * a 稟議 or 確認必須 slot would let an admin switch on something that does nothing.
 * The server refuses those too (422) — this just never asks.
 *
 * Not a per-pattern setting and not a per-user one: you mark the POSITION, and whoever
 * fills it for a given applicant inherits the job. That is what survives someone
 * leaving — reassign the slot in ユーザー管理 and the obligation follows.
 */
function PaymentEntryCard({ slots, showToast }: {
  slots: ApprovalSlot[];
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const queryClient = useQueryClient();
  const settleSlots = slots.filter(s => s.slot_type === 'SETTLEMENT');

  const toggle = useMutation({
    mutationFn: async ({ id, on }: { id: string; on: boolean }) =>
      (await apiClient.patch(`/admin/approval-slots/${id}/payment-entry`, { payment_entry: on })).data,
    onSuccess: (_d, v) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'approval-slots'] });
      showToast(v.on ? '振込予定日の入力スロットに設定しました' : '設定を解除しました');
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      showToast(`設定の更新に失敗しました: ${msg ?? ''}`, 'error');
    },
  });

  const enabled = settleSlots.filter(s => s.payment_entry);

  return (
    <div className="card space-y-3">
      <div>
        <p className="section-title">振込予定日・金額調整の入力</p>
        <p className="text-xs text-warmgray-500 mt-0.5">
          選んだ精算スロットの承認者が、承認するときに振込予定日を入力します（必須）。金額調整もここでできます（任意）。
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {settleSlots.map(s => {
          const on = s.payment_entry === true;
          return (
            <button
              key={s.id}
              type="button"
              disabled={toggle.isPending}
              onClick={() => toggle.mutate({ id: s.id, on: !on })}
              className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition-all disabled:opacity-50 ${
                on
                  ? 'bg-teal-100 text-teal-800 border-teal-300 shadow-sm'
                  : 'bg-warmgray-50 text-warmgray-400 border-warmgray-200 hover:bg-white'
              }`}
            >
              {on ? '✓ ' : ''}{s.label_ja}
            </button>
          );
        })}
      </div>

      {enabled.length === 0 && (
        <p className="text-[11px] text-warmgray-400">
          未設定です。このままでも振込予定日は精算管理画面で入力できます。
        </p>
      )}
      {enabled.length > 1 && (
        /* Not an error — just pointless. Both steps would demand a date and the later
           one would overwrite the earlier. Said rather than enforced: a hard rule would
           have to hold across every pattern, which the schema cannot express. */
        <p className="text-[11px] text-mustard-700">
          設定が{enabled.length}件あります。後の承認者の入力で上書きされるため、通常は1つで十分です。
        </p>
      )}
      <p className="text-[11px] text-warmgray-400">
        変更はこれから作成される申請に適用されます。進行中の申請は、提出時の設定のまま進みます。
      </p>
    </div>
  );
}

/** Phase → colour + heading. The cut-off applies per phase, so the phase is what matters most
 *  when picking a stop slot: 承認5 and 精算5 read almost identically in a flat 18-item list. */
const PHASE_META: Record<string, { tone: OptionTone; label: string }> = {
  RINGI:      { tone: 'ringo',   label: '承認（稟議）' },
  SETTLEMENT: { tone: 'mustard', label: '精算' },
  SETTLE_MGR: { tone: 'indigo',  label: '精算管理（確認のみ）' },
  CONFIRM:    { tone: 'emerald', label: '確認必須（確認のみ）' },
};
const PHASE_ORDER = ['RINGI', 'SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'];

/** One dropdown holds both "stop at this slot" (a uuid) and "skip this phase" (this prefix). */
const SKIP_PREFIX = 'skip:';

/**
 * Switching condition type must CLEAR condition_value when the family changes, because the
 * three families store incompatible things in it: a number, department ids, role codes.
 *
 * Without this the old value survives and the multi-selects, which build their next value from
 * the current CSV, carry it forever — a 10000 threshold became a phantom "role" sitting
 * alongside the real ones. Going the other way is worse: role codes left in the value make
 * parseFloat return NaN, so an amount comparison is false for every applicant and the rule
 * silently never fires.
 *
 * Switching WITHIN a family (含まれる ↔ 含まれない, < ↔ ≥) keeps the value — that is a normal
 * edit, not a change of meaning.
 */
function changeConditionType(c: Condition, next: string): Partial<Condition> {
  if (conditionTypeDef(c.condition_type).family === conditionTypeDef(next).family) {
    return { condition_type: next };
  }
  return {
    condition_type: next,
    // condition_value is NOT NULL in the DB, and an unconditional type never uses it.
    condition_value: conditionTypeDef(next).family === 'NONE' ? '1' : '',
    // Only meaningful for AMOUNT rules; leaving it set on a dept/role rule is dead data.
    amount_field_name: null,
    // A DEPT rule carries its own departments, so a scope there is dead data too.
    dept_scope: conditionTypeDef(next).family === 'DEPT' ? null : (c.dept_scope ?? null),
  };
}

interface AmountField { phase: string; name: string; label: string | null; is_amount_field: boolean }

/** Renders a described rule. One place, so the editor and the overview always agree. */
function Sentence({ segs }: { segs: Seg[] }) {
  return (
    <>
      {segs.map((g, i) => g.b
        ? <span key={i} className="font-semibold text-warmgray-700">{g.t}</span>
        : <span key={i}>{g.t}</span>)}
    </>
  );
}

function ConditionsSection({ conditions, roles, patterns, templatePatterns, amountFields, slots, departments, onChange, loading, dirty, onSave, saving }: {
  conditions: Condition[];
  roles: RoleEntry[];
  patterns: Pattern[];
  templatePatterns: TemplatePattern[];
  amountFields: AmountField[];
  slots: ApprovalSlot[];
  departments: Department[];
  onChange: (c: Condition[]) => void;
  loading: boolean;
  dirty: boolean;
  onSave: () => void;
  saving: boolean;
}) {
  if (loading) return <div className="text-center text-warmgray-400 text-sm py-6">読み込み中...</div>;

  // The form already declares its routes, so asking again is re-entering known information —
  // and a rule pinned to the wrong pattern silently did nothing. Only worth asking when the
  // form actually runs more than one route; otherwise every rule applies to all of them.
  const multiRoute = templatePatterns.length > 1;
  const patternOptions = [
    { value: '', label: 'すべてのルート', tone: 'warm' as OptionTone },
    ...templatePatterns.map(tp => ({ value: tp.pattern_id, label: tp.pattern_name, tone: 'ringo' as OptionTone })),
  ];

  // Grouped + colour-coded by phase, in route order. Each phase leads with a
  // "skip the whole phase" entry — stopping AT a slot always keeps that approver, so
  // 「この段階は不要」 was previously impossible to express.
  const slotOptions = PHASE_ORDER.flatMap(phase => {
    const inPhase = slots
      .filter(s => s.slot_type === phase)
      .sort((a, b) => a.sort_order - b.sort_order);
    if (inPhase.length === 0) return [];
    const group = PHASE_META[phase]?.label ?? phase;
    const tone  = PHASE_META[phase]?.tone;
    return [
      { value: `${SKIP_PREFIX}${phase}`, label: 'この段階をすべてスキップ（承認なし）', tone, group },
      ...inPhase.map(s => ({ value: s.id, label: s.label_ja, tone, group })),
    ];
  });

  // Straight off the registry — a new condition type appears here by existing.
  const typeOptions = Object.entries(CONDITION_TYPES).map(([value, def]) => ({
    value, label: def.label, group: def.group, tone: def.tone,
  }));

  // A rule's target is one dropdown value: a slot uuid, or `skip:<PHASE>`.
  const targetValue = (c: Condition): string =>
    c.skip_phase ? `${SKIP_PREFIX}${c.skip_phase}` : (c.stop_at_slot_id ?? '');
  const setTarget = (idx: number, v: string) =>
    update(idx, v.startsWith(SKIP_PREFIX)
      ? { skip_phase: v.slice(SKIP_PREFIX.length), stop_at_slot_id: null }
      : { skip_phase: null, stop_at_slot_id: v });

  const add = () => {
    onChange([...conditions, {
      pattern_id:      '',          // '' → null server-side = every route this form uses
      user_id:         null,
      condition_type:  'AMOUNT_LT',
      condition_value: '',
      stop_at_slot_id: slots.find(s => s.slot_type === 'RINGI')?.id ?? null,
      skip_phase:      null,
      amount_field_name: null,
      dept_scope:      null,
    }]);
  };

  /* Cutting 承認4 AND 精算4 for the same criterion takes two rules — one per phase. Retyping
     the criterion is where they drift apart (edit the threshold in one, forget the other, and
     the route silently splits), so copying is offered instead of retyping. */
  const duplicate = (idx: number) => {
    const copy = { ...conditions[idx] };
    delete copy.id;                                   // a copy is a new row, not the same one
    // Point the copy at the OTHER approval phase when there is an obvious counterpart, since
    // that is the reason to duplicate at all.
    const s = copy.stop_at_slot_id ? slots.find(x => x.id === copy.stop_at_slot_id) : undefined;
    if (s) {
      const other = s.slot_type === 'RINGI' ? 'SETTLEMENT' : s.slot_type === 'SETTLEMENT' ? 'RINGI' : null;
      const twin  = other && slots
        .filter(x => x.slot_type === other)
        .sort((a, b) => a.sort_order - b.sort_order)[positionInPhase(slots, s)];
      if (twin) copy.stop_at_slot_id = twin.id;
    }
    onChange([...conditions.slice(0, idx + 1), copy, ...conditions.slice(idx + 1)]);
  };

  const update = (idx: number, patch: Partial<Condition>) => {
    onChange(conditions.map((c, i) => i === idx ? { ...c, ...patch } : c));
  };

  // The declared amount_field per phase — the default an AMOUNT rule reads.
  const defaultAmountField = (phase: string) =>
    amountFields.find(f => f.phase === phase && f.is_amount_field);

  // Slots actually activated by the routes THIS form uses. A rule pointing anywhere else can
  // never fire, which is invisible unless the editor says so.
  const activeSlotIds = new Set(
    templatePatterns.flatMap(tp =>
      (patterns.find(p => p.id === tp.pattern_id)?.slots ?? []).map(s => s.slot_id)),
  );
  const slotInAnyPattern = (id: string) => activeSlotIds.size === 0 || activeSlotIds.has(id);

  /* Everything the shared describer needs to turn ids into names. Built once, passed to both
     the editor rows and the read-only overview so the two can never word a rule differently. */
  const ctx: ConditionCtx = {
    deptName:   (id) => departments.find(d => d.id === id)?.name ?? id,
    roleName:   (code) => roles.find(r => r.code === code)?.label_ja ?? code,
    slot:       (id) => {
      const s = slots.find(x => x.id === id);
      return s ? { label: s.label_ja, phase: s.slot_type } : undefined;
    },
    phaseLabel: (phase) => PHASE_META[phase]?.label ?? phase,
    amountFieldLabel: (c, phase) => {
      if (c.amount_field_name) {
        const f = amountFields.find(x => x.phase === phase && x.name === c.amount_field_name);
        return f?.label ?? c.amount_field_name;
      }
      const auto = defaultAmountField(phase);
      return auto ? (auto.label ?? auto.name) : null;
    },
  };

  const warningsFor = (c: Condition) => conditionWarnings(c, {
    slotInAnyPattern,
    hasAmountSource: !!c.amount_field_name || !!defaultAmountField(targetPhase(c, ctx)),
  });

  return (
    <div className="space-y-3">
      <p className="text-xs text-warmgray-500">
        条件に一致した場合、指定スロットで<strong>その段階だけ</strong>を打ち切ります（そのスロットまで承認し、
        同じ段階の以降をスキップ）。段階ごとに別々の条件を設定できます（例：稟議は承認4まで、精算は精算4まで）。
        精算管理・確認必須は他の段階の条件では省略されません。
      </p>

      {/* ── 適用中の条件 ────────────────────────────────────────────────────────
          The editor shows a rule as a row of dropdowns; that answers "what did I pick",
          never "what does this form actually do". This block answers the second question:
          every rule as one sentence, grouped by the phase it shortens, with the rules that
          can never fire called out instead of sitting there looking configured. */}
      {conditions.length > 0 && (
        <div className="rounded-xl border border-warmgray-200 bg-warmgray-50/60 p-3 space-y-2">
          <p className="text-xs font-bold text-warmgray-700">
            適用中の条件（{conditions.length}件）
          </p>
          <ol className="space-y-1.5">
            {conditions.map((c, idx) => {
              const warns = warningsFor(c);
              const phase = targetPhase(c, ctx);
              const meta  = PHASE_META[phase];
              return (
                <li key={idx} className="flex items-start gap-2 text-[11px] leading-relaxed">
                  <span className="text-warmgray-400 shrink-0 tabular-nums">{idx + 1}.</span>
                  <span
                    className={`shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-bold border ${
                      SLOT_TYPE_COLOR[phase] ?? 'bg-warmgray-100 text-warmgray-600 border-warmgray-200'}`}
                  >
                    {meta?.label ?? phase}
                  </span>
                  <span className="text-warmgray-500 min-w-0">
                    <Sentence segs={describeCondition(c, ctx)} />
                    {c.user_id && (
                      <span className="ml-1 text-ringo-600">（{c.user_name ?? 'この申請者'}のみ）</span>
                    )}
                    {c.pattern_id && (
                      <span className="ml-1 text-warmgray-400">［{c.pattern_name ?? 'ルート指定あり'}］</span>
                    )}
                    {warns.length > 0 && (
                      <span className="block text-amber-700 mt-0.5">⚠ {warns.join(' ')}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="text-[10px] text-warmgray-400">
            どの条件にも一致しない申請者はルート全体を通ります。同じ段階に複数一致した場合は、
            承認者が最も多く残る条件が採用されます。
          </p>
        </div>
      )}

      {conditions.length === 0 && (
        <div className="text-center text-warmgray-400 text-sm py-6">条件が設定されていません</div>
      )}
      {conditions.map((c, idx) => {
        const def   = conditionTypeDef(c.condition_type);
        const phase = targetPhase(c, ctx);
        const warns = warningsFor(c);
        return (
        <div key={idx} className="rounded-xl border border-warmgray-100 bg-white/40 p-3 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-warmgray-600">条件 {idx + 1}</span>
            <div className="flex items-center gap-3">
              <button onClick={() => duplicate(idx)} className="text-warmgray-400 hover:text-teal-600 text-xs"
                      title="同じ条件をもう一段階（稟議↔精算）にも適用する">複製</button>
              <button onClick={() => onChange(conditions.filter((_, i) => i !== idx))} className="text-warmgray-400 hover:text-ringo-500 text-xs">削除</button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {/* Only asked when the form runs more than one route — otherwise inferred. */}
            {multiRoute && (
              <div className="col-span-2">
                <label className="label">対象ルート</label>
                <CustomSelect options={patternOptions} value={c.pattern_id ?? ''} onChange={v => update(idx, { pattern_id: v })} />
              </div>
            )}
            <div>
              <label className="label">条件タイプ</label>
              <CustomSelect
                options={typeOptions}
                value={c.condition_type}
                onChange={v => update(idx, changeConditionType(c, v))}
              />
            </div>
            {def.family !== 'NONE' && (
            <div className={def.family === 'AMOUNT' ? '' : 'col-span-2'}>
              <label className="label">値</label>
              {/* The editor follows the registry's family, so a new type gets the right one
                  automatically and an unknown type stays editable as raw text. */}
              {def.family === 'ROLE' ? (
                <RoleMultiSelect value={c.condition_value} onChange={v => update(idx, { condition_value: v })} roles={roles} />
              ) : def.family === 'DEPT' ? (
                <DeptMultiSelect value={c.condition_value} onChange={v => update(idx, { condition_value: v })} departments={departments} />
              ) : def.family === 'AMOUNT' ? (
                /* Same comma-formatted ¥ input as the forms themselves — a threshold typed as
                   10000 is easy to misread as 1,000 or 100,000. */
                <MoneyInput
                  value={c.condition_value}
                  onChange={v => update(idx, { condition_value: v === '' ? '' : String(v) })}
                  placeholder="10,000"
                />
              ) : (
                <input
                  className="input"
                  value={c.condition_value}
                  onChange={e => update(idx, { condition_value: e.target.value })}
                />
              )}
            </div>
            )}

            {/* WHAT the amount is compared against. An AMOUNT rule silently reads one field,
                and a threshold cannot be checked without knowing which. */}
            {def.family === 'AMOUNT' && (
              <div className="col-span-2">
                <label className="label">比較する項目</label>
                <CustomSelect
                  options={[
                    {
                      value: '',
                      label: defaultAmountField(phase)
                        ? `自動：${ctx.amountFieldLabel({ ...c, amount_field_name: null }, phase)}（金額項目）`
                        : '自動（このフォームに金額項目が未設定）',
                      tone: 'warm' as OptionTone,
                    },
                    ...amountFields
                      .filter(f => f.phase === phase)
                      .map(f => ({ value: f.name, label: f.label ?? f.name, tone: 'mustard' as OptionTone })),
                  ]}
                  value={c.amount_field_name ?? ''}
                  onChange={v => update(idx, { amount_field_name: v || null })}
                />
              </div>
            )}

            {/* 対象部署 — the AND half of the rule (migration 100).
                A DEPT rule already names its departments, so offering a scope there would be a
                second copy of the same fact. Everything else can be narrowed:
                ROLE_IN(副部長（月次）…一般) + 対象部署(保健情報部) = 「保健のSM未満」, which a bare
                role list cannot say — it would fire in every other department too. */}
            {def.family !== 'DEPT' && (
              <div className="col-span-2">
                <label className="label">
                  対象部署 <span className="text-warmgray-400 font-normal">（任意・未選択なら全部署）</span>
                </label>
                <DeptMultiSelect
                  value={c.dept_scope ?? ''}
                  onChange={v => update(idx, { dept_scope: v || null })}
                  departments={departments}
                />
              </div>
            )}

            <div className="col-span-2">
              <label className="label">打ち切り方</label>
              <CustomSelect options={slotOptions} value={targetValue(c)} onChange={v => setTarget(idx, v)} />
            </div>

            {/* The rule in words, from the same describer the overview uses. Previously three
                separate hand-written blocks worded the criterion, the scope and the effect —
                they could disagree, and each new condition type needed all three edited. */}
            <div className="col-span-2 rounded-lg bg-warmgray-50/80 px-2.5 py-2">
              <p className="text-[11px] text-warmgray-500 leading-relaxed">
                <Sentence segs={describeCondition(c, ctx)} />
                {'。それ以外の申請者はルート全体を通ります。他の段階はそのまま実行されます。'}
              </p>
              {warns.map((w, i) => (
                <p key={i} className="text-[11px] text-amber-700 mt-1">⚠ {w}</p>
              ))}
            </div>
          </div>
        </div>
        );
      })}
      <div className="flex items-center justify-between pt-1">
        <button onClick={add} className="btn-ghost text-sm border border-warmgray-200">+ 条件を追加</button>
        <div className="flex gap-2 items-center">
          {dirty && <span className="text-xs text-amber-600">未保存</span>}
          <button disabled={saving} onClick={onSave} className="btn-primary">
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Index of a slot within its own phase — 承認4 is the 5th 承認 slot, and its 精算 counterpart
 *  is the 5th 精算 slot. Used only to aim a duplicated rule at the other phase. */
function positionInPhase(slots: ApprovalSlot[], slot: ApprovalSlot): number {
  return slots
    .filter(s => s.slot_type === slot.slot_type)
    .sort((a, b) => a.sort_order - b.sort_order)
    .findIndex(s => s.id === slot.id);
}
