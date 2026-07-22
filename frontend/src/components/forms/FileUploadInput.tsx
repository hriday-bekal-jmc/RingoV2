import { useRef, useState } from 'react';
import apiClient from '../../services/apiClient';
import { useLang } from '../../context/LanguageContext';

// Controlled, framework-agnostic file upload — value is a comma-joined list of
// uploaded file URLs (the same wire format the schema-driven StandardInput file
// field stores). Because it's fully controlled (value + onChange), it works with
// react-hook-form, plain useState (TransportationForm), or anything else — so
// any current or future form can drop it in. Uploads immediately to /uploads.
interface UploadedFile { id: string; url: string; name: string }

function parseValue(value: string | undefined): UploadedFile[] {
  if (!value) return [];
  return value.split(',').filter(Boolean).map((url) => ({
    id:   url,
    url,
    name: decodeURIComponent(url.split('/').pop() ?? 'file').replace(/^\d+_/, ''),
  }));
}

export default function FileUploadInput({
  value,
  onChange,
  fieldName,
  fileCategory,
  accept,
  multiple = true,
  disabled,
}: {
  value?: string;
  onChange: (commaJoinedUrls: string) => void;
  fieldName?: string;
  fileCategory?: string;
  /** Comma-separated extensions (e.g. ".pdf,.jpg,.png"). Unset = no restriction. */
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
}) {
  const { lang } = useLang();
  const files = parseValue(value);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handlePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files;
    if (!picked || picked.length === 0) return;
    setUploading(true);
    setError(null);
    const fd = new FormData();
    Array.from(picked).forEach((f) => fd.append('files', f));
    if (fieldName) fd.append('field_name', fieldName);
    if (fileCategory) fd.append('folder', fileCategory);
    try {
      const res = await apiClient.post('/uploads', fd);
      const urls = (res.data.files as { url: string }[]).map((f) => f.url);
      const next = [...files.map((f) => f.url), ...urls];
      onChange(next.join(','));
    } catch (err: unknown) {
      setError((err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? (lang === 'ja' ? 'アップロードに失敗しました' : 'Upload failed'));
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const remove = (url: string) => {
    onChange(files.filter((f) => f.url !== url).map((f) => f.url).join(','));
  };

  return (
    <div className="space-y-2">
      <label className={`relative flex items-center justify-center gap-2 w-full py-5 border-2 border-dashed rounded-xl cursor-pointer transition-all duration-150 ${
        uploading ? 'border-ringo-300 bg-ringo-50/30 opacity-60' : 'border-surface-300 hover:border-ringo-300 hover:bg-ringo-50/20 bg-white/40'
      }`}>
        <input ref={inputRef} type="file" multiple={multiple} accept={accept} className="sr-only" onChange={handlePick} disabled={disabled || uploading} />
        {uploading ? (
          <>
            <svg className="animate-spin w-4 h-4 text-ringo-500" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" /></svg>
            <span className="text-sm text-ringo-500 font-medium">{lang === 'ja' ? 'アップロード中...' : 'Uploading…'}</span>
          </>
        ) : (
          <>
            <svg className="w-5 h-5 text-warmgray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M12 16.5V9.75m0 0 3 3m-3-3-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z" /></svg>
            <div className="text-center">
              <span className="text-sm font-medium text-warmgray-600">{lang === 'ja' ? 'クリックしてファイルを追加' : 'Click to add a file'}</span>
              <p className="text-[11px] text-warmgray-400 mt-0.5">PDF・画像・Excel / 最大 20MB</p>
            </div>
          </>
        )}
      </label>

      {error && <p className="text-xs text-ringo-500 flex items-center gap-1"><span>⚠</span> {error}</p>}

      {files.length > 0 && (
        <ul className="space-y-1.5">
          {files.map((f) => (
            <li key={f.url} className="flex items-center gap-2 bg-white/60 border border-white/80 rounded-lg px-3 py-2">
              <svg className="w-4 h-4 text-warmgray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M18.375 12.739l-7.693 7.693a4.5 4.5 0 01-6.364-6.364l10.94-10.94A3 3 0 1119.5 7.372L8.552 18.32m.009-.01-.01.01m5.699-9.941-7.81 7.81a1.5 1.5 0 002.112 2.13" /></svg>
              <a href={f.url} target="_blank" rel="noopener noreferrer" className="flex-1 text-xs text-ringo-600 hover:text-ringo-700 truncate font-medium">{f.name}</a>
              <button type="button" onClick={() => remove(f.url)} title={lang === 'ja' ? '削除' : 'Remove'} className="text-warmgray-400 hover:text-red-500 transition-colors" disabled={disabled}>
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
