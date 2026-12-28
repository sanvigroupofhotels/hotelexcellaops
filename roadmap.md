# Roadmap

## Current request — Apply 0106 and 0107
- [x] Verified seven unlinked Nov 19 rows are queued and unsent; owner approved preserving them under Hotel Excella.
- [x] Applied 0107 and all 0106 protections via corrected 0108 with the exact seven-row backfill; the blocked original 0106 remains commented, with no protections omitted.
- [x] Verified 193 retained emails, seven queued/unsent Excella rows, zero missing hotel ownership or linked-lead hotel mismatches, restrictive RLS, composite Night Audit uniqueness and service-only atomic RPC grants. Eleven focused tests passed; independent review found no critical/high defects and platform build passed. No booking/payment edits or message dispatch; live draft mutation was not exercised.
- [x] Supported metadata-only repair restored the missing 0107 snapshot and linked 0108 without rerunning database changes; all 109 entries are recorded.

## Current request — Apply all pending database changes
- [x] Applied existing migrations 0100–0104 in order through the normal migration workflow; 0105 is a no-op completion marker.
- [x] Verified live property-restrictive policies, new tables with RLS, function grants and follow-up booking retention rules; no booking/payment edits or message dispatch.
- [x] Focused regression checks: 21 passed, one opt-in database test skipped; independent review found no critical/high defects and platform compilation passed.
- [x] Supported metadata-only repair restored missing snapshots and their chain without rerunning SQL; all 106 migration entries are recorded.

## Current request — Unified OTA email sync live cutover
- [x] Verified merged PR 159 and regression results: 898 passed, one database test skipped; platform build OK.
- [x] Consolidated both monitored senders into OTA Email Sync with updates enabled and a 14-day lookback; preserved historical integration runs and re-linked existing Hotelzify booking/external references without changing monetary or stay fields.
- [x] Requested publication; live endpoint rejects unauthenticated requests with 401. Updated managed job 8 to the new endpoint, retaining its active five-minute schedule.
- [x] Verified the 15:00 UTC scheduled run uses both senders and the 14-day query; old integration is disabled, 68 booking links and 71 external references are retained on the unified integration. Run completed successfully but its only newly matched email was an OTP, so no guest booking import was exercised. Legacy alias remains available for AntiGravity cleanup.

## Current request — PR 144 database closure
- [x] Verified PR 144 is not yet present in this workspace; its 0080 instructions contain incorrect live IDs and column names.
- [x] Retired the live stay sweep and removed the login/reload caller; guarded room splits against cross-property rooms, ended assignments and zero-night overnight moves.
- [x] Repaired HEXB-7B51C7 atomically, retaining duplicate item as Removed and all audit history; monetary fields unchanged.
- [x] Live read-back confirms sweep returns 0, one Checked-In item, Room 102 Dec 15–18 followed by Room 103 Dec 18–19, and repair audit entry; 10 focused tests pass and build is clean. Signed-in browser verification is blocked because own-account session lookup found no account.
- [ ] PR 144 screen changes and historical-correction option await merge; reconcile its 0080 with this applied migration before rollout. Do not execute its stale destructive repair SQL.

## Current request — PR 143 activation
- [x] Verify merged code and activate the Copilot audit table with protected-role reads and server-only writes; replace the unapplied invalid 0077 policy.
- [x] Verified live table/grants, protected-role safeguards, signed-out browser guard and clean build; 811 tests pass, one existing test skipped. Own-account log view and real guest approval actions remain unverified because automatic own-account sign-in found no matching account.
- [ ] Email sending-domain setup — deferred at the owner's request.
- [ ] Consolidate historical pending features and bugs — deferred to a separate backlog audit requested by the owner.

## Current request — Guest Service Desk Phase 1 activation and Phase 2 handoff
- [x] Applied pending Guest Service Desk Phase 1 schema through activation migration 0075; verified room guide notes plus SLA/source fields on housekeeping, restocking and complaints.
- [x] Twelve focused regression tests pass; corrected the merged Quick Booking mutation argument compile error without changing booking behavior.
- [x] Prepare the AntiGravity Phase 2 multilingual voice/chat concierge prompt, preserving canonical operations tables, property isolation and caller-scoped access.

## Current request — PR 113 publication and migration 0074
- [x] Confirm main is merged at d5f86db7 and inspect migration 0074 against live booking HEXB-93832B.
- [x] Owner confirmed preserving HEXB-93832B's current Dec 15–16 stay, ₹3,500 total and ₹3,500 advance. Do not apply the old migration 0074 repair or overwrite the newer booking; general PR 113 fixes remain approved for publication.
- [x] Basic security scan passed with no findings; latest platform build check is OK.
- [x] Regression suite: 724 tests passed, 1 skipped. Publication including PR 113 requested for ops.hotelexcella.in; deployment completion not yet confirmed.

## Current request — PR 67 review, database activation and sync
- [x] Confirm merged history includes Lovable WhatsApp availability recovery and Kitchen activation; availability changes remain intact.
- [x] Apply pending 0068 and corrective 0069 in one transaction; verify live function definitions and execute anonymous, kitchen/spoofed-email, ordinary-override and Super Admin permission regressions without changing user data.
- [x] Verify Super Admin can open Food Magic Shiva's edit dialog; do not modify the real user's profile during testing.
- [x] Review House View in browser: seven-day table is 1160px inside a 974px container at 1280px viewport, so desktop auto-fit remains incomplete. Return this finding to Antigravity rather than changing the agreed UI implementation ownership.
- [x] Review Booking Detail search handoff: Bookings initializes q only once; same-route changes need URL-reactive state. Return this gap to Antigravity.
- [x] Update migration regression to locate 0068 by index rather than require it to remain the final migration.

