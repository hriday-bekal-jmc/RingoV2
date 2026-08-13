/* ===========================================================================
   101: ひな形ごとの承認ルート条件を投入
        The route cut-offs from the 今後のひな形パターン sheet, as data.

   Requires 100 (approval_conditions.dept_scope).

   ── 「5以降不要」 IS NOT ALWAYS 承認4 ──────────────────────────────────────
   The note means 「承認5 以降は不要」, and a cut-off INCLUDES its stop slot, so the
   stop is the last slot the form's route activates BEFORE 承認5. That slot differs
   per pattern, because the patterns do not all activate the same slots:

     稟議のみ（総務要承認）    承認1,2,3,4,5,6            -> 承認3? no: 承認4
     稟議のみ（総務承認不要）   承認1,2,3,   5,6            -> 承認3   (承認4 is NOT in it)
     稟議→精算（購入）        承認1,2,2.5, 4,5,6         -> 承認4

   Pointing 事務所閉鎖時 / 遅刻・早退 at 承認4 would have produced a rule that never
   fires — 承認4 is not in 稟議のみ（総務承認不要）, so the chain never reaches it and
   the cut-off is simply never applied. The admin UI now warns about exactly this
   (「打ち切り先スロットが現在のルートに含まれていない」); the correct stop is 承認3.

   ── BOTH PHASES ─────────────────────────────────────────────────────────────
   A cut-off truncates its OWN phase only, so a form with a 精算 phase needs a second
   rule for it. 立替精算申請 therefore gets 承認4 AND 精算4 with the same threshold.
   精算管理・確認必須 are acknowledge-only and are never truncated by another phase's
   rule, so they keep running — which is the point: accounting still gets the record.

   ── 「保健のSM未満」 ────────────────────────────────────────────────────────
   Department AND role, which is what dept_scope (migration 100) exists for. SM =
   副部長 SUB_MANAGER, so the roles are everything ranked below it, read from the
   roles table rather than hardcoded — with ADMIN excluded, since it sits at
   sort_order 99 as a flag, not a rank. This is a SNAPSHOT: a role added later is not
   joined automatically, and the rule must be re-checked if the org chart changes.

   ── 「GMどまり」 NEEDS AN UNCONDITIONAL RULE, SO ALWAYS IS ADDED HERE ────────
   出張伺い stops at GM in both phases — GM holds 承認2 and 精算3. That is not an
   exception for some applicants, it is the form's route, and every existing condition
   type needs a trigger (an amount, a department, a role). There was no way to say
   「常に」.

   Rather than fake it — AMOUNT_GTE 0 is always true, and would have sat in the admin
   screen reading 「金額が 0円 以上のとき」 for a rule that has nothing to do with money —
   condition_type gains ALWAYS. It is one CHECK value, one `return true` branch in
   matchesCondition, and one registry entry in the admin UI, and it says what it means.

   The alternative was a dedicated approval pattern, which is the right home for an
   unconditional route. It was not taken because 出張伺い shares 稟議→精算（購入以外）
   with レクリエーション費・接待交際費・会議内容確認書, so shortening the pattern would
   shorten those too, and giving 出張伺い its own pattern is a change to the form's route
   rather than to its conditions. A cut-off is reversible with one DELETE; a re-pointed
   pattern is not. Move it to a pattern later if 出張伺い needs a different shape.

   ── NOT INCLUDED, AND WHY ───────────────────────────────────────────────────
   * 在宅勤務申請 (REMOTE_WORK) — 「保健のSM未満と美容は5以降不要」 has nothing to cut:
     its route 稟議のみ（総務）activates 承認3 と 承認4 only. There is no 承認5, so the
     rule is already satisfied for everyone. Adding it would create a rule that reads
     as doing something and does nothing.
   * 休暇申請 (LEAVE_REQUEST 有休・代休・特別休暇) — has NO approval pattern assigned,
     so it has no route to shorten. Assign a pattern first, then add the 美容 rule the
     same way 遅刻・早退 has it here.

   Re-runnable: every INSERT is guarded by NOT EXISTS on the rule's identity.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

/* ALWAYS — a cut-off that needs no trigger. Paired code: matchesCondition in
   services/approvalChainService.ts, the zod enum in schemas/adminSchemas.ts, and the
   CONDITION_TYPES registry in the admin UI. */
ALTER TABLE approval_conditions DROP CONSTRAINT IF EXISTS approval_conditions_condition_type_check;
ALTER TABLE approval_conditions ADD CONSTRAINT approval_conditions_condition_type_check
  CHECK (condition_type IN
    ('AMOUNT_LT','AMOUNT_GTE','DEPT_IN','DEPT_NOT_IN','ROLE_IN','ROLE_NOT_IN','ALWAYS'));

