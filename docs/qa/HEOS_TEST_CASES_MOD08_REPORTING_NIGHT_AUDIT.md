# HEOS Test Cases — MOD-08: Reporting, Night Audit & Analytics

- **Routes:** `/night-audit/*`, `/reporting/*`, `/reports`, `/analytics`, `/group-dashboard`, `/history`, `/audit`
- **Roles:** `super_admin`, `owner`, `admin`, `fo_staff` (Night Audit)
- **Execution Target:** DEV (`ggfkhtmwiozknbfugdtj`)
- **Current Overall Status:** **PARTIAL** (Post-merge `79fcad3c` Antigravity DEV execution: responsive `1440×900`/`768×1024`/`390×844`, `/reporting/activity` table, Radix `Action`/`Source` filters, `activity-log.csv` export, `/reporting` dashboard, and read-only `/night-audit` `₹2,500` dues **PASS**; EOD opening/closing balance calculation on `/night-audit/eod-report` remains **PARTIAL**)
- **Historical Backend Sign-Off:** Approved Backend Only (`TC-MOD08-001`–`003`); earlier `"Browser UAT: Pending"` superseded by the `79fcad3c` browser evidence below.

| Test ID | Req / PR | Scenario & Type | Observed Result | Status | Evidence | Sev | Cleanup |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| **TC-MOD08-001** | `REQ-002` / PR `#150` | **Regression (DEF-HIST-005):** Night Audit business date parity across properties | Historical backend run passed (`prop1` rolled `2026-12-20` → `2026-12-21`, `prop2` isolated). Post-merge `79fcad3c` read-only `/night-audit` browser check rendered `BUSINESS DATE: 27 Dec 2026` & `Outstanding Dues: ₹2,500` (`0` mutations). EOD opening/closing balance calculation on `/night-audit/eod-report` remains **PARTIAL** (requires closed `night_audit_sessions` snapshot). | **PARTIAL (Read-Only Browser + Backend)** | DEV `app_settings`, `night_audit_sessions`, `housekeeping_tasks` + `/night-audit` | P1 | Deleted (`0` QA rows left) |
| **TC-MOD08-002** | `REQ-013` / PR `#150` | **Authorization (DEF-HIST-006):** `fo_staff` permissions & RLS isolation | Historical backend RLS passed; post-merge `79fcad3c` responsive browser checks on `/night-audit` and `/reporting/night-audit` passed across `1440×900`, `768×1024`, `390×844` (`overflow: false`). | **PASS (Backend + Responsive)** | DEV `my_permissions()` + RLS (`bookings`) + `/night-audit` | P1 | Deleted (`0` QA rows left) |
| **TC-MOD08-003** | `REQ-002` / PR `#15` | **Multi-Property / Reporting:** Consolidated totals, `/reporting/activity` filters, CSV & dashboard | Historical backend `booking_payments` reconciled (`₹5,700`). Post-merge `79fcad3c` DEV browser checks **PASSED**: `/reporting/activity` table, Radix `Action`/`Source` filters (`mod08_activity_filtered.png`), `activity-log.csv` export, `/reporting` CRM Analytics dashboard (`gate2_mod08_reporting_dashboard.png`), and `0` horizontal overflow across viewports. | **PASS (Backend + Browser)** | DEV `booking_payments` + `/reporting/activity` + `/reporting` | P2 | Deleted (`0` QA rows left) |


---

## Post-Merge Browser & Functional Acceptance (`main` @ `79fcad3c`, DEV `ggfkhtmwiozknbfugdtj`, `2026-12-27`, Antigravity Execution)

- **Responsive:** `/night-audit`, `/reporting/night-audit`, `/reporting/activity` passed across `1440×900`, `768×1024`, `390×844` (`overflow: false`).
- **Functional:**
  - `/reporting/activity` table headers (`TIME, USER, ROLE, PAGE, ACTION, REFERENCE, SOURCE, DETAILS, CORRELATION`) & valid CSV download (`activity-log.csv`): **PASS**.
  - **Filters & CSV (`task-5847`):** Radix `<Select>` `Action = booking_created` isolated the `booking_created` row (`mod08_activity_filtered.png`) and exported `activity-log.csv` (`2` lines: header `time,actor,role,page,action,entity_type,entity_ref,source,correlation_id,summary` + `booking_created` row); `Source = ota` filtered out `system` rows (`No activity in this range.`), and clearing to `all` restored `booking_created`.
  - `/reporting` CRM Analytics dashboard render (`gate2_mod08_reporting_dashboard.png`) & read-only `/night-audit` (`BUSINESS DATE: 27 Dec 2026`, `NEXT BUSINESS DATE: 28 Dec 2026`, `Outstanding Dues (Till Date): ₹2,500` matching synthetic `₹2,500` stay, zero rollover/cron mutations): **PASS**.
  - **Outstanding / Partial:** EOD opening/closing balance calculation on `/night-audit/eod-report` reads closed `night_audit_sessions` snapshots and remains **PARTIAL** (not executed in read-only DEV mode).
- **Cleanup:** `0` synthetic `activity_log`, `properties`, `authUsers` remaining; `customers: 3`, `booking_payment_activities: 8` preserved.
