/**
 * Attachment downloads — one place for the ⬇ button and the 一括ダウンロード (ZIP).
 *
 * Files live in a private Shared Drive; the browser never talks to Drive. Every byte comes
 * through GET /api/files/:id (same read check as the application), and `?download=1`
 * only switches the response to a save-as under the original file name. The ZIP is the
 * same proxy for all of an application's files (backend services/attachmentZip.ts).
 */
import apiClient from '../../services/apiClient';
import { useLang } from '../../context/LanguageContext';
import Icon from './Icon';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '/api';

/** `/api/files/<id>` → its download URL; anything else (a pasted URL) → null. */
export function downloadUrl(url: string): string | null {
  if (!/\/api\/files\/[0-9a-f-]{36}/i.test(url)) return null;
  return `${url}${url.includes('?') ? '&' : '?'}download=1`;
}

/** ⬇ next to an attachment. Renders nothing for non-uploaded values, and nothing on paper. */
export function DownloadButton({ url, name, className = '' }: { url: string; name?: string; className?: string }) {
  const { lang } = useLang();
  const href = downloadUrl(url);
  if (!href) return null;
  const label = lang === 'en' ? `Download${name ? ` ${name}` : ''}` : `ダウンロード${name ? `：${name}` : ''}`;
  return (
    <a href={href} download onClick={(e) => e.stopPropagation()} title={label} aria-label={label}
      className={`print:hidden inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-warmgray-200 bg-white/80 text-warmgray-500 hover:border-ringo-300 hover:text-ringo-600 transition-colors ${className}`}>
      <Icon name="download" className="w-3.5 h-3.5" />
    </a>
  );
}

/**
 * 一括ダウンロード: ask the server first (count / size / busy), then let the browser
 * download the ZIP natively — streamed, so even hundreds of MB never sit in page memory.
 * Returns an error message to show, or null when the download started.
 */
export async function downloadAllAsZip(applicationId: string): Promise<string | null> {
  try {
    const { data } = await apiClient.get(`/files/application/${applicationId}/zip/check`);
    if (!data?.ok) return data?.error ?? 'ダウンロードできません';
  } catch (err: any) {
    return err?.data?.error ?? err?.message ?? 'ダウンロードできません';
  }
  const a = document.createElement('a');
  a.href = `${API_BASE}/files/application/${applicationId}/zip`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
  return null;
}
