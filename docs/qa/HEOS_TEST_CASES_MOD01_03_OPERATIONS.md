# HEOS Test Cases & Sign-Off Record — MOD-01 through MOD-03: Core PMS Operations

- **Scope:**
  - **MOD-01:** House View, Reservations, Front Desk Check-In / Checkout & Room Allocation (`/`, `/house-view`, `/bookings`, `/bookings/new`, `/bookings/quick`, `/bookings/$id`)
  - **MOD-02:** Guest Billing, Dues, CashBook & Shift Handover (`/dues`, `/operations/cashbook`, `/reporting/payments`)
  - **MOD-03:** Housekeeping & Laundry Operations (`/operations/housekeeping`, `/operations/laundry`)
- **Execution Targets:** DEV (`ggfkhtmwiozknbfugdtj`) & Production (`zkvstlhjrzvdsllasvsx` / `https://ops.hotelexcella.in`)
- **Honest Sign-Off Classification:** **PASS WITH ACCEPTED LIMITATION / PARTIAL (Technical & Read-Only Verified; Multi-Role Synthetic Write UAT Pending)**
  - Automated unit/regression coverage and DEV/Production read-only & isolation checks are recorded below; unexecuted live write/RBAC UAT is explicitly marked **`NOT VERIFIED`** rather than inferred.

---

## 1. MOD-01 — House View, Reservations, Front Desk & Room Allocation

| Check ID | Type | Scenario & Scope | Observed Evidence | Status |
| :--- | :--- | :--- | :--- | :---: |
| **TC-MOD01-001** | Browser Responsive (DEV) | `768×1024` tablet `/house-view` overflow fix (**PR `#251`** `2145dd77`) | `overflow=false` verified in `.github/workflows/dev-browser-uat.yml` (run `51779565274`, `9/9 PASS` on `8636dd42`) | **PASS** |
| **TC-MOD01-002** | Backend / DB (DEV) | Day-Use booking insert after seeding DEV `roles` (`5`), `permissions` (`48`), `role_permissions` (`135`) | Re-ran and passed (`20261225_2355`, `HEOS_MASTER_DEFECT_REGISTER.md` §3) | **PASS** |
| **TC-MOD01-003** | Atomic RPC (`0107` / PR `#360`) | `public.update_draft_stay_atomic(uuid, jsonb, jsonb)` | Verified in DEV (`oid: 23946`) and Production `pg_proc` | **PASS** |
| **TC-MOD01-004** | Unit & Regression Suite | House View layout/occupancy/check-in/checkout & booking lifecycle (`tests/house-view-*.test.ts`, `tests/booking-*.test.ts`, `tests/early-checkout.test.ts`, `tests/checkout-before-night-audit.test.ts`) | All unit tests pass in CI (`main` @ `f6646329`, run `52481604189`); DB integration tests skipped in CI without test credentials | **PASS (Unit)** |
| **TC-MOD01-005** | Production Read-Only & Isolation | `ops.hotelexcella.in` (`/`, `/bookings`, `/house-view`, `/customers`) as `DK`, plus `Hotel Excella` ↔ `Hotel The Sunrise Inn` property switching | HTTP `200`, `0` `500`s, `0` cross-property leakage (`HEX` counts `6/2/21/971` vs `TSI` `0/0/0/0`) | **PASS** |
| **TC-MOD01-006** | Production Multi-Role Write RBAC UAT | Synthetic booking create/modify/check-in/checkout across non-admin roles (`fo_staff`, `kitchen`, `housekeeping`) | `auth.users` has `6` real accounts and `0` synthetic QA accounts; real staff accounts not impersonated | **NOT VERIFIED** |

---

## 2. MOD-02 — Guest Billing, Dues, CashBook & Shift Handover

| Check ID | Type | Scenario & Scope | Observed Evidence | Status |
| :--- | :--- | :--- | :--- | :---: |
| **TC-MOD02-001** | Browser Responsive (DEV) | `768×1024` tablet `/dues` filter chip overlap fix (**PR `#251`** `2145dd77`) | `overflow=false` verified in run `51779565274` (`9/9 PASS` on `8636dd42`) | **PASS** |
| **TC-MOD02-002** | Security / Regression (`DEF-RISK-004`) | CashBook IST (`Asia/Kolkata`) business-date bucketing & lock consistency (**PR `#331`** `d3942914`) | `tests/cashbook-ist-timezone-and-lock.test.ts` **PASS** | **PASS** |
| **TC-MOD02-003** | Unit & Regression Suite | Dues sorting, overpayment/refund, balance calculations (`src/test/dues-column-sort.test.ts`, `tests/overpayment-refund-checkout.test.ts`, `tests/booking-deleted-cancelled-balance.test.ts`) | All unit tests pass in CI (`52481604189`) | **PASS (Unit)** |
| **TC-MOD02-004** | Production Read-Only | `/reporting/payments` & `/settings/payment-settings` on `ops.hotelexcella.in` | HTTP `200`, `0` `500`s; `Allow Full Payment` via Razorpay enabled | **PASS** |
| **TC-MOD02-005** | Production Live Payment Lifecycle | Controlled `rzp_test_...` order → payment → webhook → capture → booking-state & refund verification | Negative webhook probes (`401`) passed; live charge avoided pending `rzp_test_...` arrangement | **NOT VERIFIED** |

---

## 3. MOD-03 — Housekeeping & Laundry Operations

| Check ID | Type | Scenario & Scope | Observed Evidence | Status |
| :--- | :--- | :--- | :--- | :---: |
| **TC-MOD03-001** | Backend / RBAC (DEV) | `TC-MOD03-002` housekeeping/laundry role permissions & room scoping (`HEOS_MASTER_DEFECT_REGISTER.md` §3) | `my_permissions()` returned only `['laundry.view','housekeeping.work','laundry.manage','housekeeping.view']` and `rooms` returned only assigned `QA_I101` | **PASS** |
| **TC-MOD03-002** | Unit Security Suite | Role hierarchy & route security (`tests/role-hierarchy-and-route-security.test.ts`, `tests/qa-role-security-and-safeguards.test.ts`) | All unit tests pass in CI (`52481604189`) | **PASS (Unit)** |
| **TC-MOD03-003** | Production Housekeeping Role UAT | Browser-based housekeeping/laundry workflow UAT with a `housekeeping` role user | Production `user_roles` has `0` users assigned to `housekeeping` (`qa_or_test_users: 0`) | **NOT VERIFIED** |