## Current request — Kitchen post-merge completion
- [x] Verify merged migration repair and apply pending release to the live database.
- [x] Confirmed 165 approved Excella dishes and no duplicate names; fixed food checkout boolean phone validation. Temporary admin verified ₹85 Butter Naan + ₹4 GST = ₹89 order through Preparing → Ready → Delivered and Front Office read-back; 21 Kitchen tests pass and phone menu has no horizontal overflow.
- [x] Kitchen settlement reads work; no third-party kitchens exist, so actual vendor payout is not exercised. Next: publish checkout fix, verify real phone WhatsApp/chime/printer and folio posting, configure Sunrise menu separately if required. Staff/Finance feature work deferred.

## Current request — Copilot Oak Room Default & Configurable Recycle Bin Retention
- [x] Prioritized Oak categories in `pickDefaultCopilotCategory()` / `normalizeCopilotRoomType()` / `buildCopilotSystemPrompt()` (`src/lib/copilot.functions.ts`) and `parseBookingText()` (`src/lib/copilot-booking.ts`) while falling back to the primary category on properties without Oak (e.g. `Deluxe Double` on Hotel The Sunrise Inn), verified in `src/lib/copilot.functions.test.ts`.
- [x] Added `getRecycleBinRetention()` / `setRecycleBinRetention()` (`app_settings` key `"recycle_bin_retention"`, clamped `1–365`, default `45` days) in `src/lib/app-settings-api.ts`, inline Admin configuration UI on `/settings/recycle-bin`, synced copy/countdown badges across `/bookings` Recycle Bin and Booking Detail, and dynamic `app_settings` lookup in `/api/public/cleanup-deleted-bookings` (`tests/booking-soft-delete.test.ts`).

## Previous — Booking Soft-Delete, Activity Audit Trail & 45-Day Retention Recycle Bin
- [x] Added migration `0040_booking_soft_delete_retention.sql` (`deleted_at`, `deleted_by`, `deletion_reason` columns/indexes on `public.bookings` plus `trg_booking_soft_delete` trigger releasing active `booking_room_assignments` / `booking_items.assigned_room_id` and clearing `room_id`).
- [x] Replaced hard-delete workflow in `src/lib/bookings-api.ts` with mandatory-reason `softDeleteBooking()`, `restoreBooking()`, active-only `listBookings()` default filter (`{ includeDeleted, onlyDeleted }`), and immutable `activity_log` events (`booking_soft_deleted`, `booking_restored`), plus `deleted_at IS NULL` guards across House View (`operational-window.ts`), availability (`room-inventory.ts`, `occupancy-source.ts`), `in-house.ts`, `booking-search.ts`, `night-audit-api.ts`, `copilot-update.ts`, and `booking-duplicates-api.ts`.
- [x] Built mandatory deletion reason chip modal on Booking Detail (`bookings_.$id.tsx`), dual Recycle Bin recovery consoles on `/bookings` (`Recycle Bin` filter chip + 1-click Restore) and **Settings → Recycle Bin** (`settings.recycle-bin.tsx` + sidebar link), and automated 45-day purge endpoint `/api/public/cleanup-deleted-bookings`, verified by `tests/booking-soft-delete.test.ts`.

## Previous — Manual OTA Booking Import by ID & Admin On-Demand Tool
- [x] Added `buildOtaGmailQuery()` and `applyManualOtaPhoneOverride()` in `src/lib/ota-import-rules.ts` and updated `src/routes/api/public/hotelzify-poll.ts` to accept `booking_id`, `phone`, and `force_resync=1` (bypassing lookback window & processed-message skips for targeted vouchers, preserving dry-run previews, and returning `target_booking_pms_id` + `already_in_pms` metadata).
- [x] Added **Manual Booking Import (On-Demand)** card in `src/routes/_authenticated/settings_.integrations.$id.tsx` with OTA Booking ID input, optional Guest Mobile Number override, `Allow re-sync` checkbox, **Preview (Dry-Run)** and **Import Booking (Live)** controls, parsed voucher summary, and direct PMS booking link.
- [x] Added automated tests in `tests/manual-ota-import.test.ts`.

## Previous — Fix OTA Booking Items Sanitization & Check-In Room Assignment Fallback
- [x] Added migration `0039_repair_missing_ota_booking_items.sql` + journal metadata to backfill missing `'Oak Room'` `booking_items` rows for `HEXB-6C3CBD` and `HEXB-BEC3C5`.
- [x] Added `sanitizeOtaItemForDb()` in `src/lib/ota-import-rules.ts` and wired it across both `refresh_unassigned_ota_items` RPC and `booking_items` inserts in `src/routes/api/public/hotelzify-poll.ts` so `adults_per_room` and `extra_adults_per_room` are never sent to PostgREST.
- [x] Added `deriveRequiredMix()` fallback from `booking.room_details` and auto-backing `booking_items` row creation in `RoomAssignmentDialog` (`src/components/room-assignment-dialog.tsx`), verified by `tests/ota-item-persistence.test.ts`.

