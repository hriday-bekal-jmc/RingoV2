import { useQuery } from '@tanstack/react-query';
import apiClient from '../services/apiClient';

/**
 * Options for a select whose choices live in the database, not the schema
 * (`options_source` on the field). Today: 'work_locations' — 通勤変更届's 変更後の勤務地
 * (migration 142). Used by both the form (choices) and the detail page (id → name), so
 * the two can never disagree. Returns null for a select with no source.
 *
 * Called unconditionally (hook rules); the query only runs when a source is set.
 */
export function useOptionsSource(source: string | undefined): { value: string; label: string }[] | null {
  const enabled = source === 'work_locations';
  const { data } = useQuery<{ id: string; name: string }[]>({
    queryKey:  ['commute', 'work-locations'],
    queryFn:   async () => (await apiClient.get('/commute/work-locations')).data,
    enabled,
    staleTime: 5 * 60 * 1000,
  });
  if (!enabled) return null;
  return (data ?? []).map((l) => ({ value: l.id, label: l.name }));
}
