/** 添付ファイル一括ダウンロード — slot accounting + entry names.  npx vitest run src/services/attachmentZip.test.ts */
import { describe, it, expect, vi } from 'vitest';

vi.mock('./driveService', () => ({ isDriveEnabled: () => false, getDriveDownloadStream: async () => null }));
import { acquireZipSlot, entryName, safeEntryName, ZIP_LIMITS } from './attachmentZip';

describe('acquireZipSlot', () => {
  it('one per user, MAX_ACTIVE server-wide, release frees exactly once', () => {
    const a = acquireZipSlot('u1');
    expect('release' in a).toBe(true);
    expect(acquireZipSlot('u1')).toEqual({ busy: 'user' });
    const held = [a];
    for (let i = 2; i <= ZIP_LIMITS.maxActive; i++) held.push(acquireZipSlot(`u${i}`));
    expect(acquireZipSlot('other')).toEqual({ busy: 'server' });
    const r = held[0] as { release: () => void };
    r.release(); r.release();                                   // idempotent: frees ONE slot
    const next = acquireZipSlot('other');
    expect('release' in next).toBe(true);
    expect(acquireZipSlot('another')).toEqual({ busy: 'server' });
    for (const h of [...held.slice(1), next]) (h as { release: () => void }).release();
  });
});

describe('entry names', () => {
  it('numbered, receipt no first, unsafe characters replaced, Japanese kept', () => {
    const f = { id: 'x', original_name: '領収書:3月/タクシー?.pdf', stored_path: null, drive_file_id: null, folder: '精算/', receipt_no: 'MR-2026-000004-002' };
    expect(entryName(f, 0)).toBe('精算/001_MR-2026-000004-002_領収書_3月_タクシー_.pdf');
    expect(safeEntryName('...hidden')).toBe('_hidden');
    expect(safeEntryName('   ')).toBe('file');
  });
});
