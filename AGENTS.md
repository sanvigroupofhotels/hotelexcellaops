# Architecture Rules

- SECURITY DEFINER permission helpers never authorize via current_user (the function owner); use protected caller roles. Exceptional Super Admin coverage uses the verified account UUID plus its protected admin role, never editable profile email. Profile assignment guards recognize verified service request roles only for pre-authorized server writes.

- Property room-board cohorts scope assignments through their parent booking as well as bookings/items; otherwise assignments reintroduce another property's reservations. Legacy rate callers default to the original property and upsert against the composite property/category key.

- Operational boards use date-window cohort loading with paginated caller-scoped reads and complete related rows; cache under the bookings prefix so existing mutation invalidations refresh all room and balance information together.

- Staff day-use stays keep equal persisted dates; shared rates, inventory, occupancy and expected-time planning handle one billable day, while database role/permission guards exclude public creation and actual checkout releases occupancy.

- HEOS MCP is one-hotel-per-instance; all tools derive scope from the authenticated identity and never accept a hotel selector.
- MCP data access always forwards a verified HEOS bearer through caller-scoped RLS and `my_permissions()`; tool handlers never use service-role access.
- Machine integrations use dedicated auditable HEOS identities, never human impersonation; their credential exchange is isolated from interactive OAuth.
- MCP write tools remain unavailable until explicitly implemented through canonical HEOS engines with confirmation and audit safeguards.
- House View grouped-chip geometry stays in a display-only helper; multi-day groups use separate tracks to preserve spans without changing occupancy engines.
- House View owns its responsive controls outside the shared Topbar; desktop inline and mobile dialog legends share one content renderer so layout changes cannot alter booking operations or diverge in meaning.
- Cancellation and No-Show use a fresh caller-scoped role check before side effects plus database transition guards on bookings and booking items; UI role flags alone cannot authorize writes.
- Upload and historical photo compression use the same dynamically loaded browser-only helper; historical replacement preserves object paths, checks reduced size and decodability before writing, and reads back saved bytes. Preserve non-image originals and fall back on codec failure.
- Keep one shared display-only startup reveal, claimed once per browser session after hydration; exclude machine/OAuth endpoints and skip reduced motion so authentication and navigation never wait for it.
- Public WhatsApp booking slot selections use canonical timing windows and per-room allocation/pricing; never fabricate exact expected timestamps from a pricing-window selection, which would imply an arrival time the guest did not provide.- Booking duplicate detection runs through one shared lookup (booking-duplicates-api) as an advisory confirm before creation; every channel reuses it so rules never diverge.
- WhatsApp Inbox reads the leads table via listLeads and reuses checkBookingDuplicates for its active-stay banner; it never writes bookings directly.
- All invoice surfaces use loadInvoiceData after caller/token authorization, buildInvoiceDocument, and one PDF renderer; this prevents omitted charges, identity, room numbers or guest billing from diverging.
- Branding is the authoritative editable document identity; legacy hotel settings are read-only fallback data so older settings remain compatible without competing editors.
- Invoice presentation preserves stored folio totals and canonical pricing, splits existing accommodation GST at the hotel place of supply, and saves billing only to the linked customer through caller-scoped access.
- WhatsApp mixed-category requests share one allocation/estimate planner and an atomic service-only inventory transaction; this keeps estimates, persisted guests and room holds aligned.
- Additional stay breakdowns aggregate typed quantities in shared pricing; portal and invoices consume them without independent fee formulas.
- Push dispatch resolves operational audiences from current user roles rather than a cached single subscription role; role changes must immediately change delivery eligibility.
- OTA imports share browser-safe email parsing and pure room/category/payment rules; preserve config extensions, staff-assigned room rows and existing receipts, and use a locked idempotent payment operation so re-sync cannot duplicate prepaid credits.
- OTA cancellation uses one service-only booking-locked transaction scoped to integration/reference; refuse physical-stay history, release future holds, and offset only unrefunded OTA receipts without cash movement. Cancellation events bypass optional update filters and cannot recreate an active booking.
- Discount percentages are display-only shared pricing results based on the same original item total as the existing discount; never alter stored charges or tax calculations to add the percentage.
- Guest-party summaries use the shared display-only formatter; retain unclassified legacy totals as Guests rather than inventing an adult/child split.
- WhatsApp pre-submit selections capture leads without inventory holds; reuse the CRM inactivity sweep and notification routing so abandoned enquiries remain contactable without reserving rooms.
- WhatsApp prices reveal only after valid contact and selected rooms are persisted as an enquiry; a missing name uses a neutral enquiry label so contact capture does not depend on name entry.
- OTA item refresh uses a booking-locked transaction that refuses assigned/lifecycle rows; assignment writes share the lock, and check-in reconnects unlinked live holds through caller RLS before evaluating room gates.
- Staff booking edits update matched item IDs in place and refuse removing linked or lifecycle-bearing items; direct and bulk check-in share caller-scoped link reconciliation so no entry point detaches physical-stay history.
- Administrator page access derives only from protected roles; Owner inheritance must match shared UI/server checks, access previews and database permission functions/policies, while explicit permission denies remain effective.
- Inbox offers, stages and staff notes use append-only caller-scoped lead activities; conversion opens the canonical booking form and payment sharing reuses the existing portal token and message so no parallel booking or payment engine is introduced.
- Standalone payment links attach to bookings only through linkPaymentLinkToBooking, which claims an unlinked Paid link atomically before recording one receipt; prevents duplicate folio credits.
- Balance-due checkout overrides require a written reason (assertCheckoutAllowed ignores allowOverride without overrideReason) and UI uses runCheckoutWithOverride for audit; the 5 PM sweep_stay_completed only closes zero-balance stays so unpaid guests are never silently checked out.

- Booking/item status sync lives in DB triggers: parent terminal status cascades to open items; last item checkout promotes a Checked-In parent. Both guard with pg_trigger_depth() to avoid recursion; check-in derivation stays in app code to avoid the full-assignment gate.
- New staff bookings stamp the active property; DB triggers swap the default reference prefix to the property's booking_prefix and copy property_id onto booking items, so every write path stays scoped without per-caller changes. Quick Booking stays original-hotel only (fixed Oak/Mapple steppers); other properties use New Booking with categories from their room_rates.
- Per-property branding, operations (check-in/out times, tax rate), and payment settings use `scopedSettingKey` (`branding` / `ops` / `payment_settings` for `hotel-excella`; `<key>:<propertyId>` for secondary properties) plus `properties` identity columns. Secondary properties never fall back to Hotel Excella's legal name, GSTIN, address, phone, email, logo, signature, footer, external review URL, or UPI VPA; unset required fields gate Tax Invoice PDF / Counter UPI / WhatsApp inquiry dispatch explicitly.
- Domain routing (`src/lib/property-domain.ts`) uses an explicit hostname allowlist plus per-property `customDomainActive` flag — never loose substring matching. Dedicated custom domains win over conflicting `?property=` query parameters; `book.hotelexcella.in` and `guest.hotelexcella.in` serve `?property=hotel-the-sunrise-inn` fallback links while Sunrise's custom domains remain inactive; guest portal tokens always resolve ownership from the booking record (`robots: noindex, nofollow`) and public pages never read staff `localStorage`.
- Staff hotel scope uses assigned_property_id in UI/server/live RLS; profile reassignment is guarded. Room RLS reads current_housekeeping_room_ids() to avoid assignment/room policy recursion.
