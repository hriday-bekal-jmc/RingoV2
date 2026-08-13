/* ===========================================================================
   100: 承認条件に「対象部署」を追加 — 条件の AND 合成
        Approval conditions: an optional department scope, so a rule can be
        "this criterion AND only inside these departments".

   WHY
   A condition row holds exactly ONE criterion (condition_type + condition_value),
   and rows OR together — the longest surviving chain wins per phase. There was
   therefore no way to express a rule that needs two facts at once. The real
   requirement that exposed this:

       「保健のSM未満と美容は、5以降不要」
        (在宅勤務申請 / 事務所閉鎖時・早出・作業延長)

   「美容は…」 is a plain DEPT_IN and already works. 「保健のSM未満」 is
   department AND role. Expressed with the old model it had to become a bare
   ROLE_IN of every role under 副部長 — which would also shorten the route for
   総務部 / JMC / DX事業推進室 / 企画推進室 staff of the same rank. Nobody asked
   for that, and the people it would silently remove are approvers.

   WHAT dept_scope IS
   A PRE-FILTER, not a criterion: CSV of department ids. NULL (the default, and
   every existing row) = the rule applies in every department, exactly as before.
   When set, the rule is considered only for applicants in one of those
   departments; the criterion then decides as usual.

     dept_scope = 保健情報部  +  ROLE_IN(副部長（月次）…一般)   →  「保健のSM未満」

   Deliberately NOT a general condition tree. Every requirement on the form list
   ANDs a criterion with a department, and the whole feature is one nullable
   column plus one fail-closed clause in matchesCondition. A rule engine can be
   built the day something needs OR of two non-department facts.

   WHY IT IS SAFE BY DEFAULT
   A condition SHORTENS the approval chain, so the paired code fails closed like
   every other branch there: dept_scope set + applicant department unknown = no
   match = the full route runs. An incomplete user record can never remove an
   approver. Same reasoning as the DEPT_NOT_IN / ROLE_NOT_IN fix in 098.

   Paired code change: services/approvalChainService.ts (matchesCondition),
   routes/admin/templatesRouter.ts (conditions GET/PUT), schemas/adminSchemas.ts.

   Re-runnable. Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

ALTER TABLE approval_conditions
  ADD COLUMN IF NOT EXISTS dept_scope TEXT;

COMMENT ON COLUMN approval_conditions.dept_scope IS
  'CSV of department ids this rule is limited to. NULL = every department. Pre-filter ANDed with condition_type/condition_value.';

/* No backfill: NULL already means "all departments", so every existing rule
   keeps its current behaviour. No index either — conditions are read by
   template_id and there are a handful of rows per template. */
