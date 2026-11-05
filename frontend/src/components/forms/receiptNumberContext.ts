import { createContext, useContext } from 'react';

/**
 * 領収書番号 by file id (migration 143) — supplied by the page that loaded the
 * application (its `files[].receipt_no`), read by the file chips in every read view.
 * Empty by default: views without it simply show 「ファイル 1」 as before.
 */
export const ReceiptNumberContext = createContext<ReadonlyMap<string, string>>(new Map());

export const useReceiptNumbers = () => useContext(ReceiptNumberContext);

/** The /api/files/<uuid> id inside a file URL, lower-case, or null. */
export const fileIdOf = (url: string): string | null =>
  /\/api\/files\/([0-9a-f-]{36})/i.exec(url)?.[1].toLowerCase() ?? null;
