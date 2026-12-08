// UserPickerInput — multi-select employees with dept-filter tile grid + infinite scroll.
//
// Stores value as JSON array: [{ id?, name, email?, avatar_url?, department_name? }]
// Serialized to form field as JSON string (react-hook-form stores as string).
//
// Field config:
//   count_field          — sibling auto-set with the total headcount
//   count_internal_field — sibling auto-set with the 社内 count (directory picks)
//   count_external_field — sibling auto-set with the 社外 count (外部追加 names)

import { useCallback, useEffect, useRef, useState } from 'react';
import type { UseFormSetValue } from 'react-hook-form';
import apiClient from '../../services/apiClient';
import { useLang } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { useScrollEnd } from '../../hooks/useScrollEnd';
import { participantCounts } from './participantCounts';

export interface PickedUser {
  id?:             string;
  name:            string;
  email?:          string;
  avatar_url?:     string;
  department_name?: string;
}

interface UserPickerField {
  name:                  string;
  count_field?:          string;
  count_internal_field?: string;
  count_external_field?: string;
  required?:             boolean;
  /** Most people this field accepts. Absent = unlimited. 1 = single-person picker.
   *  Mirrored by the server (formValidation.ts) — this half is only the UX. */
  max_users?:            number;
  /** Wording for the 「参加者」 slots, e.g. 外出届's 同行者. */
  noun?:                 { ja: string; en: string };
}

interface Props {
  field:         UserPickerField;
  setValue:      UseFormSetValue<Record<string, unknown>>;
  currentValue?: string;
  error?:        string;
  disabled?:     boolean;
}

interface SystemUser {
  id:              string;
  full_name:       string;
  email:           string;
  avatar_url?:     string;
  department_name?: string;
}

interface Department { id: string; name: string; }

const PAGE       = 20;
const ALL_DEPTS  = '__all__';

function UserAvatar({ name, avatarUrl, size = 'sm' }: { name: string; avatarUrl?: string; size?: 'sm' | 'lg' }) {
  const initials = name.slice(0, 2).toUpperCase();
  const cls = size === 'lg' ? 'w-9 h-9 text-sm' : 'w-6 h-6 text-[10px]';
  if (avatarUrl) {
    return <img src={avatarUrl} alt={name} className={`${cls} rounded-full object-cover shrink-0`} />;
  }
  return (
    <span className={`${cls} rounded-full bg-violet-100 text-violet-700 font-bold flex items-center justify-center shrink-0`}>
      {initials}
    </span>
  );
}

