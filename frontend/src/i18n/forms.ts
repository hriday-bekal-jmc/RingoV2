const forms = {
  ja: {
    form_loading:          'フォームを読み込み中...',
    form_load_error:       'フォームの読み込みに失敗しました。ページをリロードしてください。',
    field_name:            '氏名',
    draft_hint:            '※ 下書きは後で編集・提出できます',
    pending_hint:          '※ 一時保存した内容は再提出するまで承認者には表示されません',
    pending_saved:         '一時保存しました',
    pending_discarded:     '一時保存を破棄しました',
  },
  en: {
    form_loading:          'Loading form...',
    form_load_error:       'Failed to load form. Please reload the page.',
    field_name:            'Full Name',
    draft_hint:            '※ Drafts can be edited and submitted later',
    pending_hint:          '※ Saved edits stay private until you resubmit',
    pending_saved:         'Saved for later',
    pending_discarded:     'Saved edits discarded',
  },
} as const;

export default forms;
