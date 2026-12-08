import { useQuery } from '@tanstack/react-query';
import apiClient from '../services/apiClient';

/** One 距離別通勤手当 band. `min_km` inclusive, `max_km` exclusive, null = and above. */
export interface CommuteBand {
  id:         string;
  min_km:     number;
  max_km:     number | null;
  amount_yen: number;
}

export interface WorkLocation {
  id:             string;
  code:           string;
  name:           string;
  /** 会社所在地 — the destination the Google Maps distance lookup measures to. */
  office_address: string | null;
  /** 支給上限額 (yen/month). */
  cap_yen:        number;
  sort_order:     number;
  user_count:     number;
  bands:          CommuteBand[];
  /** 住宅手当 for this rule version (153; エリア地図 160). null values = 未設定. */
  housing?:       {
    near_yen: number | null; far_yen: number | null;
    /** 近距離 zone snapshot — polygons of [lng, lat]. */
    zone: { polygons: { name: string; outer: [number, number][]; holes: [number, number][][] }[] } | null;
    zone_source: string | null; zone_fetched_at: string | null;
  };
}

/**
 * 勤務地 and their 通勤手当 bands, in one payload.
 *
 * Reference data, so it follows useRoles exactly — ETag-backed with a 5-minute
 * staleTime, refreshed instantly by the ADMIN_REF_UPDATED SSE event. Read by both
 * the 通勤 admin tab and the Users tab's 勤務地 filter, which is why it is a hook
 * and not local state in either.
 */
export function useWorkLocations(versionId?: string | null) {
  /* versionId: a 通勤ルールの改定 (migration 141) — caps and bands as of that version.
     Omitted = the version in effect today. Key stays under ['admin','work-locations']
     so the SSE `commute` scope still invalidates every version at once. */
  return useQuery<WorkLocation[]>({
    queryKey:  ['admin', 'work-locations', versionId ?? 'current'],
    queryFn:   async () => (await apiClient.get(
      `/admin/work-locations${versionId ? `?version=${encodeURIComponent(versionId)}` : ''}`)).data,
    staleTime: 5 * 60 * 1000,
    gcTime:    10 * 60 * 1000,
  });
}
