# HEOS Test Cases — MOD-08: Reporting, Night Audit & Analytics

- **Routes:** `/night-audit/*`, `/reporting/*`, `/reports`, `/analytics`, `/group-dashboard`, `/history`, `/audit`
- **Roles:** `super_admin`, `owner`, `admin`, `fo_staff` (Night Audit)
- **Execution Target:** DEV (`ggfkhtmwiozknbfugdtj`)
- **Backend Sign-Off:** **Approved (Backend Only)** — `TC-MOD08-001: PASS`, `TC-MOD08-002: PASS`, `TC-MOD08-003: PASS (backend aggregation only)`
- **Browser UAT:** **Pending** (`EodShell`, `/night-audit`, `/reporting/night-audit`, and `/reporting/activity` responsive checks at `868px`/`390×844` remain outstanding)

| Test ID | Req / PR | Scenario & Type | Observed Result | Status | Evidence | Sev | Cleanup |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| **TC-MOD08-001** | `REQ-002` / PR `#150` | **Regression (DEF-HIST-005):** Night Audit business date parity across properties | `prop1` rolled `2026-12-20` → `2026-12-21` with `night_audit_runs` & `continue_service` HK task; `prop2` stayed `2026-12-24` with `0` runs & `0` HK tasks leaked; `useNightAuditStatus` uses `useActivePropertyId()`. *Browser `EodShell` UI pending Browser UAT.* | **PASS (Backend)** | DEV `app_settings`, `night_audit_runs`, `housekeeping_tasks` + `use-night-audit-status.ts` | P1 | Deleted (`0` QA rows left) |
| **TC-MOD08-002** | `REQ-013` / PR `#150` | **Authorization (DEF-HIST-006):** `fo_staff` permissions & RLS isolation | Synthetic `fo_staff` JWT `my_permissions()` includes `reporting.night_audit.view`, `house_view.night_audit`, `bookings.view`, excludes `users.manage_roles`/`staff.salary`/`cash.audit_close`; RLS returned `prop1` booking (`1`) & denied `prop2` (`0`). *Browser route UI pending Browser UAT.* | **PASS (Backend)** | DEV `my_permissions()` + RLS (`bookings`) | P1 | Deleted (`0` QA rows left) |
| **TC-MOD08-003** | `REQ-002` / PR `#15` | **Multi-Property:** Consolidated totals & `/reporting/activity` responsive filter | DEV `booking_payments` reconciled (`prop1 ₹2,500 + prop2 ₹3,200 = ₹5,700`). *Responsive filter wrap at `868px` & `390×844` pending Browser UAT.* | **PASS (Backend)** | DEV `booking_payments` + `group-dashboard.ts` | P2 | Deleted (`0` QA rows left) |


---

## Post-Merge Browser & Functional Acceptance (`main` @ `79fcad3c`, DEV `ggfkhtmwiozknbfugdtj`, `2026-12-27`, Antigravity Execution)

- **Responsive:** `/night-audit`, `/reporting/night-audit`, `/reporting/activity` passed across `1440×900`, `768×1024`, `390×844` (`overflow: false`).
- **Functional:**
  - `/reporting/activity` table headers (`TIME, USER, ROLE, PAGE, ACTION, REFERENCE, SOURCE, DETAILS, CORRELATION`) & valid CSV download (`activity-log.csv`): **PASS**.
  - **Filters & CSV (`task-5847`):** Radix `<Select>` `Action = booking_created` isolated the `booking_created` row (`mod08_activity_filtered.png`) and exported `activity-log.csv` (`2` lines: header `time,actor,role,page,action,entity_type,entity_ref,source,correlation_id,summary` + `booking_created` row); `Source = ota` filtered out `system` rows (`No activity in this range.`), and clearing to `all` restored `booking_created`.
  - `/reporting` CRM Analytics dashboard render (`gate2_mod08_reporting_dashboard.png`) & read-only `/night-audit` (`BUSINESS DATE: 27 Dec 2026`, `NEXT BUSINESS DATE: 28 Dec 2026`, `Outstanding Dues (Till Date): ₹2,500` matching synthetic `₹2,500` stay, zero rollover/cron mutations): **PASS**.
  - **Outstanding / Partial:** EOD opening/closing balance calculation on `/night-audit/eod-report` reads closed `night_audit_runs` snapshots and remains **PARTIAL** (not executed in read-only DEV mode).
- **Cleanup:** `0` synthetic `activity_log`, `properties`, `authUsers` remaining; `customers: 3`, `booking_payment_activities: 8` preserved.
