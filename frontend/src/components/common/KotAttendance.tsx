import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import { useLang } from '../../context/LanguageContext';

/**
 * KOT（King of Time）勤怠の取得 — the approver's view of what the attendance system
 * says about the days this application claims.
 *
 * 申請後、承認者が情報を取得する. It is evidence from a second system that the applicant
 * cannot edit: did they clock in, physically where (the punch carries GPS), and does
 * KOT's own record agree it was a 出張 day.
 *
 * ── IT SHOWS, IT DOES NOT JUDGE ──────────────────────────────────────────────
 * No automatic verdict and no GPS-distance rule. A point 2km from the stated
 * destination means nothing without a threshold, and inventing one is how a
 * verification feature starts being confidently wrong in both directions. Same
 * philosophy as the duplicate notice: put the facts side by side, let the approver
 * decide.
 *
 * Fetched on a button rather than on load — every call spends a slice of KOT's
 * company-wide quota (500 per 5 minutes, shared by everyone), so it happens when an
 * approver actually wants it.
 */

interface KotTimeRecord {
  date: string; time: string; code?: string; name?: string;
  division?: string;
  latitude?: number; longitude?: number;
}
interface KotSchedule {
  status?: string; scheduleName?: string; holidayName?: string;
  message?: string; adminComment?: string; clockIn?: string; clockOut?: string;
}
interface KotWorking {
  workdayTypeName?: string; totalWork?: number; overtime?: number;
  late?: number; earlyLeave?: number; breakTime?: number;
  isError?: boolean; holidayName?: string;
}
interface KotDay {
  date: string;
  records: KotTimeRecord[];
  schedule: KotSchedule | null;
  working: KotWorking | null;
}
interface KotResult {
  state: 'ok' | 'blackout' | 'out_of_range';
  days: KotDay[];
  cached: boolean;
  fetched_at: string;
}

/** HH:mm from whatever KOT returns — it sends a full ISO timestamp with +09:00. */
function hhmm(t?: string): string {
  if (!t) return '';
  const m = /T(\d{2}:\d{2})/.exec(t);
  return m ? m[1] : t;
}

/** KOT reports durations in minutes; 450 means nothing at a glance, 7時間30分 does. */
function hm(mins?: number): string | null {
  if (mins == null || mins === 0) return null;
  const h = Math.floor(mins / 60), m = mins % 60;
  return h > 0 ? (m > 0 ? `${h}時間${m}分` : `${h}時間`) : `${m}分`;
}

/** Today in JST — the server and the viewer may both be elsewhere, but KOT is not. */
const todayJst = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

