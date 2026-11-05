/**
 * 重複チェック — 「同じ日付の申請があります」, shown before a submission that covers a day
 * the applicant already filed. A warning, never a block: the confirm button is enabled
 * from the start and the reason is optional — a same-day claim is often legitimate (a
 * trip in the morning, an unrelated client visit at night), and making people argue their
 * way past it would just teach them to click through without reading.
 *
 * One component for every submit path: 新規申請, and a 下書き submitted from 申請履歴 or
 * its detail page (those used to skip the warning entirely).
 */
import ConfirmDialog from './ConfirmDialog';
import DuplicateList, { type DuplicateHit } from './DuplicateList';
import { useLang } from '../../context/LanguageContext';

export default function DuplicateWarningDialog({ hits, note, onNoteChange, onConfirm, onCancel }: {
  /** null = closed. */
  hits: DuplicateHit[] | null;
  note: string;
  onNoteChange: (v: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { lang } = useLang();
  return (
    <ConfirmDialog
      isOpen={hits !== null}
      title={lang === 'en' ? 'A application already covers this date'
                           : '同じ日付の申請があります'}
      message={lang === 'en'
        ? 'You have already filed an application covering one of these days. Check it is not the same claim, then submit if it is separate work.'
        : '同じ日を含む申請をすでに提出しています。二重申請でないかご確認のうえ、別件であればそのまま提出してください。'}
      confirmLabel={lang === 'en' ? 'Submit anyway' : 'このまま提出する'}
      confirmClass="btn-mustard"
      cancelLabel={lang === 'en' ? 'Go back' : '戻って確認する'}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className="space-y-2">
        <DuplicateList hits={hits ?? []} />
        <div>
          <p className="text-[11px] font-semibold text-warmgray-600 mb-1">
            {lang === 'en' ? 'Reason (optional — shown to the approver)'
                           : '理由（任意・承認者に表示されます）'}
          </p>
          <input
            value={note}
            onChange={(e) => onNoteChange(e.target.value)}
            maxLength={500}
            placeholder={lang === 'en' ? 'e.g. a separate visit the same afternoon'
                                       : '例）午後に別件で訪問したため'}
            className="input w-full text-sm"
          />
        </div>
      </div>
    </ConfirmDialog>
  );
}
