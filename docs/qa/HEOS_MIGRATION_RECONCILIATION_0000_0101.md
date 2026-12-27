# HEOS — Complete Migration Inventory & Reconciliation (`main`: `0000`–`0103`)

> **Audit Date:** 2026-12-27 | **Audited `main` Baseline:** `18dfc2b5` (post-`#320`–`#324` merge `612df77f`; `0000`–`0103`, `104` Drizzle files) | **Merged Unapplied Migrations:** `0102` (PR `#320`), `0103` (PR `#321`) | **DEV Target:** `ggfkhtmwiozknbfugdtj` | **Production:** `zkvstlhjrzvdsllasvsx` (untouched)
> **Scope:** Strictly read-only audit. Zero migrations executed, zero `drizzle-kit migrate` runs, zero manual tracking inserts. Migrations `0102` and `0103` are merged into `main` but remain **not applied** on DEV or Production.

## 1. Stream Inventory & Parity Summary
- **`drizzle/migrations/`**: `104` SQL files (`0000`–`0103`) with 1:1 tag parity in `drizzle/migrations/meta/_journal.json` (`idx` `0`–`103`, strictly increasing `when` timestamps, zero gaps or duplicate prefixes).
- **`supabase/migrations/`**: `145` SQL files (`126` Lovable-era UUID files + `19` descriptive timestamped files `20261124153000`–`20261227110000`).
- **Drizzle Snapshot Gap (`0102_snapshot.json` / `0103_snapshot.json`):** `drizzle/schema.ts` is intentionally left blank (`// auto-generated and intentionally left blank, do not edit`), and snapshots `0095`–`0101` are empty v7 schema-less stubs (`tables: {}`). Because valid schema-derived snapshots cannot be generated from `drizzle/schema.ts` or the existing chain, `0102_snapshot.json` and `0103_snapshot.json` are intentionally omitted rather than fabricated; valid snapshot generation / schema introspection remains a separate explicit task.
- **Drizzle Duplicate-Content Pairs (identical SHA-256):**
  - `0027_multi_property_branding_cash_whatsapp.sql` == `0028_enable_multi_property_branding_cash_whatsapp.sql`
  - `0044_multi_kitchen_food_ordering.sql` == `0046_multi_kitchen_food_ordering.sql`
  - `0045_pagarbook_hrms_suite.sql` == `0047_pagarbook_hrms_suite.sql`
  - `0067_activate_kitchen_batch4a.sql` == `0099_apply_pending_security_and_property_migrations.sql` (`SELECT 1;`)
- **No-op / Marker-Only Drizzle Files:** `0067`, `0075`, `0089` (records `0088`), `0091` (records `0090`), `0099` (`SELECT 1;`); plus `COMMENT ON` markers `0043`, `0054`, `0056`, `0060`, `0063`, `0065`.
- **Drizzle ↔ Supabase Parity Discrepancies:**
  - Missing from `supabase/migrations/` (`0080`–`0101`): `0080_disable_stay_sweep_and_guard_room_splits.sql`, `0081_create_voice_ai_foundation.sql`, `0082_optimize_voice_ai_foundation.sql`, `0084_restrict_voice_booking_verification_rpc_execute.sql`, plus no-ops `0089`, `0091`, `0099`.
  - Missing from `drizzle/migrations/`: `20261221193000_enforce_zero_value_booking_guard.sql` (`enforce_zero_value_booking_guard()`).
  - Minor comment/whitespace drift: `0087` vs `20261223110000` (2 lines), `0101` vs `20261227080000` (mirror header/comments). Exact SHA-256 parity holds for `0029`, `0083`, `0085`, `0086`, `0088`, `0090`, `0092`–`0098`, `0100`, `0102`, `0103`.

## 2. Historical & Core Ranges (`0000`–`0091`)

