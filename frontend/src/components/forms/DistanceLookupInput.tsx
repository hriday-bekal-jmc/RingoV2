/**
 * 通勤距離の取得 — fetch the route distance and offer it, never impose it.
 *
 * ── THE KEY MAY NOT EXIST, AND THAT IS A NORMAL STATE ────────────────────────
 * GOOGLE_MAPS_API_KEY is optional and is currently unset. So this asks the server
 * once whether the lookup is available and, when it is not, renders a short note
 * instead of a button. 通勤距離 beside it stays an ordinary number field the
 * applicant types into — which is exactly what they do today, so an absent key
 * costs nothing and breaks nothing.
 *
 * ── IT WRITES THE DISTANCE, NEVER THE ALLOWANCE ──────────────────────────────
 * 通勤手当 is a `computed` field driven by a formula over the distance. Writing it
 * here would be overwritten on the next recompute — the trap AiFileReaderInput
 * documents for AI-extracted totals. So this sets `home_distance` and lets the
 * allowance follow.
 *
 * ── CONFIRM, THEN APPLY ──────────────────────────────────────────────────────
 * The result is staged and shown before it replaces anything, the same shape
 * AiFileReaderInput uses: an automatic value silently overwriting something the
 * user typed is the complaint that produced 「AI自動をしてからでないと…」.
 */
import { useEffect, useState } from 'react';
import type { UseFormSetValue } from 'react-hook-form';
import apiClient from '../../services/apiClient';
import { useLang } from '../../context/LanguageContext';
import ZoneOutline, { type ZoneShape } from '../common/ZoneOutline';

/** 住宅手当 エリア地図 returned with a 直線距離 lookup (display only — the server re-decides エリア on save). */
interface HousingZoneView extends ZoneShape {
  home: { lat: number; lng: number }; office: { lat: number; lng: number }; inside: boolean; link: string | null;
}

function ZoneMini({ z, en }: { z: HousingZoneView; en: boolean }) {
  return (
    <div className="rounded-xl border border-surface-200 bg-white/80 p-2 flex items-center gap-2.5">
      <ZoneOutline zone={z} w={120} h={90} pins={[{ ...z.office, tone: 'office' }, { ...z.home, tone: 'home' }]} />
      <div className="text-[11px] leading-snug space-y-1 min-w-0">
        <p className={`font-bold ${z.inside ? 'text-ringo-700' : 'text-warmgray-700'}`}>
          {z.inside ? (en ? 'Inside the area (short distance)' : 'エリア内（近距離）') : (en ? 'Outside the area (long distance)' : 'エリア外（遠距離）')}
        </p>
        <p className="text-warmgray-400 flex flex-wrap gap-x-2">
          <span className="whitespace-nowrap"><span className="text-ringo-600">●</span> {en ? 'Home' : '自宅'}</span>
          <span className="whitespace-nowrap"><span className="text-warmgray-700">■</span> {en ? 'Office' : '会社'}</span>
        </p>
        {z.link && (
          <a href={z.link} target="_blank" rel="noopener noreferrer" className="font-semibold text-ringo-600 hover:text-ringo-700 underline">
            {en ? 'Open the area map ↗' : 'エリア地図を開く ↗'}
          </a>
        )}
      </div>
    </div>
  );
}

interface DistanceField {
  name: string;
  /** Field holding the home address to measure from. */
  source_address_field?: string;
  /** Field holding WALK | BICYCLE | DRIVE. */
  source_mode_field?: string;
  /** Field holding USE | AVOID — 有料道路 (車 only, 通勤変更届 migration 139). */
  source_toll_field?: string;
  /** Field holding a 勤務地 id — 変更後の勤務地 (migration 142); empty = own office. */
  source_location_field?: string;
  /** The number field this fills — the distance, never the allowance. */
  target_distance_field?: string;
  /** 'STRAIGHT' = 直線距離 (住宅手当's エリア, migration 153): ignores mode and 有料道路. */
  distance_basis?: 'ROUTE' | 'STRAIGHT';
}

interface Props {
  field:     DistanceField;
  setValue:  UseFormSetValue<Record<string, unknown>>;
  /** Current values of the source fields, watched by the parent. */
  address?:  string;
  mode?:     string;
  /** 有料道路: 'AVOID' asks for a toll-free route. Only sent for DRIVE. */
  toll?:     string;
  /** 変更後の勤務地 id: measure to that office instead of the applicant's own. */
  location?: string;
  disabled?: boolean;
}

