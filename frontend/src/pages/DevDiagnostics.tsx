/**
 * /dev/diagnostics — email-gated dev panel. Use the app normally, then open this and
 * hit コピー; paste the report into the chat.
 *
 * Answers three questions:
 *   1. Which live cache keys does NO SSE handler invalidate?  → stale-data bugs
 *   2. Did an SSE event actually arrive for the action I just did?
 *   3. Which endpoints are slow or called too often?          → perf work
 *
 * Data is collected passively by src/dev/devDiagnostics.ts from the moment the app
 * loads, so navigate around first — the report covers this whole session.
 */
import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import Layout from '../components/common/Layout';
import { useAuth } from '../context/AuthContext';
import { DEV_EMAIL } from './DevI18n';
import {
  buildReport, getSseLog, getTimings, getUncoveredKeys,
  listDays, deleteDay, deleteAllDays, flushNow, type DaySummary,
} from '../dev/devDiagnostics';

export default function DevDiagnostics() {
  // EVERY hook runs before the access guard below. `user` is null while auth loads, so a
  // guard placed above the hooks would render a different number of hooks on the second
  // pass and React would throw "Rendered more hooks than during the previous render".
  const { user } = useAuth();
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [, force] = useState(0);
  const [days, setDays] = useState<DaySummary[]>([]);

  // Persist first so today's file includes everything up to this moment. In an effect,
  // not in render — writing to localStorage during render is a side effect.
  useEffect(() => { flushNow(); setDays(listDays()); }, []);

  const refresh = () => { flushNow(); setDays(listDays()); force((n) => n + 1); };

  const download = (d: string) => {
    const blob = new Blob([buildReport(qc, d)], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ringo-diagnostics-${d}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const copy = async () => {
    flushNow();
    await navigator.clipboard.writeText(buildReport(qc));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (!user || user.email?.toLowerCase() !== DEV_EMAIL) {
    return <Navigate to="/dashboard" replace />;
  }

  const uncovered = getUncoveredKeys(qc);
  const sse = getSseLog();
  const timings = getTimings();
  const slow = [...timings].sort((a, b) => (b.total ?? b.browserMs) - (a.total ?? a.browserMs)).slice(0, 15);

  return (
    <Layout title="Dev Diagnostics">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex items-end justify-between gap-3 flex-wrap">
          <div>
            <p className="section-title mb-0">DEV DIAGNOSTICS</p>
            <p className="text-xs text-warmgray-500 mt-1">
              アプリを普通に操作したあと、ここを開いてコピーしてください。
            </p>
          </div>
          <div className="flex gap-2">
            <button onClick={refresh} className="btn-outline text-xs">再読み込み</button>
            <button onClick={copy} className="btn-primary text-xs">
              {copied ? '✓ コピーしました' : 'レポートをコピー'}
            </button>
          </div>
        </div>

        {/* 1. Coverage gaps — the important one */}
        <div className="card space-y-2">
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${uncovered.length ? 'bg-amber-500' : 'bg-emerald-500'}`} />
            <p className="section-title mb-0">1. SSEハンドラが無いキャッシュキー ({uncovered.length})</p>
          </div>
          <p className="text-[11px] text-warmgray-400">
            これらは変更されても自動更新されません（＝リロードするまで古い表示になる可能性）。
            すべてのキーが対象外とは限りません（一度しか読まないデータは正常）。
          </p>
          {uncovered.length === 0 ? (
            <p className="text-xs text-emerald-600">すべてカバー済み</p>
          ) : (
            <ul className="text-xs font-mono space-y-1">
              {uncovered.map((k) => (
                <li key={k} className="px-2 py-1 rounded bg-amber-50 border border-amber-200/60 text-amber-800">{k}</li>
              ))}
            </ul>
          )}
        </div>

        {/* 2. SSE event log */}
        <div className="card space-y-2">
          <p className="section-title mb-0">2. 受信したSSEイベント ({sse.length})</p>
          <p className="text-[11px] text-warmgray-400">
            操作した直後にここが増えなければ、そのアクションはSSEを発火していません。
          </p>
          {sse.length === 0 ? (
            <p className="text-xs text-warmgray-400">まだ受信していません</p>
          ) : (
            <ul className="text-xs font-mono space-y-1 max-h-64 overflow-y-auto">
              {sse.slice(0, 40).map((e, i) => (
                <li key={i} className="flex gap-3 px-2 py-1 rounded bg-white/60 border border-white/80">
                  <span className="text-warmgray-400">{new Date(e.at).toLocaleTimeString()}</span>
                  <span className="font-bold text-warmgray-800">{e.event}</span>
                  <span className="text-warmgray-400">{e.keys.length} keys</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* 3. Slowest requests */}
        <div className="card space-y-2">
          <p className="section-title mb-0">3. 遅いリクエスト ({timings.length} 件計測)</p>
          <p className="text-[11px] text-warmgray-400">
            total = サーバー内時間。db/redis/app の内訳で原因が分かります（app が大きい＝Node側）。
            値が空欄の場合は Server-Timing ヘッダーが見えていません（別オリジン）。
          </p>
          {slow.length === 0 ? (
            <p className="text-xs text-warmgray-400">計測データなし</p>
          ) : (
            <table className="w-full text-xs font-mono">
              <thead><tr className="text-warmgray-400 text-left">
                <th>total</th><th>db</th><th>redis</th><th>app</th><th>browser</th><th>endpoint</th>
              </tr></thead>
              <tbody>
                {slow.map((t, i) => (
                  <tr key={i} className="border-t border-white/40">
                    <td className={`py-1 font-bold ${(t.total ?? 0) > 300 ? 'text-red-600' : 'text-warmgray-700'}`}>
                      {t.total ?? '-'}
                    </td>
                    <td>{t.db ?? '-'}</td><td>{t.redis ?? '-'}</td><td>{t.app ?? '-'}</td>
                    <td className="text-warmgray-400">{t.browserMs}</td>
                    <td className="truncate max-w-[280px]">{t.url}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* 4. Daily files — download then delete */}
        <div className="card space-y-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="section-title mb-0">4. 日別ファイル ({days.length})</p>
            {days.length > 0 && (
              <button
                onClick={() => { if (confirm('全ての診断データを削除しますか？')) { deleteAllDays(); refresh(); } }}
                className="text-xs font-semibold text-red-500 hover:text-red-700"
              >
                全て削除
              </button>
            )}
          </div>
          <p className="text-[11px] text-warmgray-400">
            データは日ごとに保存されます（{days.length ? '' : 'まだありません。'}最新{5}日分のみ保持し、古い日は自動削除）。
            ダウンロードして貼り付けたあと、削除してください。
          </p>
          {days.length === 0 ? (
            <p className="text-xs text-warmgray-400">保存データなし</p>
          ) : (
            <table className="w-full text-xs">
              <thead><tr className="text-warmgray-400 text-left">
                <th>日付</th><th>リクエスト</th><th>SSE</th><th>サイズ</th><th></th>
              </tr></thead>
              <tbody>
                {days.map((d) => (
                  <tr key={d.day} className="border-t border-white/40">
                    <td className="py-1.5 font-mono font-semibold text-warmgray-800">{d.day}</td>
                    <td className="tabular-nums">{d.timings}</td>
                    <td className="tabular-nums">{d.sse}</td>
                    <td className="tabular-nums text-warmgray-400">{(d.bytes / 1024).toFixed(0)} KB</td>
                    <td className="text-right">
                      <button onClick={() => download(d.day)} className="text-ringo-500 hover:text-ringo-700 font-semibold mr-3">
                        ダウンロード
                      </button>
                      <button
                        onClick={() => { deleteDay(d.day); refresh(); }}
                        className="text-warmgray-400 hover:text-red-500"
                      >
                        削除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </Layout>
  );
}
