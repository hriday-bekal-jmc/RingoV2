import { Request, Response, NextFunction } from 'express';
import { MulterError } from 'multer';

export class HttpError extends Error {
  status: number;
  details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.details = details;
  }
}

export const errorHandler = (
  err: Error | HttpError,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  if (err instanceof HttpError) {
    res.status(err.status).json({
      error: err.message,
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }
  // Upload limits — the user must see WHY, not "Internal server error".
  if (err instanceof MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'ファイルサイズは20MBまでです'
      : err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT' ? '一度に添付できるのは10ファイルまでです'
      : 'アップロードに失敗しました';
    res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg });
    return;
  }
  console.error('[error]', err);
  res.status(500).json({ error: 'Internal server error' });
};

export const asyncHandler = (
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
) => (req: Request, res: Response, next: NextFunction): void => {
  Promise.resolve(fn(req, res, next)).catch(next);
};
