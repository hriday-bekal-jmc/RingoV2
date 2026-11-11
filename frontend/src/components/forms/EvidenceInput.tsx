import { useRef, useState } from 'react';
import apiClient from '../../services/apiClient';
import { useLang } from '../../context/LanguageContext';
import FileThumb from '../common/FileThumb';
import {
  parseEvidence, appendEvidence, removeEvidence,
  ALL_EVIDENCE_KINDS, type EvidenceKind,
} from '../../utils/evidenceValue';

/**
 * 証拠添付 — pick WHAT you are attaching, then attach it.
 *
 * Controlled and framework-agnostic (`value` + `onChange`), exactly like
 * FileUploadInput. That is the whole point rather than a style choice: the same
 * component then mounts at top level through react-hook-form, inside a repeat-group
 * row, and inside the hand-rolled 交通費 entry editor — which is what "can be added to
 * all the forms directly" requires. An RHF-bound component could only do the first.
 *
 * Several items per field, kinds mixable: a journey is often proved by a screenshot
 * AND a 乗換案内 link, and receipts do not arrive in one format.
 *
 * Storage is a newline-joined string — see utils/evidenceValue.ts for why it is not
 * comma-joined like the plain file field.
 */

/* 画像 opens straight into photos; ファイル offers everything (the server accepts any type
   except programs — backend/src/services/fileSafety.ts). `''` = no filter.
   NOTE: deliberately no `capture` attribute on the input. Omitting it is what makes a
   phone offer camera / photo library / files; `capture="environment"` would jump
   straight into the camera, which is wrong when the receipt is already a screenshot. */
const ACCEPT: Record<'image' | 'file', string> = {
  image: 'image/jpeg,image/png,image/webp,image/gif',
  file:  '',
};

