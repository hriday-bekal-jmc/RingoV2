// Rate limiters for sensitive endpoints. In-memory store is fine on a
// single backend instance; behind multiple replicas, switch to a Redis
// store (rate-limit-redis) so counters are shared.

import rateLimit from 'express-rate-limit';

// Login + OAuth callback — block credential stuffing / brute force
export const authLimiter = rateLimit({
  windowMs: 60 * 1000,        // 1 minute
  limit:    10,               // 10 attempts/min/IP
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'ログイン試行が多すぎます。1分後に再度お試しください。' },
});

// Uploads — limit per-user storage flooding
export const uploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit:    60,               // 60 files/min/IP (after auth, but IP still useful)
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'アップロード数が多すぎます。1分後に再度お試しください。' },
});

// Generic mutation routes — broad protection on POST/PATCH/DELETE
export const mutationLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit:    300,
  skip:     (req) => ['GET', 'HEAD', 'OPTIONS'].includes(req.method),
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'リクエストが多すぎます。少し待ってから再度お試しください。' },
});

// 通勤距離の自動計算 — every call costs money at Google, so this is tighter than the
// other limiters. A user needs one lookup per application; 20/min leaves room for
// retyping an address without leaving a loop able to run up a bill.
export const distanceLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit:    20,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: '距離の取得が多すぎます。1分後に再度お試しください。' },
});

// KOT（King of Time）勤怠取得 — same reasoning as distanceLimiter, but the budget is
// not money, it is KOT's own quota: 500 requests per 5 minutes PER COMPANY, shared by
// everyone. One approver in a retry loop could lock the integration out for the whole
// office, so this is tighter than anything else here. An approver needs one fetch per
// application, and the result is cached afterwards.
export const kotLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit:    10,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: '勤怠の取得が多すぎます。1分後に再度お試しください。' },
});

// 添付ファイル一括ダウンロード (ZIP) — a heavy request (every file of an application
// through the server). Concurrency is capped separately (services/attachmentZip.ts);
// this only stops a click-loop.
export const zipLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit:    10,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: '一括ダウンロードが多すぎます。しばらくしてから再度お試しください。' },
});

// AI読み取り（Gemini）— billed per call (two model calls per read). A user reads one
// receipt at a time; 20/min allows re-reads without letting a loop run up a bill.
export const ocrLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit:    20,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'AI読み取りが多すぎます。1分後に再度お試しください。' },
});