## Previous — Unified Hotel Logo Animation, Stable Portal View & Elimination of Legacy "H" Icon
- [x] Replaced template "H" PWA/touch icons (`public/icon-192.png`, `public/icon-512.png`, `src/assets/pwa-icon-512.png`) with Hotel Excella's gold Crown Crest, created dedicated SVG/PNG assets (`public/favicon-excella.svg`, `public/favicon-tsi.svg`, `public/icon-tsi-192.png`), updated `public/manifest.webmanifest` and `__root.tsx`, and removed the remaining `"H"` glyph from `src/routes/[.]lovable.oauth.consent.tsx`.
- [x] Created `setBrowserTabBranding` (`src/lib/dynamic-favicon.ts`) and wired it in `/portal/:token` (`src/routes/portal.$token.tsx`) so browser tab title, SVG/PNG favicon, and touch icon dynamically switch to each booking's hotel brand without cross-property leakage.
- [x] Tuned the unified splash animation & unmount timers to `2.5s` (`0%–72%` hold + smooth fade-out in `src/styles.css`, synchronized `2500ms` timers in `src/components/startup-splash.tsx`, and matching `.startup-badge-mark` reveal), verified by `tests/property-splash.test.ts` and `tests/dynamic-favicon.test.ts`.

## Previous — Comprehensive Multi-Property Isolation, Group Administration & TSIB-BC05D9 Fixes
- [x] Added Admin/Owner **"All Properties (Group View)"** (`activePropertyId = "all"`) mode across `PropertyContext` and `<PropertySwitcher />`, keeping staff locked to their assigned hotel.
- [x] Added migration `0035_comprehensive_multi_property_isolation.sql` and scoped Staff/Attendance/Payroll (`staff-hr-api.ts`, `staff.tsx`, `attendance.tsx`, `salary.tsx`), Storeroom Inventory & HK consumption (`inventory-items-api.ts`, `inventory-movements.ts`, `hk-tasks.ts`, `operations.inventory.tsx`), Independent Night Audits + **Executive Group Night Audit Console** (`night-audit-api.ts`, `night-audit-sessions-api.ts`, `night-audit.index.tsx`, `night-audit.history.tsx`, `night-audit.eod-report.tsx`), Laundry batches (`laundry.tsx`), CRM leads (`customers.tsx`), Tasks (`tasks-api.ts`, `tasks.tsx`), Activity Log (`activity-log.ts`, `reporting.activity.tsx`), and Charge Catalog (`charge-catalog-api.ts`, `operations.charge-catalog.tsx`).
- [x] Replaced hardcoded Excella splash assets in `StartupSplash` with dynamic property identity resolution (`StartupSplashContent`, `PropertyStartupSplash` on `/portal/:token`, gold `TSI` monogram badge fallback for Hotel The Sunrise Inn, crown crest for Hotel Excella) verified by `tests/property-splash.test.ts`.
- [x] Upgraded HEOS Copilot draft schema, system prompt, deterministic parser (`parseBookingText`), and canonical preview reconciliation (`buildCopilotPreview`) for pets (`medium` ₹750 / `large` ₹1,000), extra beds/adults, early/late check-in/out, arrival times, pure room tariffs, and refundable security deposits (`tests/copilot-booking-extras.test.ts` + `tests/multi-property-segregation.test.ts`).

## Current request — Strict Multi-Property Data & Notification Segregation
- [x] Stamped non-null `property_id` across `src/lib/notification-engine.ts` and all booking, payment, cancellation, complaint, OTA poll, test push, and portal review emitters, plus `notify_lead_abandoned()` and `process_ota_cancellation()` in `drizzle/migrations/0034_strict_notification_property_segregation.sql`.
- [x] Tightened `public.notifications` RLS in migration `0034` to enforce `public.is_admin() OR property_id = public.current_assigned_property_id()` across `FOR ALL` without `property_id IS NULL` leaks, and scoped `src/lib/notifications-api.ts`, `<NotificationBell />`, and `/notifications` strictly to `activePropertyId`.
- [x] Added `<BookingPropertyGuard />` (`src/components/booking-property-guard.tsx`) and `useActivePropertyId` mismatch/access isolation to `/bookings/:id` and `/bookings/:id/edit` (preventing folio leakage and showing `Property Mismatch` with manual switch for Admin/Owner or `Access Denied` for staff), verified by `tests/property-segregation.test.ts`.

## Current request — Invoice Multi-Room Clarity & Header Logo Auto-Adjustment
- [x] Added `stay.totalRooms` to canonical `InvoiceDocModel` (`src/lib/invoice-document.ts`), prefixed multi-room accommodation lines (`3 × Oak Room`), and replaced blank/dash unassigned `Room(s)` cells with `"3 Rooms"` / `"1 Room"` across `InvoiceDialog` (`src/components/invoice-dialog.tsx`) and `renderInvoicePdf()` (`src/lib/invoice-pdf.ts`).
- [x] Replaced rigid square `object-cover` header logo containers with proportional auto-width `object-contain` containment across `<BrandHeader />` (`src/components/app-sidebar.tsx`), `<BookingCard />` (`src/routes/_authenticated/bookings_.$id.tsx`), `<InvoiceDialog />`, and widened PDF logo bounding box (`84 × 52`) in `src/lib/invoice-pdf.ts`, verified by `tests/invoice-document.test.ts`.

