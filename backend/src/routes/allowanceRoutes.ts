import { Router, Request, Response } from 'express';
import { query } from '../config/db';
import { requireAuth } from '../middlewares/authMiddleware';

const router = Router();
router.use(requireAuth);

// GET /api/allowance-rates
// The caller's own 日当. `rates` is retained in the shape but always empty: role
// rates no longer exist as a concept (ロールの廃止), and returning the old table
// would let a cached client render it as if it were still editable.
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userRes = await query(
      `SELECT daily_allowance_rate FROM users WHERE id = $1`,
      [req.user!.id],
    );
    /* Dated changes (migration 140) — the 交通費精算 form previews each entry at the
       rate on its 日付. Display only: the server recomputes on submit. */
    const hist = await query(
      `SELECT to_char(effective_from, 'YYYY-MM-DD') AS effective_from, amount
         FROM user_daily_rates WHERE user_id = $1 ORDER BY effective_from`,
      [req.user!.id],
    );

    res.json({
      rates: [],
      user_daily_rate: (userRes.rows[0]?.daily_allowance_rate as number | null) ?? null,
      history: hist.rows,
    });
  } catch (err) {
    console.error('[allowance] fetch failed:', err);
    res.status(500).json({ error: '日当レートの取得に失敗しました' });
  }
});

/* PATCH /allowance-rates/:role was REMOVED.
   日当 is per user now (ロールの廃止, migration 103). That handler edited
   allowance_rates and then backfilled every user holding the role, so it was both
   writing a value nothing reads for money AND overwriting the personal 日当 an admin
   had just set. The UI for it (AllowanceTab) is deleted; leaving the route would
   leave a way to silently reset people's pay.

   GET stays: it reports the caller's own rate, and `rates` is now always empty so an
   old cached client cannot render a stale role table as if it were editable. */

export default router;