export default function UserPickerInput({ field, setValue, currentValue, error, disabled }: Props) {
  const { lang }          = useLang();
  const { user: authUser } = useAuth();

  const [picked, setPicked] = useState<PickedUser[]>(() => {
    try { return currentValue ? (JSON.parse(currentValue) as PickedUser[]) : []; }
    catch { return []; }
  });

  // Resync when parent pushes new currentValue via reset (e.g. copy from ringi)
  const lastSyncedValueRef = useRef(currentValue);
  useEffect(() => {
    if (currentValue === lastSyncedValueRef.current) return;
    lastSyncedValueRef.current = currentValue;
    try {
      const incoming = currentValue ? (JSON.parse(currentValue) as PickedUser[]) : [];
      setPicked(incoming);
    } catch { /* ignore malformed */ }
  }, [currentValue]);

  // Keep count_field mirrored to the picked count at ALL times — mount, copy/reset
  // resync, and edits. The picker is the source of truth; without this a copied
  // participant list leaves the auto-count (参加人数) stale at 0. setValue is a no-op
  // when the value is unchanged, so this is safe to run on every picked change.
  useEffect(() => {
    /* Shared rule, also applied server-side on submit — the client's numbers are a
       live preview, not the record. See participantCounts.ts. */
    const { total, internal, external } = participantCounts(picked);
    if (field.count_field)          setValue(field.count_field as never,          total    as never, { shouldDirty: false });
    if (field.count_internal_field) setValue(field.count_internal_field as never, internal as never, { shouldDirty: false });
    if (field.count_external_field) setValue(field.count_external_field as never, external as never, { shouldDirty: false });
  }, [picked, field.count_field, field.count_internal_field, field.count_external_field, setValue]);

  // Default to logged-in user's own department
  const myDeptId   = authUser?.department_id ?? null;

  const [deptId, setDeptId]       = useState<string>(myDeptId ?? ALL_DEPTS);
  const [departments, setDepts]   = useState<Department[]>([]);
  const [query, setQuery]         = useState('');
  const [users, setUsers]         = useState<SystemUser[]>([]);
  const [offset, setOffset]       = useState(0);
  const [hasMore, setHasMore]     = useState(true);
  const [loading, setLoading]     = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [showFree, setShowFree]   = useState(false);
  const [freeAdd, setFreeAdd]     = useState('');
  const [editIdx, setEditIdx]     = useState<number | null>(null); // external chip being renamed
  const [editText, setEditText]   = useState('');

  const containerRef  = useRef<HTMLDivElement>(null);
  const debounceRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const offsetRef     = useRef(offset); offsetRef.current = offset;
  const queryRef      = useRef(query);  queryRef.current  = query;
  const deptIdRef     = useRef(deptId); deptIdRef.current = deptId;

  // ── Sync picked users up to react-hook-form ──────────────────────────────
  const sync = useCallback((users: PickedUser[]) => {
    setValue(field.name as never, JSON.stringify(users) as never);
    // count_field is kept in sync by the picked-count effect above (covers copy/mount too).
  }, [field.name, setValue]);

  // ── Fetch departments (once when panel first opens) ───────────────────────
  useEffect(() => {
    if (!panelOpen || departments.length > 0) return;
    apiClient.get('/users/departments')
      .then((r) => setDepts(r.data as Department[]))
      .catch(() => {});
  }, [panelOpen, departments.length]);

  // ── Fetch user page ───────────────────────────────────────────────────────
  const fetchPage = useCallback(async (
    q: string, dept: string, off: number, append: boolean,
  ) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ q, limit: String(PAGE), offset: String(off) });
      if (dept !== ALL_DEPTS) params.set('dept_id', dept);
      const res  = await apiClient.get(`/users/search?${params}`);
      const data = res.data as SystemUser[];
      setHasMore(data.length === PAGE);
      setUsers(prev => append ? [...prev, ...data] : data);
      setOffset(off + data.length);
    } catch {
      setHasMore(false);
    } finally {
      setLoading(false);
    }
  }, []);

  // Reload when panel opens or dept filter changes (immediate)
  useEffect(() => {
    if (!panelOpen) return;
    setUsers([]);
    setOffset(0);
    setHasMore(true);
    void fetchPage(query, deptId, 0, false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelOpen, deptId]);

  // Reload when query changes (debounced)
  useEffect(() => {
    if (!panelOpen) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setUsers([]);
      setOffset(0);
      setHasMore(true);
      void fetchPage(queryRef.current, deptIdRef.current, 0, false);
    }, 300);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  // Infinite scroll sentinel
  const sentinelRef = useScrollEnd(
    () => { void fetchPage(queryRef.current, deptIdRef.current, offsetRef.current, true); },
    hasMore && !loading && panelOpen,
  );

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPanelOpen(false);
        setShowFree(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const pickedIds = new Set(picked.filter(p => p.id).map(p => p.id));

  /* The cap. `undefined` means unlimited, which is every field that predates this
     prop — so the default path below is byte-identical to the old behaviour. */
  const maxUsers = field.max_users;
  const atLimit  = maxUsers != null && picked.length >= maxUsers;
  const single   = maxUsers === 1;

  const toggleUser = (u: SystemUser) => {
    const already = pickedIds.has(u.id);
    let updated: PickedUser[];
    const entry = {
      id: u.id, name: u.full_name, email: u.email,
      avatar_url: u.avatar_url, department_name: u.department_name,
    };
    if (already) {
      updated = picked.filter(p => p.id !== u.id);
    } else if (single) {
      /* A one-person picker behaves like a radio: picking someone REPLACES the
         current choice. Refusing the tap instead would mean "deselect, then select"
         for the commonest action there is — changing your mind. */
      updated = [entry];
    } else if (atLimit) {
      return;                       // at the cap: the tile is disabled anyway
    } else {
      updated = [...picked, entry];
    }
    setPicked(updated);
    sync(updated);
  };

  const remove = (idx: number) => {
    const updated = picked.filter((_, i) => i !== idx);
    setPicked(updated);
    sync(updated);
  };

  const addFree = () => {
    const name = freeAdd.trim();
    if (!name) return;
    /* 外部追加 counts toward the same cap — otherwise 「一人まで」 is trivially
       defeated by typing the second name instead of picking it. */
    if (atLimit && !single) return;
    const updated = single ? [{ name }] : [...picked, { name }];
    setPicked(updated);
    sync(updated);
    setFreeAdd('');
    setShowFree(false);
  };

  // Rename an externally-added (free) guest in place. Commits on Enter/blur;
  // an empty name is ignored (keeps the previous value).
  const commitEdit = () => {
    if (editIdx === null) { return; }
    const name = editText.trim();
    if (name) {
      const updated = picked.map((p, i) => i === editIdx ? { ...p, name } : p);
      setPicked(updated);
      sync(updated);
    }
    setEditIdx(null);
  };

  const changeDept = (id: string) => {
    if (id === deptId) return;
    setDeptId(id);
    setQuery('');
  };

  // Selected people STAY in the grid, showing their check, so a tap removes them.
  // They used to be filtered out, which made the isSelected branch below unreachable and left
  // no way to undo a pick from the grid at all — you had to hunt the chip above. That also made
  // "select the whole department, then drop a couple" impossible, which is the common case.
  const gridUsers = users;

  // Select-all applies to the CURRENT FILTER (dept + search), not the whole company.
  // `users` is paginated by the infinite scroll, so 全選択 first loads the rest of the
  // filter — it used to pick only the loaded 20 and you had to scroll to the bottom first.
  const visibleUnpicked = gridUsers.filter(u => !pickedIds.has(u.id));
  const allVisiblePicked = !hasMore && gridUsers.length > 0 && visibleUnpicked.length === 0;

  const selectAllVisible = async () => {
    let all = users;
    if (hasMore) {
      setLoading(true);   // also pauses the scroll sentinel
      try {
        const q = queryRef.current, dept = deptIdRef.current;
        for (;;) {
          const params = new URLSearchParams({ q, limit: '50', offset: String(all.length) }); // 50 = server cap
          if (dept !== ALL_DEPTS) params.set('dept_id', dept);
          const data = (await apiClient.get(`/users/search?${params}`)).data as SystemUser[];
          all = [...all, ...data];
          if (data.length < 50) break;
        }
        if (q !== queryRef.current || dept !== deptIdRef.current) return; // filter changed mid-load
        setUsers(all);
        setOffset(all.length);
        setHasMore(false);
      } catch {
        return;   // keep what is loaded; nothing picked on a failed load
      } finally {
        setLoading(false);
      }
    }
    /* Capped: take only as many as there is room for. The button is hidden entirely
       for a single-person picker, where "select all" has no meaning. */
    const unpicked = all.filter(u => !pickedIds.has(u.id));
    const room = maxUsers == null ? unpicked.length
                                  : Math.max(0, maxUsers - picked.length);
    const updated = [
      ...picked,
      ...unpicked.slice(0, room).map(u => ({
        id: u.id, name: u.full_name, email: u.email,
        avatar_url: u.avatar_url, department_name: u.department_name,
      })),
    ];
    setPicked(updated);
    sync(updated);
  };

  // Only clears the visible ones — an externally-added guest, or someone picked under a
  // different department filter, must not vanish because you cleared this view.
  const clearVisible = () => {
    const visibleIds = new Set(gridUsers.map(u => u.id));
    const updated = picked.filter(p => !p.id || !visibleIds.has(p.id));
    setPicked(updated);
    sync(updated);
  };

  /* The name of the signed-in user's own department, resolved from the department
     list rather than from authUser.department_name.

     It used to read that field, and the 所属部署（〇〇）option was rendered only when
     it was truthy — but /auth/login returned a hand-built user object that omitted
     department_name, so for a whole session after signing in the option was missing
     for everyone. Worse than missing: the picker still FILTERED by that department
     (deptId defaults to it) and the department was removed from the list below as
     "your own", so the select matched no <option> and the browser displayed the first
     one. The box read 全社員 while the results were the user's department only.

     The list is the same data the options are built from, so the label and the
     options can no longer disagree. */
  const myDeptName = departments.find(d => d.id === myDeptId)?.name
                  ?? authUser?.department_name;

  // Build the dept select label shown on the button
  const activeDeptLabel = deptId === ALL_DEPTS
    ? (lang === 'en' ? 'All Employees' : '全社員')
    : (departments.find(d => d.id === deptId)?.name ?? (myDeptName ?? '...'));

  return (
    <div ref={containerRef} className="space-y-2">

      {/* ── Selected chips ──────────────────────────────────────────────── */}
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {picked.map((u, i) => {
            const external = !u.id; // free-added guest (no directory id) → name is editable
            const editing  = editIdx === i;
            return (
              <span
                key={i}
                className="inline-flex items-center gap-1.5 bg-violet-50 border border-violet-200/70 rounded-full pl-1 pr-2 py-0.5 text-xs font-medium text-violet-800"
              >
                <UserAvatar name={u.name} avatarUrl={u.avatar_url} size="sm" />
                {external && editing ? (
                  <input
                    autoFocus
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    onBlur={commitEdit}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
                      if (e.key === 'Escape') { setEditIdx(null); }
                    }}
                    className="bg-transparent border-b border-violet-400 outline-none w-40 max-w-full text-xs text-violet-900"
                  />
                ) : external && !disabled ? (
                  // External guest → click name to rename in place
                  <button
                    type="button"
                    onClick={() => { setEditIdx(i); setEditText(u.name); }}
                    title={lang === 'en' ? 'Click to edit' : 'クリックして修正'}
                    className="inline-flex items-center gap-0.5 hover:text-violet-600 hover:underline decoration-dotted underline-offset-2"
                  >
                    {u.name}
                    <svg className="w-2.5 h-2.5 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z" />
                    </svg>
                  </button>
                ) : (
                  u.name
                )}
                {!disabled && (
                  <button type="button" onClick={() => remove(i)} className="text-violet-400 hover:text-red-500 leading-none ml-0.5">×</button>
                )}
              </span>
            );
          })}
        </div>
      )}

      {!disabled && (
        <div className="flex gap-2">
          {/* Open panel */}
          <button
            type="button"
            onClick={() => setPanelOpen(v => !v)}
            className={`flex-1 flex items-center gap-2 px-3 py-2 rounded-xl border text-xs transition-colors text-left
              ${error ? 'border-red-300' : 'border-warmgray-200 hover:border-violet-400'}
              ${panelOpen ? 'bg-violet-50/60 border-violet-400' : 'bg-white/80'}`}
          >
            <svg className="w-4 h-4 text-warmgray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            <span className={picked.length > 0 ? 'text-warmgray-600' : 'text-warmgray-400'}>
              {lang === 'en' ? `Select ${field.noun?.en ?? 'participants'}…` : `${field.noun?.ja ?? '参加者'}を選択…`}
            </span>
          </button>

          {/* Free-add external */}
          <button
            type="button"
            onClick={() => setShowFree(v => !v)}
            className="shrink-0 rounded-xl border border-dashed border-warmgray-300 px-3 py-2 text-xs text-warmgray-500 hover:border-violet-400 hover:text-violet-600 transition-colors whitespace-nowrap"
          >
            {lang === 'en' ? '+ External' : '+ 外部追加'}
          </button>
        </div>
      )}

      {/* Free-add row */}
      {showFree && !disabled && (
        <div className="flex gap-1.5">
          <input
            type="text"
            value={freeAdd}
            onChange={(e) => setFreeAdd(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addFree(); } }}
            placeholder={lang === 'en' ? 'External name' : `外部${field.noun?.ja ?? '参加者'}名`}
            className="flex-1 rounded-xl border border-violet-300 px-3 py-2 text-xs outline-none focus:border-violet-500 bg-white/80"
          />
          <button type="button" onClick={addFree} className="rounded-xl bg-violet-600 text-white px-3 py-2 text-xs font-bold hover:bg-violet-700 transition-colors">
            {lang === 'en' ? 'Add' : '追加'}
          </button>
          <button type="button" onClick={() => setShowFree(false)} className="rounded-xl border border-warmgray-200 text-warmgray-500 px-2.5 py-2 text-xs hover:bg-warmgray-50 transition-colors">×</button>
        </div>
      )}

      {/* ── Picker panel ────────────────────────────────────────────────── */}
      {panelOpen && (
        <div className="rounded-2xl border border-warmgray-200/80 bg-white/95 shadow-xl overflow-hidden">

          {/* Department filter + search */}
          <div className="p-3 border-b border-warmgray-100 space-y-2">
            {/* Dept select */}
            <div className="flex items-center gap-2">
              <svg className="w-3.5 h-3.5 text-warmgray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 21h16.5M4.5 3h15M5.25 3v18m13.5-18v18M9 6.75h1.5m-1.5 3h1.5m-1.5 3h1.5m3-6H15m-1.5 3H15m-1.5 3H15M9 21v-3.375c0-.621.504-1.125 1.125-1.125h3.75c.621 0 1.125.504 1.125 1.125V21" />
              </svg>
              <div className="flex-1 relative">
                <select
                  value={deptId}
                  onChange={(e) => changeDept(e.target.value)}
                  className="w-full appearance-none rounded-xl border border-warmgray-200 bg-white px-3 py-1.5 pr-7 text-xs font-semibold text-warmgray-700 outline-none focus:border-violet-400 cursor-pointer"
                >
                  {/* Keyed on the ID alone. Requiring the NAME too meant a user whose
                      department name had not loaded got no option for the department
                      the picker was already filtering by. */}
                  {myDeptId && (
                    <option value={myDeptId}>
                      {myDeptName
                        ? (lang === 'en' ? `My Department (${myDeptName})` : `所属部署（${myDeptName}）`)
                        : (lang === 'en' ? 'My Department' : '所属部署')}
                    </option>
                  )}
                  <option value={ALL_DEPTS}>
                    {lang === 'en' ? 'All Employees' : '全社員'}
                  </option>
                  {departments
                    .filter(d => d.id !== myDeptId)
                    .map(d => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                </select>
                <svg className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 text-warmgray-400 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
                </svg>
              </div>
              <span className="text-[10px] text-warmgray-400 shrink-0 whitespace-nowrap">
                {activeDeptLabel}
              </span>
            </div>

            {/* Search */}
            <div className="relative">
              <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-warmgray-400 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M16.65 16.65A7.5 7.5 0 104.5 4.5a7.5 7.5 0 0012.15 12.15z" />
              </svg>
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={lang === 'en' ? 'Search by name…' : '名前で検索…'}
                className="w-full pl-8 pr-3 py-2 rounded-xl border border-violet-200 text-xs bg-white outline-none focus:border-violet-400"
              />
            </div>

            {/* Bulk select for the visible set — the whole point is 部署全員を一括選択, then
                drop the few who are not coming. */}
            {/* No 「全選択」 on a one-person picker — there is nothing for it to mean. */}
            {gridUsers.length > 0 && !single && (
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={allVisiblePicked ? clearVisible : () => { void selectAllVisible(); }}
                  disabled={loading}
                  className="rounded-xl bg-violet-600 text-white px-3 py-1.5 text-[11px] font-bold hover:bg-violet-700 disabled:opacity-60 transition-colors"
                >
                  {allVisiblePicked
                    ? (lang === 'en' ? `Clear these ${gridUsers.length}` : `表示中の${gridUsers.length}名を解除`)
                    : hasMore
                      ? (lang === 'en' ? 'Select everyone in this list' : 'この一覧の全員を選択')
                      : (lang === 'en' ? `Select all ${visibleUnpicked.length}` : `${visibleUnpicked.length}名を全選択`)}
                </button>
                <span className="text-[10px] text-warmgray-400">
                  {lang === 'en'
                    ? 'Tap anyone to add or remove'
                    : 'カードをタップで追加／解除'}
                </span>
              </div>
            )}
          </div>

          {/* User grid */}
          <div className="max-h-64 overflow-y-auto dropdown-scroll">
            {loading && gridUsers.length === 0 ? (
              <div className="flex justify-center items-center py-10">
                <svg className="w-5 h-5 animate-spin text-violet-400" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                </svg>
              </div>
            ) : gridUsers.length === 0 && !loading ? (
              <div className="flex flex-col items-center gap-2 py-10 text-warmgray-400">
                <svg className="w-8 h-8 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                </svg>
                <p className="text-xs">
                  {lang === 'en' ? 'No employees found' : '社員が見つかりません'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 p-3">
                {gridUsers.map((u) => {
                  const isSelected = pickedIds.has(u.id);
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => toggleUser(u)}
                      /* At the cap, an unpicked tile does nothing — say so by
                         dimming it rather than letting the tap fail silently.
                         A single-person picker never disables: a tap there SWAPS. */
                      disabled={!isSelected && atLimit && !single}
                      className={`relative flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition-all duration-100
                        disabled:opacity-40 disabled:cursor-not-allowed
                        ${isSelected
                          ? 'border-violet-300 bg-violet-50 shadow-sm'
                          : 'border-warmgray-200/60 bg-white/50 hover:bg-white hover:border-warmgray-300 hover:shadow-sm'
                        }`}
                    >
                      {isSelected && (
                        <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-violet-500 flex items-center justify-center">
                          <svg className="w-2.5 h-2.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                          </svg>
                        </span>
                      )}
                      <UserAvatar name={u.full_name} avatarUrl={u.avatar_url} size="lg" />
                      <div className="min-w-0 flex-1">
                        <p className={`text-xs font-semibold truncate leading-snug ${isSelected ? 'text-violet-700' : 'text-warmgray-800'}`}>
                          {u.full_name}
                        </p>
                        {u.department_name && (
                          <p className="text-[10px] text-warmgray-400 break-words leading-tight">{u.department_name}</p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Infinite scroll sentinel */}
            <div ref={sentinelRef} className="h-px" />

            {loading && gridUsers.length > 0 && (
              <div className="flex justify-center py-3">
                <svg className="w-4 h-4 animate-spin text-violet-400" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                </svg>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="px-3 py-2 border-t border-warmgray-100 flex items-center justify-between">
            <span className={`text-[10px] ${atLimit ? 'text-violet-600 font-bold' : 'text-warmgray-400'}`}>
              {maxUsers == null
                ? (lang === 'en' ? `${picked.length} selected` : `${picked.length}名選択中`)
                : (lang === 'en' ? `${picked.length} / ${maxUsers} selected`
                                 : `${picked.length} / ${maxUsers}名選択中`)}
            </span>
            <button
              type="button"
              onClick={() => setPanelOpen(false)}
              className="text-xs font-semibold text-violet-600 hover:text-violet-700 transition-colors"
            >
              {lang === 'en' ? 'Done' : '完了'}
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-xs text-red-500">⚠ {error}</p>}

      {picked.length > 0 && (
        <p className="text-[10px] text-warmgray-400">
          {lang === 'en' ? `${picked.length} person(s) selected` : `${picked.length}名選択中`}
        </p>
      )}
    </div>
  );
}