## Current request — Dedicated "Rooms & Rates" Sidebar Section & Fully Dynamic Categories
- [x] Added Admin/Owner-only **Rooms & Rates** expandable navigation section (`src/components/app-sidebar.tsx`) with **Room Master** (`/rooms`) and **Rates & Pricing** (`/rates`) using `isGroupSectionActive()` child-route highlighting.
- [x] Removed `ORIGINAL_PROPERTY_ID` bypass in `usePropertyRoomTypes()` (`src/hooks/use-property-room-types.ts`) so Hotel Excella, Hotel The Sunrise Inn, and any future hotel load sellable categories directly from `room_rates`.
- [x] Added **Add Category / Rate** + `AddCategoryRateDialog` (`src/routes/_authenticated/rates.tsx`) and `+ Custom Category` creation in Room Master (`src/routes/_authenticated/rooms.tsx`) replacing legacy `["Oak", "Mapple"]` fallbacks, covered by `tests/rooms-and-rates-sidebar.test.ts`.

## Current request — Universal Property & Brand Parameterization + One-Click Security Deposit Action
- [x] Parameterized property domain/link resolution (`buildPropertyDomainConfig()`, `registerDynamicProperties()` in `src/lib/property-domain.ts`), branding monogram/identity resolution (`derivePropertyMonogram()`, `resolvePropertyBranding()` in `src/lib/branding.ts`), and added `usePropertyBranding()` (`src/hooks/use-property-branding.ts`) so newly added `properties` table rows work zero-code without Excella cross-leakage.
- [x] Replaced hardcoded `"Hotel Excella"` / `"HE"` / `"H"` branding in `<BrandHeader />` (`app-sidebar.tsx`), `Topbar`, `BookingCard` (`bookings_.$id.tsx`), `quotes-api.ts`, `share-quote.ts`, `whatsapp-pitch.ts`, `whatsapp-booking.tsx`, `night-audit-stepper.tsx`, `salary.tsx`, and `portal.$token.tsx` (Order Food now adapts to `websiteUrl` or WhatsApp room service for any property).
- [x] Added one-click Security Deposit collection (`collectSecurityDeposit()` in `bookings-api.ts`, `"None Held"` state + `+ Collect / Hold Deposit` + `<CollectDepositDialog>` in `security-deposit-card.tsx`), verified by `src/lib/branding.test.ts` and `src/routes/_authenticated/bookings_.$id.test.tsx`.

## Current request — Multi-Property Front-Office Copilot Operations Suite
- [x] Expanded HEOS Copilot (`copilot.functions.ts`, `copilot-stay-ops.ts`, `copilot-queries.ts`, `copilot-update.ts`, `copilot-booking.ts`, `use-copilot-chat.ts`, `copilot-drawer.tsx`) with dynamic property context injection (`property_id`, `property_name`, `booking_prefix`, `room_categories`), per-property isolated sessions (`copilotSessionKey`), and interactive 1-click Action Preview Cards for 8 new front-office operations: Room Shift, Extend Stay, Folio Charges, Fixed/% Discounts, Security Deposit Refund/Claim, Housekeeping Status, Owner/Admin-guarded Cancellations & No-Shows, and WhatsApp Invoice/Payment-Link Dispatch.
- [x] Added unit test suites covering dynamic property prompts & normalization (`src/lib/copilot.functions.test.ts`), all 8 action preview/execution paths (`src/lib/copilot-stay-ops.test.ts`), and property-isolated session/card rendering (`src/hooks/use-copilot-chat.test.ts`).

## Current request — Multi-Date Per-Night Inventory Validation & Edit-Form Stay Sync
- [x] Updated `updateBookingStay()` (`src/lib/booking-stay.ts`) with `computePerNightRoomDemand()`, active status filtering (`Removed` / `Cancelled` / `Checked-Out`), per-night availability verification, property-scoped lookup, and optional in-memory `items` parameter passed from Edit Booking (`bookings_.$id_.edit.tsx`) and Quick Booking (`bookings_.quick.tsx`) so split/multi-date group bookings evaluate peak simultaneous per-night demand instead of naively summing across dates (`src/lib/booking-stay.test.ts`).

## Current request — Copilot Session Safety & Multi-Property Quick Booking
- [x] Fixed `undefined.length` crash in `PreviewCard` (`src/components/copilot/copilot-drawer.tsx`), sanitized legacy/corrupted `heos-copilot-session-v1` payloads in `loadCopilotSession()` (`src/hooks/use-copilot-chat.ts`), and wrapped Copilot chat content inside `<CopilotErrorBoundary>` with a 1-click **Reset Copilot Chat** action (`src/hooks/use-copilot-chat.test.ts`).
- [x] Unlocked Quick Booking (`src/routes/_authenticated/bookings_.quick.tsx`) for all properties (`hotel-excella`, `hotel-the-sunrise-inn`, etc.) by removing `QuickBookingGate` and replacing hardcoded Oak/Mapple state with dynamic `usePropertyRoomTypes()`, `initQuickCategorySelections()`, and `buildQuickBookingCategoryItems()` (`src/lib/quick-booking-categories.ts`, `tests/quick-booking-multi-property.test.ts`).