/* 立替精算申請【AD】 — 1万円未満なら5以降不要（稟議・精算の両方） */
INSERT INTO approval_conditions (template_id, condition_type, condition_value, stop_at_slot_id)
SELECT ft.id, 'AMOUNT_LT', '10000', s.id
  FROM form_templates ft, approval_slots s
 WHERE ft.code = 'EXPENSE_CLAIM'
   AND s.slot_code IN ('ringi_4', 'settle_4')
   AND NOT EXISTS (
     SELECT 1 FROM approval_conditions ac
      WHERE ac.template_id = ft.id AND ac.condition_type = 'AMOUNT_LT'
        AND ac.condition_value = '10000' AND ac.stop_at_slot_id = s.id
   );

/* 備品／消耗品購入申請 — 1万円未満なら5以降不要（稟議のみ・総務要承認は承認4まで） */
INSERT INTO approval_conditions (template_id, condition_type, condition_value, stop_at_slot_id)
SELECT ft.id, 'AMOUNT_LT', '10000', s.id
  FROM form_templates ft, approval_slots s
 WHERE ft.code = 'SUPPLIES_PURCHASE'
   AND s.slot_code = 'ringi_4'
   AND NOT EXISTS (
     SELECT 1 FROM approval_conditions ac
      WHERE ac.template_id = ft.id AND ac.condition_type = 'AMOUNT_LT'
        AND ac.condition_value = '10000' AND ac.stop_at_slot_id = s.id
   );

/* 美容決済部は5以降不要 — 事務所閉鎖時・早出・作業延長 / 遅刻・早退
   Both run 稟議のみ（総務承認不要）, whose slots are 承認1,2,3,5,6: the stop is 承認3. */
INSERT INTO approval_conditions (template_id, condition_type, condition_value, stop_at_slot_id)
SELECT ft.id, 'DEPT_IN', d.id::text, s.id
  FROM form_templates ft, approval_slots s, departments d
 WHERE ft.code IN ('OFFICE_OVERTIME', 'TARDINESS')
   AND s.slot_code = 'ringi_3'
   AND d.name = '美容決済部'
   AND NOT EXISTS (
     SELECT 1 FROM approval_conditions ac
      WHERE ac.template_id = ft.id AND ac.condition_type = 'DEPT_IN'
        AND ac.condition_value = d.id::text AND ac.stop_at_slot_id = s.id
   );

/* 保健情報部のSM（副部長）未満は5以降不要 — 事務所閉鎖時・早出・作業延長
   dept_scope ANDs the role list with the department; a bare role list would shorten the
   route for the same ranks in 総務部 / JMC / DX事業推進室 / 企画推進室 too. */
INSERT INTO approval_conditions
  (template_id, condition_type, condition_value, stop_at_slot_id, dept_scope)
SELECT ft.id, 'ROLE_IN', r.codes, s.id, d.id::text
  FROM form_templates ft, approval_slots s, departments d,
       LATERAL (
         SELECT string_agg(code, ',' ORDER BY sort_order) AS codes
           FROM roles
          WHERE code <> 'ADMIN'
            AND sort_order > (SELECT sort_order FROM roles WHERE code = 'SUB_MANAGER')
       ) r
 WHERE ft.code = 'OFFICE_OVERTIME'
   AND s.slot_code = 'ringi_3'
   AND d.name = '保健情報部'
   AND r.codes IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM approval_conditions ac
      WHERE ac.template_id = ft.id AND ac.condition_type = 'ROLE_IN'
        AND ac.stop_at_slot_id = s.id AND ac.dept_scope = d.id::text
   );

/* 出張伺い【BT】 — GMどまり。GM は承認2と精算3なので、両段階をそこで打ち切る。
   確認必須・精算管理 は確認のみで、他段階の条件では省略されないため残る。 */
INSERT INTO approval_conditions (template_id, condition_type, condition_value, stop_at_slot_id)
SELECT ft.id, 'ALWAYS', '1', s.id
  FROM form_templates ft, approval_slots s
 WHERE ft.code = 'BUSINESS_TRIP'
   AND s.slot_code IN ('ringi_2', 'settle_3')
   AND NOT EXISTS (
     SELECT 1 FROM approval_conditions ac
      WHERE ac.template_id = ft.id AND ac.condition_type = 'ALWAYS'
        AND ac.stop_at_slot_id = s.id
   );
