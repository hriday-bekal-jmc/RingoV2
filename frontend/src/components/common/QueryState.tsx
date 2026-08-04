/**
 * QueryState — the four states of any data view: error / loading / empty / content.
 *
 * WHY: pages were hand-rolling this and conflating "request failed" with "no
 * records", so a failed fetch rendered the empty state ("データがありません") and
 * looked like real data loss. Order matters — an errored query ALSO has zero
 * rows, so error must be checked BEFORE empty.
 *
 * Usage:
 *   <QueryState isLoading={isLoading} isError={isError} error={error}
 *               onRetry={refetch} isEmpty={rows.length === 0}
 *               skeleton={<MySkeleton />} empty={<MyEmpty />}>
 *     …content…
 *   </QueryState>
 */
import type { ReactNode } from 'react';
import { useLang } from '../../context/LanguageContext';
import RingoLoader from './RingoLoader';

/** Pull the server's message out of an axios-style error, else a generic one. */
export function errorMessage(err: unknown, fallback: string): string {
  const e = err as { response?: { data?: { error?: string } }; message?: string } | null;
  return e?.response?.data?.error ?? e?.message ?? fallback;
}

export function ErrorPanel({ error, onRetry }: { error?: unknown; onRetry?: () => void }) {
  const { lang } = useLang();
  const generic = lang === 'en' ? 'Failed to load data.' : 'データの取得に失敗しました。';
  return (
    <div className="card flex flex-col items-center justify-center gap-3 py-14 text-center animate-fade-up">
      <span className="text-3xl">⚠️</span>
      <div>
        <p className="text-sm font-bold text-warmgray-800">{generic}</p>
        <p className="text-xs text-warmgray-500 mt-1 max-w-md break-words">{errorMessage(error, '')}</p>
        <p className="text-[11px] text-warmgray-400 mt-1.5">
          {lang === 'en'
            ? 'This is a load failure, not empty data — your records are safe.'
            : '通信エラーです。データが消えたわけではありません。'}
        </p>
      </div>
      {onRetry && (
        <button onClick={onRetry} className="btn-primary text-xs px-4 py-2">
          {lang === 'en' ? 'Retry' : '再読み込み'}
        </button>
      )}
    </div>
  );
}

export default function QueryState({
  isLoading, isError, error, onRetry, isEmpty, skeleton, empty, children,
}: {
  isLoading: boolean;
  isError:   boolean;
  error?:    unknown;
  onRetry?:  () => void;
  isEmpty:   boolean;
  skeleton?: ReactNode;
  empty?:    ReactNode;
  children:  ReactNode;
}) {
  if (isError)   return <ErrorPanel error={error} onRetry={onRetry} />;
  if (isLoading) return <>{skeleton ?? <RingoLoader.Block />}</>;
  if (isEmpty)   return <>{empty}</>;
  return <>{children}</>;
}
