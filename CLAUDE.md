# RINGO — project context

Japanese enterprise workflow app: employees submit 申請 (applications), they travel an
approval route (稟議 → 精算 → 精算管理 → 確認), then accounting pays and closes them.
Everything is **form-driven** — forms are data (JSON schemas), not code, so admins add
fields and routes without a deploy.

**Language:** UI is Japanese-first with an English toggle (`useLang()` → `lang === 'en'`).
Domain terms are used verbatim in code and comments: 稟議 (ringi = prior approval),
精算 (settlement/reimbursement), 精算管理 (accounting/settlement management),
確認 (acknowledgment/circulation), 差し戻し (return), 却下 (reject), 振込日 (transfer date).

---

## Stack

| | |
|---|---|
| **Backend** | Node + TypeScript, Express 5, PostgreSQL (`pg`), Redis (`ioredis`), Zod validation, argon2, JWT in httpOnly cookie |
| **Frontend** | React + TypeScript + Vite, TanStack Query v5, react-hook-form, react-router, Tailwind, framer-motion, @dnd-kit (form builder), react-window |
| **Async** | BullMQ workers (`worker:csv`, `worker:outbox`), node-cron schedules |
| **Integrations** | Google Drive (file storage via service account), Gemini (OCR/AI field extraction), nodemailer, Google Chat webhooks |
| **Realtime** | SSE (`/api/events`) fed by a transactional outbox + Redis pub/sub |

Commands: `npm run dev | build | typecheck | test | migrate` in `backend/` and `frontend/`.
**Always run `npx tsc --noEmit` in both after changes.**

---

## Core data models

### 1. Forms are versioned data
`form_templates` (canonical, editable) + `form_template_versions` (immutable snapshots).
`applications.template_version_id` **locks** each application to the schema it was
submitted under; detail/settlement pages read the locked version
(`COALESCE(locked, active)`).

> **INVARIANT — version locking.** A migration that *retrofits* an existing form must
> patch the canonical row **and every version**. Filtering `WHERE is_active = TRUE`
> silently leaves already-submitted applications on the old schema. This caused a real
> bug (058) where `copy_from` was set active-only, so settlement copy did nothing.
> Pattern to follow: 058, 082, 083, 085 — targeted `jsonb_agg` CASE by field name,
> guarded with `jsonb_typeof(...->'fields') = 'array'`, each SET wrapped in
> `COALESCE(jsonb_set(...), original)` (an empty fields array makes `jsonb_agg` NULL and
> violates NOT NULL).

Field props that drive behaviour (set in the form builder, stored in the schema JSON):

| Prop | Effect |
|---|---|
| `row_role` (subject/amount/note) + `row_compare_with` | what shows in list rows; settlement-over-ringi, amber when different |
| `amount_field` | the single headline value per phase — approval page chip **and** accounting amount. One per schema, single-select in the builder |
| `detail_visibility` (auto/always/hidden) | detail & approval pages hide empty / condition-off fields; `always` keeps a required "no" visible |
| `money` | number renders `40,000円` — live comma input, 円 suffix, same on detail/approval |
| `auto_number` | repeat-group row numbering; text → `001` (editable to a/b/c), number → `1,2,3` |
| `copy_from` | settlement field copies from this ringi field ("申請内容をコピー") |
| `copy_keep` | whether the value carries over on "copy as new application" |
| `count_field` | user_picker auto-fills a sibling count (参加人数) |
| `subtotal_by` | repeat_group: 日付ごとの小計 — number columns summed per value of this column, table under the rows (input live + every read view via `RepeatGroupDisplay`). Display only; grand total still via `sum_target`. `utils/repeatSubtotals.ts`. 在宅勤務申請 (migration 155) |
| `formula` / `sum_target` / `computed` | auto-calculated numbers (also recomputed server-side — client values are untrusted) |
| `subject_template` | 件名の自動作成: the input stays but is optional; if left empty the server builds a 件名 from `{field}` placeholders into `form_data._subject_auto` (never into the field). Read views use `withAutoSubject` (detail grid/header, lists, search, PDF). `services/subjectTemplate.ts` + `utils/subjectAuto.ts`. Builder: 件名の自動作成 box. Migration 151 set it on 7 forms. `subject_auto_only` (入力欄を表示しない) hides the input — server drops any sent value, always generates. A 件名 hidden by its `conditional_on` gets none (one per 申請区分 on the 接待・会議 form). 157 = prod's real forms |