## Current request — Multi-Date & Group Booking Engine (Unified Schedule, Per-Room Multiplier, Security Deposit)
- [x] Replaced the split Primary + collapsed Additional Rooms accordion in `StayFormSections` with a unified `LineItemsEditor` (`minItems={1}`) supporting per-leg dates, automatic master `check_in`/`check_out`/`nights` derivation (`computeBookingDatesFromItems()`), and per-room `adults_per_room` / `extra_adults_per_room` multipliers (`applyPerRoomGuests()`) across New Booking, Edit Booking, Quick Booking, Quote Estimator, WhatsApp Booking, and Copilot (`parseBookingText` / `buildCopilotPreview` / `createCopilotBooking`).
- [x] Added additive SQL migration `drizzle/proposed/0033_add_booking_security_deposit.sql` (`security_deposit_amount`, `security_deposit_status`, `security_deposit_notes`, `security_deposit_refunded_at`, `security_deposit_refund_mode`), kept refundable deposits 0% GST outside accommodation revenue, included held deposits in `grandTotal` and folio balance due, and added `<SecurityDepositCard>` folio actions (Refund Deposit / Deduct for Incidentals) on Booking Details.
- [x] Applied deposit tracking in Lovable Cloud as registered migration 0033; generated booking types refreshed.
- [x] Verified signed-in manual and Copilot creation/read-back of the 8 Oak + 6 Oak + 4 Mapple benchmark: ₹56,000 stay + ₹10,000 deposit − ₹33,000 UPI advance = ₹33,000 due; deleted temporary bookings/customers and removed test role. Corrected Copilot preview guest counts and post-create stale room information; 329 tests pass, one opt-in database test skipped, preview build OK, phone form has no horizontal overflow.
- [ ] Publish this closure's frontend corrections; production verification and separate Quick Booking / WhatsApp / quote end-to-end checks are not included in this closure.

## Current request — HEXB-5F30AF Restoration & Room Details Sync Safeguard
- [x] Prepared idempotent SQL restoration & trigger safeguard in `drizzle/proposed/0032_restore_hexb_5f30af_and_room_details_sync_trigger.sql` (reverts 9 removed items on `0806a014-583d-4601-bf40-1203031a9f50`, logs `item_restored` audit entries in `booking_item_activities`, recomputes canonical booking amounts/taxes/`room_details`, and installs `trg_booking_items_sync_room_details` guarded by `pg_trigger_depth() > 1`).
- [x] Added shared `summarizeActiveBookingRoomDetails()` and `syncBookingRoomDetails()` in `src/lib/booking-pricing-sync.ts`, wired into `recomputeBookingAmount()`, `syncParent()` (`src/lib/booking-item-operations-api.ts`), and `bookings_.$id_.edit.tsx` so `bookings.room_details` stays aligned with active non-removed items.

## Current request — Owner Group Consolidated Dashboard ("All Properties")
- [x] Added read-only, caller-scoped `getGroupDashboardMetrics` aggregator (`src/lib/group-dashboard.ts` & `src/lib/owner-dashboard.functions.ts`) spanning `hotel-excella` and `hotel-the-sunrise-inn` in batched window queries using `countOccupiedRoomsOnDate`.
- [x] Added `/group-dashboard` (`src/routes/_authenticated/group-dashboard.tsx`) guarded to Owner/Administrator roles with `reporting.analytics.view`, showing combined group occupancy, Today / 7-Day Trend views, Cash/UPI/Gateway-Card collections with per-hotel splits, top pending folios (`HEXB-` vs `TSIB-`), movement totals, and 1-click drill-downs into House View / Dashboard.
- [x] Added **All Properties** option to `PropertySwitcher` and **Group Dashboard** navigation entry in `AppSidebar` for Owner/Admin users.

## Current request — close Antigravity database rollout
- [x] Applied missing housekeeping assignment prerequisite and proposed 0029 hotel isolation as registered migrations 0029/0030; confirmed 21 restrictive policies, active profile guard, 15 Sunrise rooms and identical copied signature.
- [x] Verified mobile Owner switching and assignments screen as a temporary user; live Front Office reads all 15 Sunrise rooms, cannot read Excella rooms/bookings or reassign itself. Found and fixed circular housekeeping/room RLS in migration 0031; 24 focused application tests pass.
- [ ] Owner-supplied business details, staff-to-hotel mapping, custom domain ownership/DNS and real payment verification remain external launch prerequisites; publication is not included in this database closure.

## Current request — Sunrise Inn multi-property launch hardening (PR / handoff)
- [x] Authoritative per-property Branding, Operations, and Payment Settings (`app_settings` namespaced keys + `properties` sync) with zero Excella legal/GST/contact/UPI leakage onto Sunrise Inn invoices, portal, booking engine, or review links; Sanvi Group authorised signature inherited/copied cleanly (`0029` auto-copy + 1-click copy button + invoice fallback) while tax-invoice download/print/share stays gated when required Sunrise legal identity is incomplete.
- [x] Scoped remaining operational UI/APIs (`bookings`, `bookings_.$id`, `dues`, `rooms`, `rates`, `housekeeping`, `housekeeping_.assignments`, `laundry`, `complaints`, `payments-reports`, `reporting.owner-dashboard`, `reporting.housekeeping`, `reporting.laundry`, `calendar`, `reports`, `analytics`, `whatsapp-inbox`, `copilot`, `room-inventory`, `room-assignment-*`) and added Owner/Admin `assigned_property_id` management in User Management.
- [x] Updated all 4 Utilities (`Counter UPI`, `Quote Estimator`, `GST Calculator`, `Payment Links`) to read active property settings/rates/branding and block Sunrise Counter UPI QR until a Sunrise VPA is configured.
- [x] Hardened domain allowlists and host-vs-query precedence (`src/lib/property-domain.ts`, `src/lib/public-url.ts`), keeping `book.thesunriseinn.in` / `guest.thesunriseinn.in` explicitly inactive (`customDomainActive: false`) while using Excella fallback links and adding `noindex, nofollow` + invalid `?property=` protection on public guest routes.
- [x] Prepared additive restrictive RLS + tampering-guard SQL in `drizzle/proposed/0029_multi_property_security_and_scoping.sql` (without altering already-applied `0027` or `0028`).
- [ ] **Externally blocked launch tasks** (see `SUNRISE_LAUNCH_CHECKLIST.md`): configure Sunrise Inn legal identity / GSTIN / official address / reception & WhatsApp phone / Counter UPI VPA / logo, assign Sunrise staff `assigned_property_id` values, verify domain ownership & DNS/HTTPS before toggling `customDomainActive: true`, and run live Razorpay / phone verification after publish. Proposed 0029 is applied with the missing housekeeping prerequisite and recursion fix; signature copy verified.

