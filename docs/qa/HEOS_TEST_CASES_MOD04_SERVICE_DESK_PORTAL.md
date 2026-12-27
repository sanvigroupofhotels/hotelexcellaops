# HEOS Test Cases — MOD-04: Service Desk & Guest Portal

- **Routes:** `/operations/service-desk`, `/complaints`, `/complaints/$id`, `/portal`, `/portal/$token`
- **Roles:** `super_admin`, `owner`, `admin`, `fo_staff`, `housekeeping`, Public Guest (`/portal`, `/portal/$token`)
- **Execution Target:** DEV (`ggfkhtmwiozknbfugdtj`) | **Current Overall Status:** **PASS** (Post-merge `79fcad3c` browser & functional acceptance, Antigravity execution; historical backend-only baseline: `5 PASS`, `0 FAIL`, `0 BLOCKED`)

| Test ID | Req / PR | Scenario & Type | Observed Result | Status | Evidence | Sev | Cleanup |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| **TC-MOD04-001** | `REQ-010` / **PR `#259`** (`04fb53f0`) | **Resolved (`DEF-CDX-238`):** Partial refund on cancelled/overpaid booking in Guest Portal | Re-tested on `main` (`04fb53f0`) + DEV: Stage 1 (no refund, `advance_paid=2000`) → `Pending` (`pendingRefundAmount=2000`); Stage 2 (partial `₹1,000` refund, `advance_paid=1000`) → `Partially Processed` (`totalRefunded=1000`, `pendingRefundAmount=1000`); Stage 3 (full `₹2,000` refund, `advance_paid=0`) → `Processed` (`pendingRefundAmount=0`) | **PASS** | DEV `bookings` + `booking_payments` + `summarizePortalRefunds` | P2 | Deleted (`0` QA rows left) |
| **TC-MOD04-002** | `REQ-010` / **Resolved PR `#221`** | **Regression (`DEF-CDX-221`):** Room-specific complaint on multi-room booking | Room `102` complaint on multi-room booking resolved to `Room 102` (not `101` fallback) | **PASS** | DEV `complaints` row | P2 | Deleted (`0` QA rows left) |
| **TC-MOD04-003** | `REQ-010` / PR `#137`, `#190` | **Primary / SLA:** Ticket lifecycle (`Open` → `In Progress` → `Resolved`) & activities | Complaint transitioned `Open` → `In Progress` → `Resolved` (`resolved_at` populated) with `2` `complaint_activities` persisted | **PASS** | DEV `complaints` + `complaint_activities` | P1 | Deleted (`0` QA rows left) |
| **TC-MOD04-004** | `REQ-010` / PR `#188` | **Business Rule:** Guest Portal 1-tap Review Booster gating | Eligible when `openComplaints = 0` & `balance = 0`; blocked when `openComplaints = 1` | **PASS** | DEV `bookings` + `complaints` counts | P1 | Deleted (`0` QA rows left) |
| **TC-MOD04-005** | `REQ-010` / PR `#238` | **Security / Negative:** Self-service portal lookup invalid ref & expired token | Expired `booking_tokens` row rejected (`isExpired=true`); invalid booking ref returned `null` with zero guest PII leaked | **PASS** | DEV `booking_tokens` + `bookings` query | P1 | Deleted (`0` QA rows left) |


---

## Post-Merge Browser & Functional Acceptance (`main` @ `79fcad3c`, DEV `ggfkhtmwiozknbfugdtj`, `2026-12-27`, Antigravity Execution)

- **Responsive (`PR #307` `58e3bf74`):** `/operations/service-desk`, `/complaints`, `/portal/$token` passed across `1440×900`, `768×1024`, `390×844` (`scrollWidth === clientWidth`, `overflow: false`).
- **Functional:**
  - Guest complaint submission on `/portal/<token>`: **PASS** (`Room Cleanliness`, toast `"Complaint submitted. Our team will respond shortly."`, `fn_mod04_portal_submission.png`).
  - Staff status update + staff assignment/reassignment persistence on `/complaints/$id`: **PASS** (`QA Staff Alpha` → reload persisted → `QA Staff Beta` → reload persisted, `gate2_mod04_staff_assigned.png`).
  - Property scoping (`p2` complaint hidden from `p1`) & `kitchen` role denial on `/operations/service-desk`: **PASS**.
- **Cleanup:** `0` synthetic `complaints`, `staff`, `booking_tokens`, `bookings`, `rooms`, `properties`, `authUsers` remaining; `customers: 3`, `booking_payment_activities: 8` preserved.