### 2. Approval routes = slots × patterns
- `approval_slots` — the catalog, in **4 phases** (`slot_type`).
- `approval_patterns` + `approval_pattern_slots` — which slots a pattern activates.
- `user_approval_slots` (per applicant) — **who** fills each slot for that applicant. Nothing else: the 部署デフォルト fallback (`dept_approval_slots`) and the pre-slot route model (`approval_routes`, `applications.route_id`) were removed in 159 — a removed screen must take its backend with it.
- `form_template_patterns` — which patterns a form may use.

| Phase | slot_type | Action |
|---|---|---|
| 承認 | `RINGI` | 承認 / 差し戻し / 却下 |
| 精算 | `SETTLEMENT` | 承認 / 差し戻し / 却下 |
| 精算管理 | `SETTLE_MGR` | **確認 only**, non-blocking |
| 確認必須 | `CONFIRM` | **確認 only**, non-blocking |

`buildChain()` stamps `SETTLE_MGR` and `CONFIRM` as `action_type='CONFIRM'` — one line that
makes them acknowledge-only everywhere. Flow:

```
承認1..6 → 稟議承認済
精算1..6 → 精算承認済 ──→ 精算管理一覧 (accounting: 振込日/金額)   ← fires BEFORE the acks
            ├ 精算管理    確認, stays open
            └ 確認必須1-3 確認, stays open
振込日入力 → 完了     (acks may still be open, and remain actionable)
```

> **INVARIANTS — routes.**
> - **Authority comes from the route, not the role.** Being assigned a slot is what lets
>   you approve. `can_approve` only controls whether approval *menus* show.
> - Acknowledgment steps never block stage finalization (`stageStillBlocked` ignores
>   `action_type='CONFIRM'`).
> - An owed 確認 stays visible **and actionable** on 精算承認済/完了 —
>   `services/stepGate.ts`. Otherwise 精算管理 can never reach the page where their work
>   happens, and the task sticks in 確認依頼 forever. REJECTED/CANCELLED excluded.
> - A late ack must never drag 完了 back to 精算承認済 (`notFinalizedYet` guard).
> - A missing approver in a slot is **skipped**, not fatal. There is no
>   "skip through the applicant" trimming — that was removed; a user in their own route
>   acts as a normal approver.
> - `step_order` encodes the resubmit round in its hundreds digit (round 1 = 101+). Show
>   sequential badge numbers, and render only the latest round.
> - **One authority gate.** Every action path (approve / proxy / return / reject / bulk)
>   resolves through `resolveActingAuthority` in `middlewares/authz.ts`, which returns the
>   `acted_as` to persist and writes the `OUT_OF_ROUTE_APPROVAL` audit row for overrides.
>   Approve used to hand-roll its own check: admin overrides went unaudited and 全社承認
>   could return/reject but not approve. Never add a second gate.
> - **Provenance is stored, never derived.** `approval_steps`: `approver_id` = who was
>   required, `acted_by` = who acted, `acted_as` = `SELF | PROXY | ADMIN | APPROVE_ALL`
>   (migration 092). Computing `acted_by <> approver_id` at read time would relabel history
>   whenever someone's admin flag changes — an audit trail must not change its story.
>   UI: `components/common/ActedAs.tsx` (one place, so 代理承認 looks the same everywhere).
> - **Every `audit_logs` insert sets `actor_id`.** Several paths used to leave it NULL and put
>   the id in `metadata.actor` instead; 監査ログ (`admin/auditRouter.ts`, last admin tab) reads
>   both so old rows are not anonymous, but new code must fill the column.