## Current request — apply 0027 and prepare Antigravity launch handoff
- [x] Applied the prepared 0027 SQL as tool-registered migration 0028; verified legal identity fields, both cash property columns, receipt inheritance and service-only WhatsApp draft execution. Zero receipt/property mismatches; 11 focused regression tests pass.
- [x] Delivered an independent Antigravity prompt covering editable property settings, operational/security scoping, utilities, guest identity, domain activation and launch verification.
- [x] Multi-property launch hardening code, tests, proposed `0029` RLS migration, and `SUNRISE_LAUNCH_CHECKLIST.md` completed on branch `feat/sunrise-launch-hardening`.

## Current request — multi-property Stage 1
- [x] Mobile property selector opens above the menu drawer.
- [x] New Booking shows the active hotel's categories and tariffs; bookings save under that hotel with TSIB- references for Sunrise Inn; room lines inherit the hotel.
- [x] Quick Booking directs Sunrise Inn staff to New Booking.
- [x] Sunrise-specific invoices/branding, guest portal/WhatsApp form per hotel, cash/reports/operations scoping, and domain routing fallback completed in code (`customDomainActive: false` until DNS/Lovable custom domains are connected).

---

### Parked / Historical Backlog & Earlier Milestones (preserved for reference)
> Note: Many items checked or open below reflect earlier milestones prior to the multi-property rollout; core multi-property Stage 1–2 code and invoice/portal/utility fixes above supersede older open checkboxes for those areas. Unrelated items (e.g., MuleSoft follow-ups, photo compression audit on remaining entry points, Guest Service Desk) remain separate parked initiatives.

## Current request — restore multi-property room boards
- [x] Applied the prepared foundation SQL unchanged under a non-conflicting registered filename; verified 23 active Excella rooms, 15 Sunrise Inn rooms and default rates ₹2,250/₹2,500.
- [x] Removed the duplicate mobile-header property selector; retained the sidebar selector.
- [x] Temporary admin test user verified fully loaded Excella → Sunrise Inn → Excella House View, all 15 Sunrise rooms, dashboard room counts and mobile menu switching; five room-board tests pass and preview build OK. Shared cash/complaint dashboard tiles are not property-specific yet. Publication remains required.
- Full property-specific booking writes, branding, finance and server-enforced staff isolation remain a separate rollout; do not treat this foundation as full multi-property readiness.

## Current request — House View missing category data
- [x] Scope House View and dashboard to buffered date windows, retain active stays and load complete paginated related rows before placement; preserve first-free matching-category placement.
- [x] Temporary signed-in test user verified HEXB-9B12D0 under Mapple in virtual 106, week navigation and Today return, and mobile layout without runtime errors; 40 window/placement/day-use tests pass and preview build OK. Publication remains required; no booking records changed.

## Current request — staff day-use bookings
- [x] Enable same-day rate resolution, inventory, duplicate checks and physical room availability; public forms keep one-night minimums and count active day-use holds.
- [x] Enforce Front Office/Admin/Owner day-use writes and full-day overridable pricing; New Booking, Quick Booking and Copilot default an adjustable 6 PM departure.
- [x] Verified temporary admin 9 AM–1 PM creation, saved ₹2,500 and times, no early/late charges, check-in/out, zero-night history, overnight reuse, Front Office creation and reversed-time rejection; test records removed.
- [x] Housekeeping database writes and unauthenticated same-day availability rejected; 285 tests pass, one unrelated opt-in database test skipped, preview build OK. Live AI conversation and production publication are not exercised.

## Current request — complete remaining historical photo compression
- [x] Compressed 263 remaining photos in-place: 252 payment screenshots, 8 cash attachments and 3 guest documents; 620,530,702 bytes reduced to 42,729,747 bytes (93.1% smaller). Preserved every object path and non-image original; each replacement decoded and saved bytes read back exactly. No extra test suite run.

## Current request — universal guest-party labels
- [x] Apply shared adult/child wording to booking summaries, House View, pricing, portal, confirmations, Copilot, quote/booking messages and invoice surfaces; preserve stored counts and prices. Legacy unclassified totals remain Guests.
- [x] 61 focused guest/booking/invoice regressions pass; preview compilation OK; signed-in Quick Booking shows 4 Adults · 1 Child at desktop and phone widths without saving a booking.
- [x] Deferred historical receipt compression completed on 2026-11-22; see batch results above.

## Current request — storage and operational safeguards
- [x] Remove redundant noon Night Audit; retain 8:15 AM IST daily runner.
- [ ] Apply shared 1600px / 280 KB / 82% photo compression across all upload entry points; preserve non-image originals.
- [x] Recompress historical photos in-place across every bucket; preserve object paths and verify read-back. Remaining batch completed on 2026-11-22.
- [x] Purge integration and completed schedule logs older than 24 hours; configure daily retention.
- [ ] Apply agreed Housekeeping data-access restrictions while retaining complaints/tasks access.
- [x] Enable agreed FabHotels and Booking.com lead sources.
- External database migration and Guest Service Desk remain excluded.

