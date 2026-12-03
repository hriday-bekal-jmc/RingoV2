/**
 * 外出届 申請／精算の差分 — the structural twin of utils/settlementDiff.ts.
 *
 * settlementDiff compares flat fields by name; a 外出届 body is days → 外出 → visits /
 * legs, so "a day was added" or "a leg's amount moved" needs its own walk. Pure: no React,
 * no API, pinned by outingModel.test.ts.
 *
 * ── MATCHING ────────────────────────────────────────────────────────────────
 * By stable id: seedOutingSettlement keeps the 稟議 ids, so every item in the 精算 knows
 * what it was copied from. Settlements seeded before that change got fresh ids; for those
 * the walk falls back to day by date, then 外出 / visit / leg by position — good enough to
 * read, and it only applies to records that already exist.
 *
 * ── WHAT COUNTS AS 変更 ──────────────────────────────────────────────────────
 * Only when the 稟議 side HAD a value and it differs. 申請 allows route and amount to be
 * blank (精算時に入力可), so filling them in at 精算 is the normal flow, not a change —
 * marking it would light up every leg and bury the real changes.
 * 証左 and 日当 exist only at 精算 and are not compared.
 */
import { modeMeta, placeLabel, legFare, dayLabel, companionNames, yen, type OutingData, type Day, type Outing, type Visit, type Leg } from './outingModel';
import { singleEnd } from '../transit/transitModel';

export type Mark = 'new' | 'changed';
/** What a changed item was at 稟議, in display words. */
export interface LegWas { mode?: string; route?: string; fare?: string }
export interface OutingDiff {
  days:    Map<string, { mark: Mark; was?: string }>;
  outings: Map<string, { mark: Mark; was?: string }>;
  visits:  Map<string, { mark: Mark; was?: string }>;
  legs:    Map<string, { mark: Mark; was?: LegWas }>;
  /** 稟議 items with no 精算 counterpart. */
  removed: { ja: string; en: string }[];
  changed: number;
  added:   number;
}

const routeText = (l: Leg) => (singleEnd(l) ? l.from : `${l.from || '—'} → ${l.to || '—'}`);
const placeKey = (o: Outing) => `${o.start.kind}:${o.start.name ?? ''}|${o.end.kind}:${o.end.name ?? ''}`;
const flags = (l: Leg) => [l.shinkansen, l.express, l.highway_bus, l.highway].map(Boolean).join();
const nth = (i: number) => '①②③④⑤⑥⑦⑧⑨⑩'[i] ?? String(i + 1);

/** Pair settlement items with ringi items: by id first, then — legacy records only — by
 *  `fallback` key among the rest. With ids preserved a positional fallback would pair a
 *  NEW leg with a REMOVED one and report 変更 instead of 新規 + 削除. */
function pair<T extends { id: string }>(ringi: T[], settle: T[], fallback: ((t: T, i: number) => string) | null): Map<T, T> {
  const out = new Map<T, T>();
  const left = new Set(ringi);
  const byId = new Map(ringi.map((r) => [r.id, r]));
  for (const s of settle) {
    const r = byId.get(s.id);
    if (r && left.has(r)) { out.set(s, r); left.delete(r); }
  }
  if (!fallback) return out;
  settle.forEach((s, i) => {
    if (out.has(s)) return;
    const k = fallback(s, i);
    const r = [...left].find((x) => fallback(x, ringi.indexOf(x)) === k);
    if (r) { out.set(s, r); left.delete(r); }
  });
  return out;
}

