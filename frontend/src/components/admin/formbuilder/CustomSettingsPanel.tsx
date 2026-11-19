/**
 * Builder settings for custom-renderer forms (schema.custom_settings) — the knobs an
 * admin may change without a deploy. Saved into BOTH phase schemas as a new version,
 * so already-submitted applications keep the rules they were filed under.
 *
 * Only differences from the default are stored: all modes ticked = `modes` unset.
 * The server re-validates against these (customForms/outing.ts outingSettings).
 */
import { MODES, MODE_META, type Mode } from '../../forms/transit/transitModel';
import { PLACE_KINDS, placeKindLabel, type OutingSettings, type PlaceKind } from '../../forms/outing/outingModel';

export type CustomSettings = OutingSettings;

function pick<T extends string>(all: readonly T[], current: T[] | undefined, v: T): T[] | undefined {
  const base = current?.length ? current : [...all];
  const next = base.includes(v) ? base.filter((x) => x !== v) : [...base, v];
  if (next.length === 0) return current;              // never "nothing allowed"
  return next.length === all.length ? undefined : all.filter((x) => next.includes(x));
}

export default function CustomSettingsPanel({ componentType, value, onChange, en }: {
  componentType: string | null | undefined;
  value: CustomSettings;
  onChange: (v: CustomSettings) => void;
  en: boolean;
}) {
  if (componentType !== 'outing') return null;
  const set = (patch: Partial<CustomSettings>) => {
    const next: CustomSettings = { ...value, ...patch };
    (Object.keys(next) as (keyof CustomSettings)[]).forEach((k) => next[k] === undefined && delete next[k]);
    onChange(next);
  };
  const modeOn = (m: Mode) => !value.modes?.length || value.modes.includes(m);
  const placeOn = (p: PlaceKind) => !value.places?.length || value.places.includes(p);
  const chip = (on: boolean) =>
    `rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${on ? 'bg-ringo-500 border-ringo-500 text-white' : 'bg-white/70 border-warmgray-200 text-warmgray-500 hover:border-ringo-300'}`;

  return (
    <div className="rounded-2xl border border-amber-200/70 bg-amber-50/40 p-4 space-y-4">
      <div>
        <p className="text-sm font-bold text-warmgray-800">{en ? 'Outing settings' : '外出設定'}</p>
        <p className="text-[11px] text-warmgray-500">
          {en ? 'Applies to new submissions (saved as a new version). Existing applications keep their rules.'
              : '新規の申請から反映されます（新バージョンとして保存）。提出済みの申請はそのままです。'}
        </p>
      </div>

      <div className="space-y-1.5">
        <span className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">{en ? 'Transport offered' : '選べる交通手段'}</span>
        <div className="flex flex-wrap gap-1.5">
          {MODES.map((m) => (
            <button key={m} type="button" aria-pressed={modeOn(m)} className={chip(modeOn(m))}
              onClick={() => set({ modes: pick(MODES, value.modes, m) })}>
              {en ? MODE_META[m].en : MODE_META[m].ja}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <span className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">{en ? 'Start / end places' : '出発・帰着地点の選択肢'}</span>
        <div className="flex flex-wrap gap-1.5">
          {PLACE_KINDS.map((p) => (
            <button key={p} type="button" aria-pressed={placeOn(p)} className={chip(placeOn(p))}
              onClick={() => set({ places: pick(PLACE_KINDS, value.places, p) })}>
              {placeKindLabel(p, en)}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex items-start gap-2 text-sm text-warmgray-700 cursor-pointer">
          <input type="checkbox" className="mt-0.5 w-4 h-4 accent-ringo-500" checked={value.evidence_required !== false}
            onChange={(e) => set({ evidence_required: e.target.checked ? undefined : false })} />
          <span>{en ? 'Route evidence required at settlement' : '精算時に経路の証左を必須にする'}</span>
        </label>
        <label className="flex items-start gap-2 text-sm text-warmgray-700 cursor-pointer">
          <input type="checkbox" className="mt-0.5 w-4 h-4 accent-ringo-500" checked={value.allowance !== false}
            onChange={(e) => set({ allowance: e.target.checked ? undefined : false })} />
          <span>{en ? 'Pay daily allowance (日当) at settlement' : '精算時に日当を支給する'}</span>
        </label>
      </div>
    </div>
  );
}
