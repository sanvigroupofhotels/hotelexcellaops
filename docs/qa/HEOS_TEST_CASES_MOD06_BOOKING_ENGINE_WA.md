# HEOS Test Cases — MOD-06: Booking Engine (`/booknow`) & WhatsApp Inbox

- **Routes:** `/booknow`, `/be/*`, `/booking-engine/*`, `/whatsapp-booking`, `/whatsapp-inbox`, `/follow-ups`, `/customers`, `/customers/$id`
- **Roles:** `super_admin`, `owner`, `admin`, `fo_staff`, Public Guest
- **Execution Target:** DEV (`ggfkhtmwiozknbfugdtj`) | **Current Overall Status:** **PASS** (Tested booking/media acceptance criteria on `79fcad3c`, Antigravity DEV execution; external YouTube playback not asserted beyond iframe render & fallback link; historical backend-only baseline: `3 PASS`, `1 Logic-Only`, `1 Browser-only`)

| Test ID | Req / PR | Scenario & Type | Observed Result | Status | Evidence | Sev | Cleanup |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| **TC-MOD06-001** | `REQ-008` / PR `#195`, `#203` | **Business Rule:** Phone-gated pricing & single `Pay Online` CTA | Historical source check passed. Post-merge `79fcad3c` mobile (`390×844`) DEV browser flow **PASSED**: phone-gated Step 3 revealed `"Pay Online & Confirm"` (`fn_mod06_mobile_booknow_step3.png`). | **PASS (Source + Browser)** | `booking-step-checkout.tsx` + DEV mobile screenshot | P1 | None |
| **TC-MOD06-002** | `REQ-008` / PR `#215` | **Boundary / Availability:** Block guest booking when 0 rooms available in PMS | `loadBookingEngineAvailability()` returned `1` available (`2026-12-26..28`), `0` available after overlapping `Confirmed` booking (`2026-12-27..29`), `2` available on non-overlapping dates (`2026-12-29..30`); server checkout functions enforce `buildRoomTypeAvailability` guard | **PASS** | DEV `rooms`, `bookings`, `booking_items` + `booking-engine-availability-core.ts` | P0 | Deleted (`0` QA rows left) |
| **TC-MOD06-003** | `REQ-008` / PR `#184` | **UI Media:** YouTube Shorts room tour embed on mobile | Historical backend run could not test browser UI. Post-merge `79fcad3c` mobile (`390×844`) DEV browser check **PASSED** for iframe render (`youtube-nocookie.com/embed/Tq4PM9PP_T4`, `322×504`, `overflow: false`), `Photos (3)` tab switch, and `"Open in Full Screen"` fallback link (`https://youtube.com/shorts/Tq4PM9PP_T4`). *(External YouTube playback not asserted.)* | **PASS (Iframe + Photos + Fallback)** | DEV `/booknow` mobile (`mod06_mobile_shorts_embed.png`) | P2 | Deleted (`0` QA rows left) |
| **TC-MOD06-004** | `REQ-009` / PR `#190` | **Primary:** WhatsApp Inbox search, stage update, quote discount & advance clamp | DEV `leads` stage/notes updated (`Price Quoted`); `buildWhatsAppInboxTemplates()` rendered `*Discounted Total*` (`₹4,500`) & `wa.me` link; `normalizeQuoteAdvance("5000", 4500)` rejected (`Advance cannot exceed total quote`), `"1000"` accepted | **PASS** | DEV `leads` + `whatsapp-inbox-tools.ts` | P1 | Deleted (`0` QA rows left) |
| **TC-MOD06-005** | `REQ-009` / PR `#190` | **Integration:** Convert lead to booking (`/bookings/new?fromLeadId=...`) | DEV `leads` row linked to converted `bookings` row (`booking_id` populated, `status="Converted"`); idempotency check prevents duplicate booking when `booking_id` is already set | **PASS** | DEV `leads` + `bookings` | P1 | Deleted (`0` QA rows left) |
| **TC-MOD06-RZP** | `REQ-008` | **Security (Mocked):** Razorpay HMAC-SHA256 signature verification | Valid mocked signature passed `timingSafeEqual`; tampered and short signatures rejected (zero live Razorpay calls) | **PASS (Mocked)** | Local `crypto.createHmac` verification | P1 | None |


---

## Post-Merge Browser & Functional Acceptance (`main` @ `79fcad3c`, DEV `ggfkhtmwiozknbfugdtj`, `2026-12-27`, Antigravity Execution)

- **Responsive:** `/booknow`, `/whatsapp-inbox` passed across `1440×900`, `768×1024`, `390×844` (`overflow: false`).
- **Functional (`TC-MOD06-001` & `TC-MOD06-003`):**
  - Phone-gated Step 3 checkout flow on mobile `/booknow` (`390×844`): **PASS** (revealed `"Pay Online & Confirm"`, `fn_mod06_mobile_booknow_step3.png`).
  - Room Tour Shorts embed (`youtube-nocookie.com/embed/Tq4PM9PP_T4`, `322×504`, `overflow: false`), `Photos (3)` tab switch, and `"Open in Full Screen"` fallback link (`https://youtube.com/shorts/Tq4PM9PP_T4`): **PASS** *(external YouTube video playback not asserted beyond iframe render & fallback link)*.
- **Cleanup:** `0` synthetic `rooms`, `properties` remaining.