export default function DistanceLookupInput({ field, setValue, address, mode, toll, location, disabled }: Props) {
  const { lang } = useLang();
  const [enabled, setEnabled] = useState<boolean | null>(null);   // null = still asking
  const [loading, setLoading] = useState(false);
  const [result, setResult]   = useState<{ km: number; office?: string; mapUrl?: string; zone?: HousingZoneView | null } | null>(null);
  const [err, setErr]         = useState<string | null>(null);
  /* The route a 反映 came from. Kept after the result box closes so the applicant can
     still open the map before submitting; dropped once the inputs describe another
     route. The approver's copy is the server-built 経路地図 on the detail page. */
  const [applied, setApplied] = useState<{ km: number; mapUrl?: string; zone?: HousingZoneView | null } | null>(null);

  /* A staged distance belongs to the mode / 有料道路 it was measured with. Changing
     either makes it a different route — drop it rather than let it be applied. */
  useEffect(() => { setResult(null); setApplied(null); }, [mode, toll, location, address]);

  /* One cheap call, no external request behind it. Failing to answer is treated as
     "off": a form that offers a button it cannot honour is worse than one that
     quietly expects a typed number. */
  useEffect(() => {
    let cancelled = false;
    apiClient.get('/commute/status')
      .then((r) => { if (!cancelled) setEnabled(!!r.data?.maps_enabled); })
      .catch(() => { if (!cancelled) setEnabled(false); });
    return () => { cancelled = true; };
  }, []);

  const fetchDistance = async () => {
    if (!address?.trim()) {
      setErr(lang === 'en' ? 'Enter the home address first' : '先に自宅住所を入力してください');
      return;
    }
    setLoading(true); setErr(null); setResult(null);
    try {
      const straight = field.distance_basis === 'STRAIGHT';
      const m = mode || 'DRIVE';
      if (!straight && m === 'DRIVE' && field.source_toll_field && !toll) {
        setErr(lang === 'en' ? 'Choose whether toll roads are used first' : '先に有料道路の利用有無を選択してください');
        return;
      }
      const r = await apiClient.post('/commute/distance', straight
        ? { address: address.trim(), basis: 'STRAIGHT', ...(location ? { location_id: location } : {}) }
        : { address: address.trim(), mode: m, avoid_tolls: m === 'DRIVE' && toll === 'AVOID',
            ...(location ? { location_id: location } : {}) });
      setResult({ km: r.data.distance_km, office: r.data.office_name, mapUrl: r.data.map_url || undefined, zone: r.data.housing_zone ?? null });
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErr(msg ?? (lang === 'en' ? 'Lookup failed' : '距離の取得に失敗しました'));
    } finally {
      setLoading(false);
    }
  };

  const apply = () => {
    if (!result || !field.target_distance_field) return;
    setValue(field.target_distance_field as never, result.km as never,
      { shouldDirty: true, shouldValidate: true });
    setApplied(result.mapUrl || result.zone ? { km: result.km, mapUrl: result.mapUrl, zone: result.zone } : null);
    setResult(null);
  };

  /* Unavailable, or still asking — say so once and stay out of the way. The note is
     not an error style: nothing has gone wrong. */
  if (enabled === false) {
    return (
      <p className="text-[11px] text-warmgray-400 leading-snug">
        {lang === 'en'
          ? 'Automatic distance lookup is not configured. Enter the distance manually.'
          : '距離の自動取得は未設定です。通勤距離を手入力してください。'}
      </p>
    );
  }
  if (enabled === null) return null;

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={fetchDistance}
        disabled={disabled || loading}
        className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-ringo-200 bg-ringo-50/30 px-3 py-2 text-xs font-semibold text-ringo-600 hover:bg-ringo-50 disabled:opacity-40 transition-colors"
      >
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z" />
        </svg>
        {loading
          ? (lang === 'en' ? 'Measuring…' : '取得中…')
          : (lang === 'en' ? 'Fetch distance' : '距離を取得')}
      </button>

      {err && <p className="text-[11px] text-red-600 leading-snug">{err}</p>}

      {applied && !result && (
        <p className="text-[11px] leading-snug text-warmgray-500">
          {lang === 'en' ? `Applied ${applied.km} km` : `${applied.km} km を反映済み`}
          {applied.mapUrl && (<>{'・'}<a href={applied.mapUrl} target="_blank" rel="noopener noreferrer"
             className="font-semibold text-ringo-600 hover:text-ringo-700 underline">
            {lang === 'en' ? 'Check the route on the map ↗' : '地図で経路を確認 ↗'}
          </a></>)}
        </p>
      )}
      {applied?.zone && !result && <ZoneMini z={applied.zone} en={lang === 'en'} />}

      {result && (
        /* Staged, not applied. The applicant sees what will be written, and to
           where, before anything replaces a number they may have typed. */
        <div className="rounded-xl border border-ringo-200/70 bg-white/80 p-2.5 space-y-1.5">
          <p className="text-xs text-warmgray-700">
            <span className="font-bold tabular-nums text-sm">{result.km}</span> km
            {result.office && (
              <span className="text-[11px] text-warmgray-400">（{result.office}まで）</span>
            )}
          </p>
          {result.zone && <ZoneMini z={result.zone} en={lang === 'en'} />}
          {result.mapUrl && (
            <p className="text-[11px] leading-snug">
              <a href={result.mapUrl} target="_blank" rel="noopener noreferrer"
                 className="font-semibold text-ringo-600 hover:text-ringo-700 underline">
                {lang === 'en' ? 'Check the route on the map ↗' : '地図で経路を確認 ↗'}
              </a>
              <span className="block text-warmgray-400 mt-0.5">
                {lang === 'en'
                  ? 'The map route is for reference; the distance is the shortest route.'
                  : '地図の経路は参考表示です。距離は最短経路で計算しています。'}
              </span>
            </p>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={apply}
              className="flex-1 rounded-lg bg-ringo-500 text-white text-[11px] font-bold py-1.5 hover:bg-ringo-600 transition-colors">
              {lang === 'en' ? 'Use this' : '反映する'}
            </button>
            <button type="button" onClick={() => setResult(null)}
              className="rounded-lg border border-warmgray-200 text-warmgray-500 text-[11px] px-2.5 py-1.5 hover:bg-warmgray-50 transition-colors">
              {lang === 'en' ? 'Dismiss' : '閉じる'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
