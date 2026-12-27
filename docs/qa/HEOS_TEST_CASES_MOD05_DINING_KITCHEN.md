# HEOS Test Cases — MOD-05: In-Room Dining & Kitchen Ops

- **Routes:** `/order-food`, `/menu`, `/kitchen`, `/operations/food-orders`, `/operations/vendors`
- **Roles:** `kitchen`, `fo_staff`+, Public Guest (`/order-food`)
- **Execution Target:** DEV (`ggfkhtmwiozknbfugdtj`) | **Current Overall Status:** **PASS** (Post-merge `79fcad3c` mobile sticky nav, owner-approved `Non-Veg` filter, and `kitchen` RBAC denial, Antigravity execution; historical backend-only baseline: `4 PASS`, `1 PASS Backend/Logic`)

| Test ID | Req / PR | Scenario & Type | Observed Result | Status | Evidence | Sev | Cleanup |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| **TC-MOD05-001** | `REQ-007` / PR `#188` | **Business Rule:** KOT toggle disabled by default (`enable_kot_dispatch: false`) | `DEFAULT_OPS.enable_kot_dispatch === false` with `0` `app_settings` overrides; `food_orders` transitioned `new` → `preparing` → `ready` → `delivered` with `0` `food_order_kots` rows | **PASS** | `app-settings-api.ts` + DEV `food_orders` & `food_order_kots` | P1 | Deleted (`0` QA rows left) |
| **TC-MOD05-002** | `REQ-007` / PR `#184` | **Regression (DEF-HIST-007):** Sticky category nav & Non-Veg dietary filter | Historical backend/logic check passed (`matchesDietFilter("non_veg", ...)`). Post-merge `79fcad3c` mobile (`390×844`) DEV browser check **PASSED**: owner-approved `Non-Veg` filter (`mod05_mobile_nonveg_verified.png`) and sticky header/category nav on scroll (`top: 0` & `top: 64`, `fn_mod05_mobile_sticky_nav.png`). | **PASS (Backend + Mobile Browser)** | `food-ordering-core.ts` + `order-food.tsx` + DEV mobile screenshots | P1 | Deleted (`0` QA rows left) |
| **TC-MOD05-003** | `REQ-007` / PR `#187` | **Primary:** Upsells (`Frequently Paired With`), GST math & `Repeat Last Order` | `suggestCartPairings()` suggested in-stock beverage & excluded out-of-stock item; `computeGuestFoodTotals()` exact at `5%` (`400+20=420`) and `12%` (`300+36=336`); `resolveRepeatOrderItems()` skipped unavailable item (`skippedCount=1`); persisted to DEV `food_orders` | **PASS** | `food-ordering-dining.ts` + `food-ordering-core.ts` + DEV `food_orders` | P2 | Deleted (`0` QA rows left) |
| **TC-MOD05-004** | `REQ-007` / PR `#188` | **Authorization:** `kitchen` role routed strictly to `/kitchen` | Seeded `kitchen` role in DEV `roles`; `kitchen` JWT returned `[]` from `my_permissions()`, `0` rows from `bookings` & `complaints` under RLS; `KitchenRouteGuard` restricts to `/kitchen` & `/menu` | **PASS** | DEV `roles`, RLS (`bookings`/`complaints`) + `_authenticated.tsx` | P1 | Deleted (`0` QA rows left) |
| **TC-MOD05-005** | `REQ-007` / PR `#63` | **Boundary / Cancellation:** 120s grace cancellation & folio rollback | Outside 120s (`+121s`) rejected (`Cancellation window closed`); inside 120s (`+119s`) cancelled order & KOT and deleted linked `booking_charges` row; duplicate cancel rejected (`already cancelled`) | **PASS** | `cancelFoodOrderServer` + DEV `food_orders`, `food_order_kots`, `booking_charges` | P0 | Deleted (`0` QA rows left) |


---

## Post-Merge Browser & Functional Acceptance (`main` @ `79fcad3c`, DEV `ggfkhtmwiozknbfugdtj`, `2026-12-27`, Antigravity Execution)

- **Responsive:** `/order-food`, `/kitchen`, `/operations/food-orders` passed across `1440×900`, `768×1024`, `390×844` (`overflow: false`).
- **Functional (`TC-MOD05-002` & RBAC):**
  - Owner-approved synthetic `menu_items` (`pricing_status: "approved"`) + `Non-Veg` filter on mobile `/order-food`: **PASS** (`mod05_mobile_nonveg_verified.png`).
  - Mobile sticky header & filter/category navigation (`scrollTo(0, 450)`): **PASS** (`top: 0` & `top: 64`, `fn_mod05_mobile_sticky_nav.png`).
  - Direct-URL denial for `kitchen` role on `/operations/service-desk` & `/rates`: **PASS**.
- **Cleanup:** `0` synthetic `menu_items`, `kitchens`, `properties`, `authUsers` remaining.
