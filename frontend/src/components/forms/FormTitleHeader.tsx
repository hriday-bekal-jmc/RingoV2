/**
 * The "which form am I filling in?" header at the top of an entry form.
 *
 * It used to live inline inside DynamicForm, which meant any CUSTOM renderer
 * swapped in for a template lost it — 交通費精算 uses TransportationForm and showed
 * no form name at all, so the reported 「作成画面を開いたときに何の申請かわからない」.
 * Shared here so both renderers show the same thing and a third one cannot miss it.
 *
 * The name goes through `templateLabel`, the same helper Dashboard, History and
 * FormSelector use, so an English user sees the English name. The inline version
 * printed `title_ja` directly and stayed Japanese in EN.
 */
import { useLang } from '../../context/LanguageContext';
import { templateLabel } from '../../config/templateLabels';

interface Props {
  /** Template code (e.g. TRANSPORT_EXPENSE). Optional — Settlement builds a
   *  pseudo-template that has none, and templateLabel falls back to the title. */
  code?: string;
  /** The DB Japanese title. */
  titleJa: string;
  /** The DB English title, preferred over the hardcoded label map. */
  titleEn?: string | null;
  /** Small line under the name — the phase, or the template's description. */
  subtitle?: string | null;
}

export default function FormTitleHeader({ code, titleJa, titleEn, subtitle }: Props) {
  const { lang } = useLang();
  return (
    <div className="border-b border-white/30 pb-5">
      <h2 className="text-xl font-bold text-warmgray-800">
        {templateLabel(code, lang, titleJa, titleEn)}
      </h2>
      {subtitle && (
        <p className="text-xs text-warmgray-400 mt-1 uppercase tracking-wide font-medium">
          {subtitle}
        </p>
      )}
    </div>
  );
}