export function outingDiff(ringi: OutingData, settle: OutingData): OutingDiff {
  const d: OutingDiff = { days: new Map(), outings: new Map(), visits: new Map(), legs: new Map(), removed: [], changed: 0, added: 0 };
  const mark = <V>(m: Map<string, V>, id: string, v: V & { mark: Mark }) => { m.set(id, v); if (v.mark === 'new') d.added++; else d.changed++; };
  const rm = (ja: string, en: string) => d.removed.push({ ja, en });

  /* Legacy = seeded before ids were kept: not one day id survives. */
  const legacy = !settle.days.some((sd) => ringi.days.some((rd) => rd.id === sd.id));
  const pos = legacy ? <T,>(_x: T, i: number) => `#${i}` : null;
  const days = pair<Day>(ringi.days, settle.days, legacy ? (x, i) => x.date || `#${i}` : null);
  for (const sd of settle.days) {
    const rd = days.get(sd);
    if (!rd) { mark(d.days, sd.id, { mark: 'new' }); continue; }    // whole day added: its contents are implied
    /* A moved date and a changed 同行者 are both day-level: one mark, both shown as 稟議's values. */
    const dayWas: string[] = [];
    if (rd.date && rd.date !== sd.date) dayWas.push(dayLabel(rd.date, false));
    if (companionNames(rd) !== companionNames(sd)) dayWas.push(`同行者：${companionNames(rd) || 'なし'}`);
    if (dayWas.length) mark(d.days, sd.id, { mark: 'changed', was: dayWas.join(' ／ ') });

    const outs = pair<Outing>(rd.outings, sd.outings, pos);
    for (const so of sd.outings) {
      const ro = outs.get(so);
      if (!ro) { mark(d.outings, so.id, { mark: 'new' }); continue; }
      if (placeKey(ro) !== placeKey(so)) {
        mark(d.outings, so.id, { mark: 'changed', was: `${placeLabel(ro.start, false)} → ${placeLabel(ro.end, false)}` });
      }
      const vis = pair<Visit>(ro.visits, so.visits, pos);
      for (const sv of so.visits) {
        const rv = vis.get(sv);
        if (!rv) { mark(d.visits, sv.id, { mark: 'new' }); continue; }
        const nameMoved = rv.name.trim() && rv.name.trim() !== sv.name.trim();
        const purposeMoved = rv.purpose.trim() && rv.purpose.trim() !== sv.purpose.trim();
        if (nameMoved || purposeMoved) mark(d.visits, sv.id, { mark: 'changed', was: [rv.name, rv.purpose].filter((x) => x.trim()).join(' ／ ') });
      }
      for (const rv of ro.visits) if (![...vis.values()].includes(rv)) {
        rm(`${dayLabel(rd.date, false)} 外出${nth(rd.outings.indexOf(ro))} 訪問先「${rv.name || '—'}」`,
           `${dayLabel(rd.date, true)} outing ${rd.outings.indexOf(ro) + 1}: visit "${rv.name || '—'}"`);
      }

      so.segments.forEach((ss, si) => {
        const rs = ro.segments[si];
        const rlegs = (rs?.legs ?? []).filter((l) => l.mode || l.from || l.to || l.fare !== '');
        const legs = pair<Leg>(rlegs, ss.legs, pos);
        for (const sl of ss.legs) {
          const rl = legs.get(sl);
          if (!rl) {
            if (sl.mode || sl.from || sl.to || sl.fare !== '') mark(d.legs, sl.id, { mark: 'new' });
            continue;
          }
          const was: LegWas = {};
          if (rl.mode && (rl.mode !== sl.mode || flags(rl) !== flags(sl))) was.mode = modeMeta(rl.mode).ja;
          if ((rl.from || rl.to) && (rl.from !== sl.from || rl.to !== sl.to)) was.route = routeText(rl);
          if (rl.fare !== '' && legFare(rl) !== legFare(sl)) was.fare = yen(legFare(rl));
          if (Object.keys(was).length) mark(d.legs, sl.id, { mark: 'changed', was });
        }
        for (const rl of rlegs) if (![...legs.values()].includes(rl)) {
          rm(`${dayLabel(rd.date, false)} 外出${nth(rd.outings.indexOf(ro))} 経路${si + 1}: ${modeMeta(rl.mode).ja} ${routeText(rl)}`,
             `${dayLabel(rd.date, true)} outing ${rd.outings.indexOf(ro) + 1} route ${si + 1}: ${modeMeta(rl.mode).en} ${routeText(rl)}`);
        }
      });
    }
    for (const ro of rd.outings) if (![...outs.values()].includes(ro)) {
      rm(`${dayLabel(rd.date, false)} 外出${nth(rd.outings.indexOf(ro))}`, `${dayLabel(rd.date, true)} outing ${rd.outings.indexOf(ro) + 1}`);
    }
  }
  for (const rd of ringi.days) if (![...days.values()].includes(rd)) rm(`訪問日 ${dayLabel(rd.date, false)}`, `Date ${dayLabel(rd.date, true)}`);
  d.changed += d.removed.length;   // a removal is a change; the chip reads 変更 n件
  return d;
}

/** 差分のみ表示: does this day / 外出 carry any mark (itself or inside)? */
export function dayMarked(diff: OutingDiff, day: Day): boolean {
  return d(diff.days, day.id) || day.outings.some((o) => outingMarked(diff, o));
}
export function outingMarked(diff: OutingDiff, o: Outing): boolean {
  return d(diff.outings, o.id) || o.visits.some((v) => d(diff.visits, v.id))
    || o.segments.some((s) => s.legs.some((l) => d(diff.legs, l.id)));
}
const d = (m: Map<string, unknown>, id: string) => m.has(id);