### 3. Permissions = capability × scope
Single resolver: **`backend/src/services/capabilities.ts` → `can(actor, cap)`**. Order:
`is_admin` → explicit **DENY** → explicit ALLOW → role flag → false.

| Capability | Meaning |
|---|---|
| `can_approve` | show approval menus (not authority) |
| `can_settle` | 精算管理アクセス — accounting page + read apps that entered the settlement pipeline |
| `can_admin` | 管理者パネル: view everything + day-to-day edits. **Cannot** grant permissions or create admins, **delete anything** (`blockDelegatedDeletes` on both `/api/admin` routers), toggle 有効/無効, or modify an admin account (guard on `/users/:id`) |
| `can_view_all` | 全社閲覧 — read everything, no actions |
| `can_approve_all` | legacy 全社承認 — now **read-only** (toggle hidden). Acting on someone else's step = env `MASTER_ADMIN_EMAILS` only (管理者代行, audited `OUT_OF_ROUTE_APPROVAL`; each login → `MASTER_ADMIN_LOGIN` audit + Chat post to `MASTER_ADMIN_LOGIN_WEBHOOK`). `is_admin` alone cannot act on others' routes. |

Per-user rows in `user_capability_overrides` are **tri-state**: no row = inherit the role,
`ALLOW` = grant, `DENY` = revoke despite the role. The UI shows the *effective* value and
stores only differences from the role.

> **INVARIANTS — authz.**
> - Pass the **whole actor** (`req.user`), never loose fields. `cap_overrides` is a
>   required key on the authz `Actor` type precisely because two call sites once forgot an
>   optional `capOverrides` argument and per-user grants silently did nothing.
> - **Scope ≠ capability.** Visibility is relationship-based (applicant, on the route,
>   or accounting for settlement-stage records). Department-wide read was deliberately
>   removed — do not reintroduce it.
> - `requireSuperAdmin` (true `is_admin`, never satisfiable by an override) guards the
>   `is_admin` field, `PUT /users/:id/capability-overrides`, and
>   `PATCH /role-permissions/:role`. Otherwise a delegated admin self-promotes.
> - `is_admin` is absolute; a DENY cannot create a half-admin.
> - Files are gated by `assertCanReadApp` and **never** redirect to a Drive URL.
>   Downloads (`?download=1`) and the 一括ダウンロード ZIP use the same gate; the ZIP only
>   includes files whose `uploaded_files.application_id` is that application, so a
>   pasted file URL in form_data cannot pull in someone else's file.
> - **差し戻し一時保存 (`applications.pending_edit`, migration 150) is the applicant's
>   private work copy.** The detail SELECT returns it only when `applicant_id = $user`;
>   approvers keep seeing exactly what they returned. Both resubmits clear it inside
>   their transaction. Never read it into form_data/settlement_data anywhere else.

### 4. Freshness — four layers
| Layer | Covers |
|---|---|
| **SSE push** (outbox → Redis → `SSEProvider`) | any change made *through the API* |
| **ETag → 304** (`middlewares/referenceRevalidation.ts`) | cheap "anything new?" for org metadata |
| **Redis cache** (role perms, admin ref, SWR dashboards) | keeps the check off Postgres |
| **staleTime** (5 min on ETag-backed reference data) | migrations / direct SQL |

> **THE RULE:** SSE events are emitted by application code. **A migration or direct SQL
> write runs no code, so no event can fire.** Every "why is it stale / clearing storage
> fixed it" bug traced to this or to one of:
> - The React Query cache is **persisted to localStorage**; a stale snapshot paints
>   *before* any request. Exclusion strings must equal `queryKey[0]` exactly — they once
>   held names that matched nothing (`accountingApps` vs real `accountingSettlements`).
> - An SSE event existed but didn't invalidate the right keys.
> - A `useEffect` re-seeding form state on every query result, wiping in-progress edits.
>   **Seed local edit state once; revalidation must never clobber an open form.**
> - Stale **code** (old JS bundle) — no data layer fixes that: `index.html` must be
>   `no-cache` + invalidated on deploy. See `CACHING.md`.

