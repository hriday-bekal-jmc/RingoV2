import { useState } from 'react';

// Small preview for an uploaded file. For gated /api/files/<id> URLs it loads
// the backend thumbnail (Drive-generated for images/PDF/Office, a few KB, lazy);
// on any failure — or a legacy /uploads path — it falls back to a file-type icon.
// Keep it lightweight: one lazy <img>, browser + backend cached.

function extOf(name: string): string {
  const m = name.toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function iconFor(ext: string): { label: string; cls: string } {
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'].includes(ext)) return { label: 'IMG', cls: 'bg-sky-50 text-sky-600 border-sky-200/60' };
  if (ext === 'pdf') return { label: 'PDF', cls: 'bg-red-50 text-red-600 border-red-200/60' };
  if (['xls', 'xlsx', 'csv'].includes(ext)) return { label: 'XLS', cls: 'bg-emerald-50 text-emerald-600 border-emerald-200/60' };
  if (['doc', 'docx'].includes(ext)) return { label: 'DOC', cls: 'bg-blue-50 text-blue-600 border-blue-200/60' };
  if (['ppt', 'pptx'].includes(ext)) return { label: 'PPT', cls: 'bg-orange-50 text-orange-600 border-orange-200/60' };
  return { label: 'FILE', cls: 'bg-warmgray-50 text-warmgray-500 border-warmgray-200/60' };
}

export default function FileThumb({
  url,
  name,
  size = 40,
}: {
  url: string;
  name: string;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  const canThumb = url.startsWith('/api/files/') && !failed;
  const px = { width: size, height: size };

  if (canThumb) {
    return (
      <img
        src={`${url}/thumbnail`}
        alt={name}
        loading="lazy"
        onError={() => setFailed(true)}
        style={px}
        className="shrink-0 rounded-lg object-cover border border-warmgray-200/60 bg-warmgray-50"
      />
    );
  }

  const { label, cls } = iconFor(extOf(name));
  return (
    <span style={px} className={`shrink-0 rounded-lg border flex items-center justify-center text-[9px] font-bold tracking-wide ${cls}`}>
      {label}
    </span>
  );
}
