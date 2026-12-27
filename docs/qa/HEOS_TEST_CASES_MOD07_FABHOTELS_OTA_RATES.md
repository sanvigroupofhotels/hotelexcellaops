# HEOS Test Cases — MOD-07: FabHotels, OTA Sync & Rates

- **Routes:** `/rates`, `/rates/fabhotels`, `/rooms`, `/master-data`
- **Roles:** `super_admin`, `owner`, `admin`, `fo_staff`
- **Execution Target:** DEV (`ggfkhtmwiozknbfugdtj`)
- **Current Overall Sign-Off:** **PASS** (Post-merge `79fcad3c` DEV browser & functional acceptance, Antigravity execution: multi-property switching, `Set Defaults` save/reload/isolation, Customer Profile ID upload, and PR #308 responsive fixes)
- **Historical Backend Run (`ae16f42d`):** `4 PASS`, `1 PASS Backend-Only` (`TC-MOD07-004`), `0 FAIL` | **DEF-CDX-234:** Closed via PR `#261` (`ae16f42d`)
- **Cleanup & Preservation:** Latest `79fcad3c` DEV baseline verified (`0` synthetic rows/storage objects remaining; `customers=3`, `booking_payment_activities=8` preserved). *(Note: `customers=2` in the earlier `ae16f42d` run reflects that historical run's baseline prior to a later pre-existing DEV customer record.)*

| Test ID | Req / PR | Scenario & Type | Observed Result | Status | Evidence | Sev | Cleanup |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| **TC-MOD07-001** | `REQ-011` / **PR `#261`** (`ae16f42d`) | **Resolved (`DEF-CDX-234`):** Customer Profile front ID upload FabHotels verification | Re-tested on `main` (`ae16f42d`) + DEV: matching upload saved (`customer/<custId>/<docId>/front.jpg`); mismatched upload & unauthorized `fo_staff` override rejected; multi-booking differing names blocked (`Priya Verma / Ravi Kumar`); Owner override persisted `fabhotels_id_name_override` audit row; `Draft` & `Stay Completed` excluded | **PASS** | DEV `guest_documents`, `guest-documents` storage, `booking_activities` | P2 | Deleted (`0` QA rows & storage objects left) |
| **TC-MOD07-002** | `REQ-011` / PR `#205`, `#234` | **Positive / Negative:** FabHotels check-in ID name match & override reason | Mocked OCR/verification blocked `"Rahul Sharma"` vs `"Priya Verma"`, passed matching name, and persisted audited override reason in DEV `guest_documents.notes` | **PASS** | Mocked verify + DEV `guest_documents` | P1 | Deleted (`0` QA rows left) |
| **TC-MOD07-003** | `REQ-011` / PR `#200`, `#206`, `#231` | **Integration:** FabHotels tariff discrepancy alert & email CC hygiene | `computeFabHotelsRateDiscrepancy()` detected `₹600/night` shortfall (`₹1,200` vs `₹1,800`); `buildMimeMessage()` + mocked `gmailSendFn` verified `To`, `Subject`, `guest-id.jpg` attachment, and no sender email in `Cc` (0 live emails sent) | **PASS** | `fabhotels-rates.ts` + `fabhotels-manual-checkin.ts` | P2 | Deleted (`0` QA rows left) |
| **TC-MOD07-004** | `REQ-002` / PR `#150`, **PR `#308`** (`79fcad3c`) | **Multi-Property:** `/rates` & `/rooms` in `"all"` / multi-property mode & `Set Defaults` | Historical backend query isolated `prop1`/`prop2`/`"all"`. Post-merge `79fcad3c` DEV browser check **PASSED**: multi-property switching (`QA_FN_P1` → `QA_FN_P2` `Maple Room`), `Set Defaults` save/reload/property isolation (`3456`/`3100`/`3900` persisted after reload and remained isolated across `p2` switch, `gate1_mod07_set_defaults_persisted.png`), and PR #308 responsive zero overflow (`768×1024`, `390×844`). | **PASS (Backend + Browser UI)** | DEV `room_rates`, `rate_overrides`, `/rates` & `/rooms` screenshots | P1 | Deleted (`0` QA rows left) |
| **TC-MOD07-005** | `REQ-011` / PR `#219`, `#237` | **Integration (Mocked Gmail):** OTA import, idempotency & cancellation isolation | `PARSERS.fabhotels` parsed booking; duplicate import deduplicated (`imp2.id === imp1.id`); cancellation + retry idempotent (`Cancelled`); unrelated booking remained `Pending` | **PASS** | `ota-email-parser.ts` + DEV `bookings` | P1 | Deleted (`0` QA rows left) |


---

## Post-Merge Browser & Functional Acceptance (`main` @ `79fcad3c`, DEV `ggfkhtmwiozknbfugdtj`, `2026-12-27`, Antigravity Execution)

- **Responsive (`PR #308` `79fcad3c`):** `/rates`, `/rooms`, `/customers/$id` passed across `1440×900`, `768×1024`, `390×844` (`scrollWidth === clientWidth`, `overflow: false`).
- **Functional (`TC-MOD07-001` & `TC-MOD07-004`):**
  - `/rates` **Set Defaults** save, reload, and `p1`/`p2` property isolation: **PASS** (`3456`/`3100`/`3900` persisted after reload and remained isolated when switching to `p2` `Maple Room` and back, `gate1_mod07_set_defaults_persisted.png`).
  - Multi-property switching (`QA_FN_P1` → `QA_FN_P2` `Maple Room`): **PASS**.
  - Customer Profile ID upload (`/customers/$id` `+ Upload / Manage` with synthetic PNG): **PASS** (`guest_documents` row created and cleaned up).
- **Cleanup:** `0` synthetic `guest_documents`, `room_rates`, `rooms`, `properties`, `authUsers` remaining; `customers: 3`, `booking_payment_activities: 8` preserved.