## Agreed inbox tools and operational checks
- [x] Direct-price quote, standard guest portal sharing, prefilled booking conversion, compact four-stage selector and authored internal notes; no staff assignments. Signed-in note/stage read-back, mixed-room conversion and standard portal message verified; 78 focused tests pass.
- [x] Audit three real invoices without changing historical bookings: HEXB-962606, BE-261120-Z0AJ and HEXB-042578 have no synthetic rows; table/discount/taxable and folio totals reconcile; PDFs render. Shared invoice/guest safeguards pass.
- [x] Verify saved compressed photo read-back (8.97 MB to 2.03 MB, temporary customer UI plus storage download) and desktop/mobile House View with live data, search and legends; no runtime errors. No occupancy operations changed.
- [x] User reviewed prior fixes, published them, and verified physical-phone push delivery; these are closed.

## Current request — OTA cancellations and discount percentage
- [x] Recognize cancellation subjects/body ahead of old table status, accept cancellation emails through editable integration filters, and prevent older confirmations from recreating cancelled reservations.
- [x] Apply service-only booking-locked cancellation, release unused allocations, and offset OTA prepaid receipts without cash movement; preserve separate staff payments and refuse physical-stay history. Database replay test proves one refund and one alert, with anonymous/staff execution denied.
- [x] Synced HEXB-428826 / 2ATAF8: Cancelled booking/items, no room holds, ₹1,890 OTA offset, ₹0 net advance and due; authenticated booking page read-back verified. YTIMRR cancellation saved as an external cancellation because no HEOS booking exists.
- [x] Shared discount percentage shown beside amounts on desktop/mobile; 74 focused tests pass and preview build OK. No pricing or tax formulas changed. Publishing is still required for future production email sync.

## Current request — consistent assignments and contact-first WhatsApp pricing
- [x] Cross-app sweep: staff edits preserve item IDs; assigned/history-bearing room removal is refused; direct/bulk check-in and every assignment caller reconcile live links; duplicate assignment is rejected. Read House View/placement, in-house rooms, availability, stay resize, night-audit pending/close, moves, OTA refresh, WhatsApp capture/inbox and abandonment functions. 262 tests pass and authenticated temporary direct check-in plus staff edit preserve the original room/item. Full House View replay, published verification and physical-phone delivery remain unverified; no settled records/settings/permissions changed.
- [x] Prevent detached room assignments in OTA refresh and shared check-in; leave past bookings unchanged.
- [x] Require valid mobile and selected rooms, and save a contactable enquiry before revealing WhatsApp prices.
- [x] Run regression tests and verify phone/desktop pricing and signed-in assignment handling: 258 tests passed; temporary booking reused its original room through check-in; contact-only enquiry appeared in inbox; verification records removed. Full House View screen replay remains a live-verification task below.

## Current request — Owner access and five-minute abandonment
- [x] Sweep shared page/sidebar gates, operational controls, settings, reports, staff aliases, MCP, push audience, live policies/functions and abandonment capture/sweep/notifications. Corrected Owner permission previews/effective lookup, notification administration guard and shared stay-edit role guard; verified named Owner pages and 22 focused tests. No settled records or unrelated settings changed.
- [x] Give Owner/Admin full page access through authenticated roles and permissions; named owner verified on user management, roles, access, settings, calendar, owner reports, housekeeping and laundry with no runtime errors and no missing admin permissions.
- [x] Set abandonment to five minutes and check each minute; saved settings and active schedule verified, 29 focused regressions passed.

## Current request — configurable OTA imports and WhatsApp abandonment
- [x] Add configurable room-count, payment-mode and category mappings with generic provider parsing.
- [x] Preserve GST-inclusive OTA totals, record prepaid payments only, expand rooms and recover orphan imports; TU7C6I restored with three rooms, five guests and ₹14,601 inclusive total. Preserve staff-assigned/check-in room rows and existing receipts.
- [x] Hide all pre-selection WhatsApp charges and capture unfinished room selections in leads/inbox/notifications; valid guest contact required, existing 10-minute abandonment window verified.
- [x] Run 250 rule regressions and verify public capture, signed-in inbox, abandoned alert, configurable parser preview, live OTA recovery and idempotent prepaid replay; temporary data removed.

## Previous request — WhatsApp booking form only
- [x] Hide room-category tariffs before selection and use the approved actual-prices request notice; verified live phone/desktop selection and deselection, GST-inclusive ₹2,500 breakdown and 15 regression tests; full WhatsApp message unchanged.
- FabHotels/OTA pricing, payments, multi-room allocation and recovery are deferred to a separate request.

## Phase 1 — guest bookings, breakdowns and alerts
- [x] Correct multi-room early check-in, late check-out and extra-adult quantities through shared pricing; verified BE-261118-5RIC in reception, proforma and guest portal.
- [x] Add zero-default room-category selectors, children, live rates and sticky estimated total; require at least one room. Desktop and 390px phone layouts verified.
- [x] Persist mixed-category requests with canonical allocation and atomic server-side inventory validation; verified Oak + Mapple and child allocation.
- [x] Ensure unpaid WhatsApp bookings reach the linked inbox and notification bell; verified real test submission and signed-in read-back.
- [x] Repair operational push audience targeting and subscription recovery; authenticated dispatch accepted by both registered devices (sent 2, pruned 0).
- [x] Run 236 regression tests and verify guest submission, saved rooms, inbox and alerts end-to-end; remove test booking data.
- [ ] Phase 1 release and physical-phone checks: publish latest changes, then verify notification display with app closed/backgrounded and after reinstall — requires publication and access to the user's phone.