`Cache-Control: no-store` applies to all `/api` except a narrow whitelist of non-personal
org metadata. Application/settlement data must never sit in a browser disk cache.

---

## Conventions & gotchas

- **Prod forms ≠ local forms.** Admins build forms on prod in the builder (e.g. `TMPL_B929ABBD` 接待交際費・会議内容確認書, `REMOTE_WORK_COPY` 在宅【詳細版】, `SALARY_BANK.subject2`), so a migration written against local codes/field names can hit an inactive form. Before a form migration: on prod `node scripts/export-forms.cjs`, locally `npx tsx scripts/import-prod-forms.ts <json> [--apply]` (dry run by default), then target the codes/names prod actually uses.
- **Migrations are numbered and run manually** (`backend/migrations/NNN_*.sql`, 161 so far). **159 is the exception to the order rule:** it drops tables the OLD code reads, so deploy the code first, then run 159.
  **Run migrations before/with the code deploy** — shipping code that expects a column
  produces "production-only" bugs (hit twice: `roles.sort_order`, capability CHECK).
  Verify every migration with a `BEGIN; \i migration; <assertions>; ROLLBACK;` dry-run
  against local dev before shipping. Keep them idempotent (`IF NOT EXISTS`, re-runnable
  UPDATEs).
- **SQL files must be paste-safe**: no `\` meta-commands, use `/* */` not `--`
  (a pasted file that loses newlines breaks otherwise). See `backend/scripts/perf-check.sql`.
- **Measure before optimising.** Real numbers here: API endpoints 3–25 ms with `db=0`
  (Redis); the actual bottleneck was a Drive thumbnail proxy at **~860 ms**. Tools:
  `backend/scripts/perf-check.sql` (read-only, no superuser needed — prints planning vs
  execution) and the `Server-Timing` middleware.
- **Never let an error render as "no data".** Check `isError` **before** `isEmpty` — an
  errored query also has zero rows. Shared UI: `components/common/QueryState.tsx`.
- Shared read renderer: `components/forms/DetailFieldGrid.tsx` (detail, approval modal,
  admin modal) so all read views agree. `dense` mode (提出前の確認 preview) = tighter spacing, same col_span grid as the form.
- Amounts recomputed server-side in `applyComputedFormData` — client values untrusted.
  The headline amount is ONE rule, `pickAmount` (`services/settlementAmount.ts`): amount_field → formula → … ; it
  looks inside `field_group`s (not repeat_groups). A form whose amount sat in a group used to read 0.
- Files stream through the API (`fileRoutes`) for authz; Drive thumbnails are Redis-cached.
  The ZIP (`services/attachmentZip.ts`) is streamed, uncompressed, one Drive file at a
  time, max 2 jobs server-wide / 1 per user (in-process — fine for the single pm2 fork;
  move the slot counter to Redis if the API ever runs >1 process), capped at 200 files /
  500 MB, with `X-Accel-Buffering: no` so nginx doesn't spool it to the small prod disk.
- **住宅手当 (入社時申請, migrations 153 + 160)**: `housing_allowance_rules` per rule version ×
  勤務地 (近距離円 / 遠距離円 + **エリア地図** `zone`, all nullable = 未設定), edited in 管理者パネル → 通勤.
  エリア = is 現住所 **inside the 勤務地's zone polygon** (drawn by 総務 in Google My Maps; admin pastes
  the link → server downloads the KML via its `mid`, or uploads the KML) — a road-shaped cut-out,
  not a km circle. Stored as a SNAPSHOT (re-fetch is explicit) so editing the My Map never reprices
  anyone. The server locates 現住所 itself (`getHomePoint`, same cached Routes call as 直線距離) —
  never trust a client point/エリア. `services/housingZone.ts` (KML parse + point-in-polygon, vitest)
  + `housingAllowance()` in `commuteRates.ts`; computeContext sets `_housing_allowance` +
  `housing_area` only on records carrying `housing_allowance`. Only area → amount for now: the
  policy's 上限 − 通勤手当, 1年目/2年目以降, 扶養外同居人 −7,000 are deliberately NOT built (user: only if needed).
- **PDF (`components/print/ApplicationPrint.tsx`)**: 決裁結果 = final outcome only
  (`finalDecision` in `utils/printApprovals.ts`) — 却下 with who/when/理由, 取り消し,
  承認, 完了 + 振込日. Never print 差し戻し rounds or any comment other than the final
  却下理由 / 取り消し理由. **受領欄** (blank 受領日 / 受領者氏名 / 押印, for cash handed over):
  schema-level `print.receipt` (builder 設定 → PDFに受領欄を印刷), printed only once 稟議 is
  approved (APPROVED / PENDING_SETTLEMENT / SETTLEMENT_APPROVED / COMPLETED). 祝い金 = migration 156.
- **精算管理一覧 defaults 最終承認日 to 先月 — that is the requirement, not a bug.** It
  means a just-approved settlement is not in the default view until the range is changed.
  Do not "fix" it.

---

## Working style (user preferences)

- **Explain the plan, get confirmation, then code** for anything non-trivial. The user
  often replies with design corrections — expect to iterate on the plan.
- Stop after each phase so they can test; quality over speed.
- Investigate with real data/measurements instead of guessing; say plainly when a previous
  diagnosis was wrong.
- Modes frequently active: **caveman** (terse prose, code stays normal) and **ponytail**
  (laziest working solution; reuse what exists; delete over add; mark deliberate
  shortcuts with a `ponytail:` comment; leave one runnable check for non-trivial logic).
- Design language: warm palette — terracotta/coral sidebar, cream background, mustard
  accents; logo is a red apple outline with an arrow leaf.

---

## Known open items

1. **Testing instrumentation — remove when testing ends** (both self-documenting):
   - `backend/src/middlewares/requestTiming.ts` — Server-Timing header + slow-request log.
     Remove it and its 4 wiring sites: `grep -rn "TEMP diagnostic" backend/src`.
   - `frontend/src/dev/` + `frontend/src/pages/DevDiagnostics.tsx` — the `/dev/diagnostics`
     panel: SSE-coverage gaps (which live query keys **no** handler invalidates), slow
     requests, chattiest endpoints, and per-day downloadable files in localStorage
     (`ringo_diag_*`, 5-day retention). Exact removal steps are in the header comment of
     `devDiagnostics.ts` — it also has to be unwired from `SSEProvider`, `lazyPages.ts`
     and `App.tsx`.
2. Thumbnails are only cached after first view — warming them at upload would fix the
   first-view cost.
3. `frontend/src/pages/DevI18n.tsx` + `/api/dev` are dev-only; remove for production.
4. **AI extraction into repeat groups — deferred, decided not urgent.** `ai_file_reader`
   fills only *flat* targets (`target_date_field`, `target_amount_field`,
   `extract_fields[{target,hint}]`) via one `setValue` per hint, so it cannot turn one
   uploaded sheet into *N* repeat-group rows. 走行計算 (MILEAGE) is entered manually for
   now. When it's wanted, build it as an **extension of the existing reader** rather than a
   second mechanism: `geminiService` gains a tabular prompt returning an array of row
   objects, and `AiFileReaderInput` appends rows to the target group (a `target_group`
   prop + per-column hints). Generalise it — any form with a 明細 group should be able to
   declare which columns AI fills. Do **not** point AI at a `computed` total: `SumWatcher`
   recomputes from the rows and would overwrite it.