| Range | Key Objects & Capabilities | Source & DEV Status |
| :--- | :--- | :--- |
| `0000`–`0016` | Check-in assignment gate, anon restrictions, `handle_new_user_role()`, cancellation guards, `integration_processed_messages`, `my_permissions()` / `has_permission()`, OTA room link/cancellation RPCs, cron job 7 | Core schema present on DEV; `drizzle.__drizzle_migrations` absent (`NULL`) |
| `0017`–`0024` | `can_access_frontdesk_data()`, `payment_links`, `guard_staff_day_use()`, terminal status cascades | Core schema present on DEV |
| `0025`–`0039` | `properties`, `housekeeping_room_assignments`, `property_id` columns & `has_property_access()`, security deposit, `night_audit_runs` scoping, OTA repair (`0027`==`0028`) | Core schema present on DEV |
| `0040`–`0056` | Soft delete & audit, `kitchens`/`menu_items`/`food_orders`/`food_order_kots`, HRMS (`staff_shifts`, `staff_leave_requests`), `finance_expenses`, `gst_filing_periods`, `payroll_month_locks` (`0044`==`0046`, `0045`==`0047`) | Core schema present on DEV |
| `0057`–`0073` | Payment audit, AI receipt verification, `geofence_required`, My HR kiosk, `is_admin()`/`my_permissions()` Super Admin (`0068`–`0069`), `enroll_staff_face_for_kiosk()`, `lost_and_found_items`, `hk_restock_requests`, booking indexes | Core schema present on DEV (`my_permissions()` verified `OK`) |
| `0074`–`0080` | Guest Service Desk QR/SLA, `copilot_interactions`, `sweep_stay_completed()` disabled & room split guards | `0080` missing from `supabase/migrations/` |
| `0081`–`0086` | 12 Voice AI tables (`voice_agents`, `voice_calls`, `voice_actions`, `voice_webhook_events`, etc.), `consume_voice_booking_verification_attempt()`, `create_fenced_voice_service_ticket()`, FabHotels manual check-in idempotency | DEV probes confirm `voice_agents`, `voice_calls`, `voice_actions`, `voice_webhook_events` exist (`count=0`); `0081`, `0082`, `0084` missing from `supabase/migrations/` |
| `0087`–`0091` | `conversion_events` + `claim_due_conversion_events()`, `ON DELETE SET NULL` FK (`0088`/`0089`), `recompute_booking_advance()` + `guard_booking_advance_paid()` (`0090`/`0091`) | DEV probes confirm `conversion_events` (`count=0`) and `claim_due_conversion_events` (`OK`) exist |

## 3. Recent Range (`0092`–`0101`) & Live DEV Schema Probes (`ggfkhtmwiozknbfugdtj`)

> **Evidence Classification Model (Required Distinctions):**
> 1. **Schema effect verified** — target table/column/function/policy observed via read-only DEV probe (does *not* by itself prove a specific migration file executed).
> 2. **Migration execution independently evidenced** — explicit DEV SQL execution record **plus** behavioral test recorded in `HEOS_MASTER_DEFECT_REGISTER.md` (still distinct from automated runner tracking).
> 3. **Tracking record verified** — migration recorded in `drizzle.__drizzle_migrations` or `supabase_migrations.schema_migrations`.
> 4. **Execution history unknown** — object/table exists or behavioral test passed, but no explicit per-file SQL execution record or tracking row is verified, or RLS/policy state was not directly queried via `pg_class`/`pg_policies`.
>
> **Tracking Systems Status on DEV (`ggfkhtmwiozknbfugdtj` — Read-Only SQL Inspection `2026-12-27`):**
> - **Drizzle tracking (`drizzle.__drizzle_migrations`):** **`NULL` (table does not exist)** (`to_regclass('drizzle.__drizzle_migrations') = NULL`).
> - **Supabase tracking (`supabase_migrations.schema_migrations`):** **`NULL` (table does not exist)** (`to_regclass('supabase_migrations.schema_migrations') = NULL`; `42P01`).