- [x] Complete status-aware booking invoice action and company/GST editing in reception and guest invoice menus.
- [ ] Remove synthetic adjustment rows by allocating recorded accommodation totals to room rates; preserve real extras, charges, discounts and tax.
- [ ] Verify three real bookings, company billing read-back, PDF downloads and phone layout; save completed changes.

- [x] Upgrade the shared invoice model, PDF and viewer across reception, House View, guest portal and read-only integrations; verified real booking invoice download and 29 financial/identity safeguards.
- [x] Centralize editable hotel/legal identity, contact, logo, signature and footer in Branding, preserving existing settings.
- [x] Add guest company/GST editing through the existing customer profile; verified saved billing details and desktop PDF with the supplied crown and existing signature.
- [x] Fix the existing notification-bell hook-order crash encountered while checking phone invoices; no notification operations changed.

- [x] House View: desktop second row with Legend, date navigation, wide Search and Stats last; mobile Legend in ROOM opens a shared-content dialog. Preview build OK and 38 occupancy/display regression tests pass; hotel operations unchanged.
- [ ] Verify the revised House View desktop/mobile controls with live bookings — blocked on preview sign-in; own-account session mint found no matching user, and multiple users prevent automatic selection.

- [x] Replace the earlier opening sequence with one authentic crown-logo reveal and matching login branding; desktop/mobile rendering, once-per-session playback, reduced motion and 10 safeguards verified.

- [x] Add automatic browser-side photo compression to guest IDs, staff documents, receipts, and payment screenshots; six safeguards pass, real browser sample shrank 91% with readable text, PDFs unchanged.
- [x] Add a brief gold hotel crest opening animation with reduced-motion support; desktop/mobile crest rendering, fade-out and reduced motion verified without console errors.
- [ ] Verify a saved photo upload and read-back through the staff/guest UI — blocked until the user signs in to the preview; own-account session mint found no matching account.
- [x] Part 1: Replace startup and login logo with the supplied white-background logo, preserving the existing animation; phone/desktop inspected using the registered asset's exact pixels because localhost does not serve the asset CDN path.
- [x] Part 2: Add expected arrival/departure slots, visible per-room charges and Best Price Assured; save flags through canonical per-room booking allocation/pricing; 35 safeguards and phone/desktop form interactions pass.
- [ ] Verify Part 2 saved booking, timing charges, and House View read-back with a real request — blocked on staff sign-in; own-account session mint found no matching account.
- [ ] Part 3: Live/History WhatsApp inbox, internal notes, direct quote, payment link and one-click dispatch — paused at budget checkpoint because the remaining estimate risks exceeding this request's 3-credit cap.
- [x] Check recorded build-credit use between parts; stopped before Part 3 at 2.00 credits recorded, reserving the remainder for verification and saving completed work.

- [x] Restrict Cancel and No-Show to owner/admin across UI, shared calls, database writes, and the guest portal; no approval workflow.
- [x] Run 64 focused permission/lifecycle/display regression tests and verify the admin cancellation control in the preview; staff UI remains unverified because no staff test account was selected.

- [x] Fix only House View grouped multi-day booking rendering; 38 targeted display and occupancy regression tests pass, preview build OK; operational engines unchanged.
- [ ] Verify HEXB-0241CF visually in authenticated House View — blocked until the user signs in to the preview.

- [x] Register a dedicated confidential OAuth client for MuleSoft with `https://mulesoft.com` as its exact redirect URI.
- [x] Verify OAuth discovery, client registration, callback binding, and MCP protection remain intact.
- [x] Provide the MuleSoft Client ID and Client Secret through a private deliverable.
- [x] Apply the required routine package security update and confirm the preview build remains healthy.
- [x] Provision a dedicated `mulesoft@hotelexcella.in` owner-equivalent service identity on first authenticated use.
- [x] Add a MuleSoft-only client-credentials adapter and dedicated MCP endpoint without changing Claude OAuth.
- [x] Verify deployed MuleSoft token issuance, MCP initialization, `whoami`, and all 21 registered read-only tools after publishing.

## Payment Links (standalone)
- [x] Create Razorpay link (SMS + WhatsApp share), expiry, recent links with Paid/Expired status
- [x] Utilities → Payment Links console: stats, search/filter, copy/WhatsApp/cancel, Convert to Booking and Link to Existing Booking (records one Razorpay receipt)
- [x] Daily purge of integration sync logs older than 24h; old schedule logs cleared; FabHotels/Booking.com lead sources confirmed present
- [ ] WhatsApp booking form fixes (garbled characters, share image, FAQ/sticky polish)
- [ ] Housekeeping role scope; GST calculator, UPI QR, stay quote (later, with multi-property/SaaS)

## Post-merge live activation
- [x] Activated pending notification and operational property isolation; replaced incompatible legacy activity setup safely.
- [x] Verified live Sunrise staff isolation, admin All Properties screens, activity read-back and TSIB-BC05D9 TSI splash using a temporary test account; 390 tests passed (one existing skipped).

## Current request — WhatsApp availability recovery
- [x] Add property-safe initial preload, ten-second request deadline, retry and selected-room feedback.
- [x] Verified rooms in initial HTML without JavaScript; desktop/390px selection, date changes, invalid-date clearing and failed-request retry pass without page errors. All 17 focused tests pass; preview build OK. Publication is required for the live site.