export default function EvidenceInput({
  value,
  onChange,
  fieldName,
  fileCategory,
  kinds = ALL_EVIDENCE_KINDS,
  maxItems,
  disabled,
  compact = false,
}: {
  value?: string;
  onChange: (next: string) => void;
  fieldName?: string;
  /** Drive folder — the existing `file_category` prop. */
  fileCategory?: string;
  /** Which buttons to offer. Set per field by an admin; unset = all three. */
  kinds?: EvidenceKind[];
  maxItems?: number;
  disabled?: boolean;
  /** Tighter spacing for a repeat-group cell. */
  compact?: boolean;
}) {
  const { lang } = useLang();
  const ja = lang !== 'en';
  const items = parseEvidence(value);

  const [busy, setBusy]     = useState(false);
  const [error, setError]   = useState<string | null>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const [draft, setDraft]   = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingKind = useRef<'image' | 'file'>('image');

  const full = maxItems != null && items.length >= maxItems;
  const offer = ALL_EVIDENCE_KINDS.filter((k) => kinds.includes(k));

  const pick = (kind: 'image' | 'file') => {
    pendingKind.current = kind;
    setError(null);
    if (inputRef.current) {
      inputRef.current.accept = ACCEPT[kind];
      inputRef.current.click();
    }
  };

  const handlePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files;
    if (!picked || picked.length === 0) return;
    setBusy(true);
    setError(null);
    const fd = new FormData();
    Array.from(picked).forEach((f) => fd.append('files', f));
    if (fieldName)    fd.append('field_name', fieldName);
    if (fileCategory) fd.append('folder', fileCategory);
    try {
      const res = await apiClient.post('/uploads', fd);
      /* Fold them in one at a time so appendEvidence's duplicate guard and the stored
         order both apply, rather than rebuilding the string here and having two places
         that know the format. */
      let next = value ?? '';
      for (const f of res.data.files as { url: string }[]) next = appendEvidence(next, f.url);
      onChange(next);
    } catch (err: unknown) {
      setError((err as { response?: { data?: { error?: string } } })?.response?.data?.error
        ?? (ja ? 'アップロードに失敗しました' : 'Upload failed'));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const addUrl = () => {
    const v = draft.trim();
    if (!v) return;
    /* Refuse rather than guess a scheme: a silently-prefixed link that points nowhere
       looks exactly like a working one until an approver clicks it. */
    if (!/^https?:\/\/\S+$/i.test(v)) {
      setError(ja ? 'http:// または https:// で始まるURLを入力してください'
                  : 'Enter a URL starting with http:// or https://');
      return;
    }
    onChange(appendEvidence(value ?? '', v));
    setDraft('');
    setUrlOpen(false);
    setError(null);
  };

  const btn = 'flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/70 border border-white/90 '
            + 'text-warmgray-600 hover:bg-white hover:text-ringo-600 transition-colors '
            + 'text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed';

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      {/* One hidden input reused by both upload buttons — `accept` is swapped before
          the click, so the OS filters to images or to documents accordingly. */}
      <input ref={inputRef} type="file" multiple className="sr-only"
             onChange={handlePicked} disabled={disabled || busy} />

      {items.length > 0 && (
        <ul className="space-y-1.5">
          {items.map((it) => (
            <li key={it.value}
                className="flex items-center gap-2 bg-white/60 border border-white/80 rounded-lg px-2.5 py-1.5">
              {it.kind === 'upload' ? (
                <FileThumb url={it.value} name={it.label} />
              ) : (
                <span className="w-7 h-7 shrink-0 rounded-md bg-sky-50 border border-sky-200 flex items-center justify-center">
                  <svg className="w-3.5 h-3.5 text-sky-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
                  </svg>
                </span>
              )}
              <a href={it.value} target="_blank" rel="noopener noreferrer"
                 className="flex-1 min-w-0 text-xs text-ringo-600 hover:text-ringo-700 break-all line-clamp-2 font-medium"
                 title={it.value}>
                {it.label}
              </a>
              <button type="button" disabled={disabled}
                      onClick={() => onChange(removeEvidence(value ?? '', it.value))}
                      title={ja ? '削除' : 'Remove'}
                      className="text-warmgray-400 hover:text-red-500 transition-colors">
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* The chooser. Stays visible after the first item, because kinds are mixable. */}
      {!full && !urlOpen && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {busy ? (
            <span className="flex items-center gap-1.5 text-xs text-ringo-500 font-medium px-2.5 py-1.5">
              <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
              </svg>
              {ja ? 'アップロード中…' : 'Uploading…'}
            </span>
          ) : (
            <>
              {offer.includes('image') && (
                <button type="button" className={btn} disabled={disabled} onClick={() => pick('image')}>
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M18 9h.008M2.25 6.75A2.25 2.25 0 014.5 4.5h15a2.25 2.25 0 012.25 2.25v10.5A2.25 2.25 0 0119.5 19.5h-15a2.25 2.25 0 01-2.25-2.25V6.75z" />
                  </svg>
                  {ja ? '画像' : 'Image'}
                </button>
              )}
              {offer.includes('file') && (
                <button type="button" className={btn} disabled={disabled} onClick={() => pick('file')}>
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25M9 16.5v.75m3-3v3M15 12v5.25m-4.5-15H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                  </svg>
                  {ja ? 'ファイル' : 'File'}
                </button>
              )}
              {offer.includes('url') && (
                <button type="button" className={btn} disabled={disabled}
                        onClick={() => { setUrlOpen(true); setError(null); }}>
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
                  </svg>
                  {ja ? 'URL' : 'URL'}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {urlOpen && (
        <div className="flex items-center gap-1.5">
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); addUrl(); }
              if (e.key === 'Escape') { setUrlOpen(false); setDraft(''); setError(null); }
            }}
            placeholder={ja ? 'https://… （乗換案内の検索結果など）' : 'https://…'}
            className="input flex-1 text-sm"
          />
          <button type="button" className={btn} onClick={addUrl}>{ja ? '追加' : 'Add'}</button>
          <button type="button"
                  className="text-xs text-warmgray-400 hover:text-warmgray-700 px-1"
                  onClick={() => { setUrlOpen(false); setDraft(''); setError(null); }}>
            {ja ? 'やめる' : 'Cancel'}
          </button>
        </div>
      )}

      {full && (
        <p className="text-[11px] text-warmgray-400">
          {ja ? `添付は${maxItems}件までです` : `Up to ${maxItems} items`}
        </p>
      )}
      {error && <p className="text-xs text-red-600 flex items-center gap-1"><span>⚠</span> {error}</p>}
    </div>
  );
}
