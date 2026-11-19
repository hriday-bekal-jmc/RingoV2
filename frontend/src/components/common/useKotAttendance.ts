/**
 * KOT 勤怠 for one application — ONE cache entry shared by everything that shows it
 * (the KOT panel in the approval area, the 外出届 table's per-day lines).
 *
 * Never fetched on mount: `enabled: false` means a component merely SUBSCRIBES to the
 * cache. Only the panel's 「KOTから取得」 button calls `fetch()`, because every call
 * spends KOT's company-wide quota (500 / 5 min). Once fetched, every subscriber
 * re-renders with the same answer — one request, no second copy.
 *
 * Not persisted to disk: 'kot' is in config/persistPolicy EXCLUDED_PERSIST_KEYS
 * (personal attendance + GPS).
 */
import { useQuery } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import type { KotDay, KotResult } from './KotAttendance';

export const kotKey = (applicationId: string | undefined) => ['kot', 'application', applicationId ?? ''] as const;

export function useKotAttendance(applicationId: string | undefined) {
  const q = useQuery<KotResult>({
    queryKey: kotKey(applicationId),
    queryFn: async () => (await apiClient.get(`/kot/application/${applicationId}`)).data as KotResult,
    enabled: false,
    retry: false,
    staleTime: Infinity,          // re-fetch only when the approver asks again
    gcTime: 30 * 60 * 1000,
  });
  /** KOT days by date — only once a fetch has succeeded with real data. */
  const byDate: Record<string, KotDay> | undefined = q.data?.state === 'ok'
    ? Object.fromEntries(q.data.days.map((d) => [d.date, d]))
    : undefined;
  return { ...q, fetch: () => q.refetch({ throwOnError: false }), byDate };
}