export default function KotAttendance({ applicationId }: { applicationId: string }) {
  const { lang } = useLang();
  const ja = lang !== 'en';
  const [result, setResult] = useState<KotResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  /* Cheap, no external call — lets the card omit itself entirely rather than render a
     button that could only ever fail. */
  const { data: status } = useQuery<{ kot_enabled: boolean }>({
    queryKey: ['kot', 'status'],
    queryFn: async () => (await apiClient.get('/kot/status')).data,
    staleTime: 5 * 60 * 1000,
  });

  const fetchKot = useMutation({
    mutationFn: async () => (await apiClient.get(`/kot/application/${applicationId}`)).data as KotResult,
    onSuccess: (d) => { setResult(d); setError(null); },
    onError: (err: any) => {
      setResult(null);
      setError(err?.response?.data?.error ?? (ja ? '勤怠の取得に失敗しました' : 'Failed to fetch'));
    },
  });

  if (!status?.kot_enabled) return null;

  return (
    <div className="rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-xs font-bold text-indigo-900">
          {ja ? 'KOT 勤怠記録' : 'King of Time attendance'}
        </p>
        <button
          type="button"
          onClick={() => fetchKot.mutate()}
          disabled={fetchKot.isPending}
          className="no-print flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/70 border border-white/90 text-indigo-700 hover:bg-white text-xs font-semibold disabled:opacity-50"
        >
          {fetchKot.isPending
            ? (ja ? '取得中…' : 'Fetching…')
            : (ja ? 'KOTから取得' : 'Fetch from KOT')}
        </button>
      </div>

      {error && <p className="text-[11px] text-red-600">⚠ {error}</p>}

      {/* A blackout is a normal condition, not a failure: KOT refuses reads
          08:30-10:00 and 17:30-18:30 JST. Say so plainly rather than showing an error
          the approver would report as a bug. */}
      {result?.state === 'blackout' && (
        <p className="text-[11px] text-amber-700 leading-relaxed">
          {ja
            ? '現在、KOTから勤怠情報を取得できない時間帯（8:30〜10:00／17:30〜18:30）です。時間帯を過ぎてから、再度お試しください。'
            : 'Attendance cannot be fetched from KOT during this time (8:30–10:00 / 17:30–18:30). Please try again after this period.'}
        </p>
      )}

      {result?.state === 'out_of_range' && (
        <p className="text-[11px] text-warmgray-600 leading-relaxed">
          {ja
            ? 'KOTが保持している期間（3年前〜1年後）外の日付のため、記録がありません。'
            : 'Outside the window King of Time keeps (3 years back, 1 year forward).'}
        </p>
      )}

      {result?.state === 'ok' && result.days.length === 0 && (
        <p className="text-[11px] text-warmgray-500">
          {ja ? '対象日の記録はありませんでした。' : 'No records for these dates.'}
        </p>
      )}

      {result?.state === 'ok' && result.days.length > 0 && (
        <>
          <ul className="space-y-1.5">
            {result.days.map((d) => (
              <li key={d.date} className="rounded-lg bg-white/70 border border-indigo-100 px-2.5 py-2">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <span className="text-[11px] font-bold text-warmgray-800 tabular-nums">{d.date}</span>
                  {d.schedule?.scheduleName && (
                    <span className="px-1.5 py-0.5 rounded-full bg-indigo-100 border border-indigo-200 text-[10px] font-bold text-indigo-800">
                      {d.schedule.scheduleName}
                    </span>
                  )}
                  {d.schedule?.holidayName && (
                    <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 border border-emerald-200 text-[10px] font-bold text-emerald-800">
                      {d.schedule.holidayName}
                    </span>
                  )}
                  {d.schedule?.status && (
                    <span className="text-[10px] text-warmgray-500">{d.schedule.status}</span>
                  )}
                  {/* KOT's own 打刻エラー flag — a missing 退勤, usually. Worth surfacing:
                      a day the attendance system itself considers incomplete is exactly
                      the day a claim against it deserves a second look. */}
                  {d.working?.isError && (
                    <span className="px-1.5 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-[10px] font-bold text-amber-800">
                      {ja ? '打刻エラー' : 'punch error'}
                    </span>
                  )}
                  {/* A future date has no punches because the day has not happened —
                      quite different from a past day where someone forgot to clock in.
                      Saying 打刻なし for both reads as a problem on a 出張伺い filed in
                      advance, which is the normal way a 稟議 is filed. */}
                  {d.records.length === 0 && (
                    <span className="text-[10px] text-warmgray-400">
                      {d.date > todayJst
                        ? (ja ? '未来の日付（記録はまだありません）' : 'future date — no records yet')
                        : (ja ? '打刻なし' : 'no punches')}
                    </span>
                  )}
                </div>

                {/* 申請時メッセージ — the route the person typed in KOT, e.g.
                    「社内→善通寺市→まんのう町→高知市ほてる」. Sits ABOVE the punches on
                    purpose: it is the one line that answers "where were they" at a
                    glance, so the approver reads it first and only opens 地図 when a
                    specific punch needs checking. */}
                {d.schedule?.message && (
                  <p className="mt-1 text-[11px] text-warmgray-800 font-medium break-words">
                    {d.schedule.message}
                  </p>
                )}

                {/* 打刻 — time, kind, and the GPS the punch carried. */}
                {d.records.length > 0 && (
                  <div className="mt-1 flex flex-col gap-0.5">
                    {d.records.map((r, i) => (
                      <div key={i} className="flex items-baseline gap-2 flex-wrap text-[11px]">
                        <span className="font-mono tabular-nums text-warmgray-700">{hhmm(r.time)}</span>
                        {r.name && <span className="text-warmgray-600">{r.name}</span>}
                        {r.division && (
                          <span className="text-[10px] text-warmgray-400">{r.division}</span>
                        )}
                        {r.latitude != null && r.longitude != null && (
                          <>
                            {/* A plain maps URL needs no API key — so this works even
                                though GOOGLE_MAPS_API_KEY is unset. */}
                            <a
                              href={`https://www.google.com/maps?q=${r.latitude},${r.longitude}`}
                              target="_blank" rel="noopener noreferrer"
                              className="text-ringo-600 hover:text-ringo-700 underline"
                            >
                              {ja ? '地図' : 'map'}
                            </a>
                            <span className="text-[10px] text-warmgray-400 tabular-nums">
                              {r.latitude.toFixed(5)}, {r.longitude.toFixed(5)}
                            </span>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {d.schedule?.adminComment && (
                  <p className="text-[10px] text-warmgray-500 break-words">
                    {ja ? '管理者コメント: ' : 'Admin: '}{d.schedule.adminComment}
                  </p>
                )}

                {/* 勤怠サマリ — only the numbers that are non-zero, so a plain day stays
                    one quiet line instead of a wall of 0分. */}
                {(d.working || d.schedule?.clockIn) && (
                  <div className="mt-1 flex items-baseline gap-2 flex-wrap text-[10px] text-warmgray-500">
                    {d.schedule?.clockIn && (
                      <span>
                        {ja ? '予定' : 'sched'} {hhmm(d.schedule.clockIn)}–{hhmm(d.schedule.clockOut)}
                      </span>
                    )}
                    {d.working?.workdayTypeName && <span>{d.working.workdayTypeName}</span>}
                    {hm(d.working?.totalWork)  && <span>{ja ? '労働' : 'work'} {hm(d.working?.totalWork)}</span>}
                    {hm(d.working?.breakTime)  && <span>{ja ? '休憩' : 'break'} {hm(d.working?.breakTime)}</span>}
                    {hm(d.working?.overtime)   && <span className="text-amber-700 font-semibold">{ja ? '残業' : 'OT'} {hm(d.working?.overtime)}</span>}
                    {hm(d.working?.late)       && <span className="text-amber-700">{ja ? '遅刻' : 'late'} {hm(d.working?.late)}</span>}
                    {hm(d.working?.earlyLeave) && <span className="text-amber-700">{ja ? '早退' : 'early'} {hm(d.working?.earlyLeave)}</span>}
                  </div>
                )}
              </li>
            ))}
          </ul>
          <p className="text-[10px] text-warmgray-400">
            {ja ? '取得' : 'Fetched'}: {new Date(result.fetched_at).toLocaleString(ja ? 'ja-JP' : 'en-US')}
            {result.cached && (ja ? '（キャッシュ）' : ' (cached)')}
          </p>
        </>
      )}
    </div>
  );
}