| Drizzle (`idx`) | Supabase Mirror | Objects Introduced / Modified | Live DEV Schema & Execution Evidence (`2026-12-27`) | Classification | Tracking Status (Drizzle / Supabase) | Recommended Disposition |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `0092` (`92`) | `20261226080000` | `create_fenced_voice_service_ticket()` enum cast + priority map | `verify_mod09_post_0092_dev.test.mjs` behavioral verification (`HEOS_MASTER_DEFECT_REGISTER.md` §3 `DEF-MOD09-002`) + aggregate SQL Editor note (§4); no per-file SQL execution-log ID committed | **Schema effect verified / Execution history unknown** | Drizzle: Absent / Supabase: Unchecked | Inspect both tracking tables before reconciliation |
| `0093` (`93`) | `20261226090000` | Least-privilege HR RLS on `staff`, `staff_attendance`, `salary_advances`, `salary_payments` | `24` HR/settings `pg_policies` + MOD-10 DEV probes (`HEOS_MASTER_DEFECT_REGISTER.md` §3–4); no standalone SQL execution log ID committed in repo | **Schema effect verified / Execution history unknown** (QA summary cites `0093–0095` without per-file SQL log) | Drizzle: Absent / Supabase: Unchecked | Inspect both tracking tables before reconciliation |
| `0094` (`94`) | `20261226100000` | `enroll_staff_face_for_kiosk` `my_permissions()` + storage RLS | DEV `0094` live test (`16/16`) recorded in `HEOS_MASTER_DEFECT_REGISTER.md` §4; no standalone SQL execution log ID committed in repo | **Schema effect verified / Execution history unknown** (QA summary cites `0094` live test without SQL log) | Drizzle: Absent / Supabase: Unchecked | Inspect both tracking tables before reconciliation |
| `0095` (`95`) | `20261226110000` | `kiosk_face_attestations` table; drop direct kiosk attendance writes | `kiosk_face_attestations` present (`count=0`); table existence alone does not prove `0095` executed | **Schema effect verified / Execution history unknown** | Drizzle: Absent / Supabase: Unchecked | Inspect both tracking tables before reconciliation |
| `0096` (`96`) | `20261226120000` | `internal_dispatch_config`; dispatch triggers; scoped `app_settings` `SELECT` | `internal_dispatch_config` present (`count=0`) + MOD-11 behavioral probes (`HEOS_MASTER_DEFECT_REGISTER.md` §3 `DEF-MOD11-001`) + aggregate SQL Editor note (§4); no per-file SQL execution-log ID committed | **Schema effect verified / Execution history unknown** | Drizzle: Absent / Supabase: Unchecked | Inspect both tracking tables before reconciliation |
| `0097` (`97`) | `20261226130000` | `can_write_app_setting(key)` + `app_settings` write policy | `can_write_app_setting` RPC probe `OK` + MOD-11 `42501` deny-override probe (`HEOS_MASTER_DEFECT_REGISTER.md` §3 `DEF-MOD11-002`) + aggregate SQL Editor note (§4); no per-file SQL execution-log ID committed | **Schema effect verified / Execution history unknown** | Drizzle: Absent / Supabase: Unchecked | Inspect both tracking tables before reconciliation |
| `0098` (`98`) | `20261226140000` | Add `property_id` + `AS RESTRICTIVE` RLS on `followups`, `vendors`, `master_data`, `hk_issue_types`, `linen_types`, `complaint_categories` | **Not applied:** `42703: column ...property_id does not exist` on all 6 tables | **Not applied (Schema effect absent)** | Drizzle: Absent / Supabase: Unchecked | **Pending DEV application** (with owner approval) |
| `0099` (`99`) | *(None)* | No-op placeholder (`SELECT 1;`) | N/A | No-op source placeholder | Drizzle: Absent / Supabase: N/A | Mark reconciled only after tracking inspection |
| `0100` (`100`) | `20261227070000` | Enable RLS + `AS RESTRICTIVE` property policies on `cash_audit_activities`, `lead_activities` | `relrowsecurity = true` on both tables, **but `pg_policies` confirms `"Restrict cash_audit_activities to accessible properties"` and `"Restrict lead_activities to accessible properties"` are ABSENT** | **Partial schema effect (RLS enabled: verified; Required restrictive policies: absent; Full migration execution: unknown; Migration tracking: absent)** | Drizzle: Absent / Supabase: Absent | **Inspect & apply missing `0100` policies on DEV** (with owner approval; do not assume clean replay) |
| `0101` (`101`) | `20261227080000` | `master_data` `block_reason` Super Admin RLS; `rename_room_category` RPC | **Not applied:** `PGRST202: Could not find function public.rename_room_category` | **Not applied (Schema effect absent)** | Drizzle: Absent / Supabase: Absent | **Pending DEV application** (with owner approval) |
| `0102` (`102`) | `20261227100000` | `AS RESTRICTIVE` `has_property_access` RLS on `booking_tokens`, `guest_documents`, and 7 `storage.objects` buckets (`DEF-SEC-002`/`003`) | Merged into `main` via **PR #320** (`36757e6b`); **not applied** on DEV | **Merged into `main` (Not applied)** | Drizzle: Absent / Supabase: Absent | **Pending separate DEV application approval** (verify/create 5 missing storage buckets first) |
| `0103` (`103`) | `20261227110000` | `portal_lookup_rate_limits` table & `consume_portal_lookup_attempt` shared DB RPC (`DEF-SEC-005`) | Merged into `main` via **PR #321** (`40daaeeb`); **not applied** on DEV | **Merged into `main` (Not applied)** | Drizzle: Absent / Supabase: Absent | **Pending separate DEV application approval** |

### DEV Baseline & Storage Bucket Pre-Application Findings (`ggfkhtmwiozknbfugdtj`)
- **Property Baseline:** `public.properties` count on DEV is `0` (missing the default `hotel-excella` row).
- **Storage Buckets (`0102` scope):** Only `guest-documents` and `payment-screenshots` currently exist on DEV out of the 7 operational buckets covered by `0102`; 5 buckets are missing (`cash-tx-attachments`, `staff-documents`, `inventory-photos`, `laundry-slips`, `hk-issue-photos`), and a legacy `laundry-photos` bucket exists.

## 4. Safe Future Reconciliation Plan
1. **Do not run `drizzle-kit migrate` or `supabase db push` or seed any tracking table on DEV** until **both** `drizzle.__drizzle_migrations` and `supabase_migrations.schema_migrations` are inspected directly via SQL Editor on DEV.
2. With explicit owner approval, inspect `pg_class.relrowsecurity` / `pg_policies` on DEV for `0100`, apply `0098` and `0101` (and `0100` if missing) via Supabase SQL Editor (or Supabase CLI), and verify the 6 `property_id` columns, 2 activity RLS policies, and `rename_room_category` RPC.
3. Choose a single authoritative migration runner (`supabase db push` vs `drizzle-kit migrate`), resolve the 4 missing `supabase/migrations/` files (`0080`, `0081`, `0082`, `0084`) vs `20261221193000`, and only then baseline-seed the chosen tracking table from the verified catalog.
