# Hotel The Sunrise Inn — Launch Readiness Checklist

> **Property ID:** `hotel-the-sunrise-inn` (Booking Prefix: `TSIB-`, Invoice Prefix: `INV-TSI-`)
> **Inventory:** 15 Rooms — Deluxe Double (13: 101, 103, 104, 201, 203–206, 301, 303–306; ₹2,500 default) & Deluxe Single (2: 202, 302; ₹2,250 default). Floor 4 excluded (private family space).

---

## 1. Owner-Supplied Business & Tax Identity (Required Before Issuing Live Invoices / Accepting Counter UPI)

Until these values are saved in **Settings → Branding & Invoice Identity** (while **Hotel The Sunrise Inn** is selected in the property switcher), the system leaves them blank (never falling back to Hotel Excella's details) and gates Tax Invoice PDF downloads and Counter UPI QR printing.

- [ ] **Legal Entity Name** (`legal_name`) — confirm whether Sunrise Inn operates under `SANVI GROUP OF HOTELS` or a separate legal entity.
- [ ] **GSTIN** (`gstin`) — confirm Sunrise Inn's registered 15-character GSTIN (or confirm exempt / non-GST status and set **Settings → Operations → Tax Rate** to `0%` for Sunrise if applicable).
- [ ] **Official Street Address** (`address`) — exact address printed on Proforma/Tax Invoices and Guest Portal header.
- [ ] **Official Reception Phone** (`phone`) — required for Portal Call/WhatsApp buttons and Booking Engine header.
- [ ] **Official WhatsApp Reservation Phone** (`whatsapp_phone`) — required before enabling **Get Best Quote on WhatsApp** on `/whatsapp-booking?property=hotel-the-sunrise-inn` (currently disabled if unset so inquiries never route to Excella's phone).
- [ ] **Official Email** (`email`) & **Website** (`website`, optional).
- [ ] **Logo (`logo_url`) & Authorised Signature (`signature_url`) + Signatory Designation** — upload Sunrise Inn's own logo (PNG/WebP). The SANVI GROUP OF HOTELS authorised signature is automatically copied from Hotel Excella by `0029` (with a 1-click **Copy Signature from Hotel Excella** helper in **Settings → Branding** and safe group signature fallback on invoices), or upload a unit-specific signature if different.
- [ ] **Counter UPI VPA (`upi_vpa`) & Payee Name (`upi_payee_name`)** — Sunrise's own BharatPe / merchant UPI ID.
- [ ] **External Google Review URL** (optional): set `app_settings` key `external_review_url:hotel-the-sunrise-inn` if 4–5★ Sunrise guest reviews should redirect to Sunrise's Google review link (otherwise kept as internal feedback; never redirects to Excella).

---

## 2. Database Security Migration (Apply Before Assigning Sunrise-Only Staff)

> Migrations `0027` / `0028` are already applied on Lovable Cloud. **Do NOT alter or reapply `0027` or `0028`.**

- [ ] Review and run [`drizzle/proposed/0029_multi_property_security_and_scoping.sql`](./drizzle/proposed/0029_multi_property_security_and_scoping.sql) in the Lovable Cloud / Supabase SQL Editor.
- [ ] Run the verification queries at the bottom of `0029`:
  - Confirm all `Restrict %` restrictive RLS policies exist on `bookings`, `booking_items`, `rooms`, `room_rates`, `cash_transactions`, `cash_audit_closes`, child tables, and newly scoped tables (`payment_links`, `complaints`, `leads`, `quotes`, `rate_overrides`, `laundry_batches`, `notifications`).
  - Confirm `trg_profiles_guard_assigned_property` trigger exists on `public.profiles` (prevents non-admin/owner staff from changing their own `assigned_property_id`).
  - Confirm Sunrise Inn `rate_overrides` rows (if any for `Deluxe Single` / `Deluxe Double`) backfilled to `hotel-the-sunrise-inn`.

---

## 3. Staff & Role Assignment

- [ ] Open **Users → User Management** (`/users/management`).
- [ ] Assign Front Office (`fo_staff`) and Housekeeping (`housekeeping`) users dedicated to Sunrise Inn (`Assigned Property = Hotel The Sunrise Inn`), and confirm Excella-only staff have `Assigned Property = Hotel Excella`.
- [ ] Verify Owner/Admin accounts remain `All Properties (Admin/Owner)` so they can switch freely via the sidebar property selector.
- [ ] Verify a Sunrise-assigned `fo_staff` user cannot switch properties in UI and receives empty/denied results when querying Excella booking IDs directly.

---

## 4. Domain Ownership, DNS & Custom Domain Activation

Currently in [`src/lib/property-domain.ts`](./src/lib/property-domain.ts), `PROPERTY_DOMAINS['hotel-the-sunrise-inn'].customDomainActive` is **`false`**, so guest-facing links safely resolve to the verified Excella fallback host:
- **Booking fallback URL:** `https://book.hotelexcella.in/whatsapp-booking?property=hotel-the-sunrise-inn`
- **Portal fallback URL:** `https://guest.hotelexcella.in/portal/<BOOKING_REF>`

Only perform these steps once the domain is confirmed owned and ready:
- [ ] Confirm ownership and DNS registrar access for `thesunriseinn.in`.
- [ ] Connect custom subdomains in **Lovable Hosting / Custom Domains**:
  - `book.thesunriseinn.in` (Public Booking Engine / WhatsApp Booking)
  - `guest.thesunriseinn.in` (Guest Portal)
  - `ops.thesunriseinn.in` (Staff Operations App)
- [ ] Verify DNS records (`CNAME` / `A` per Lovable dashboard) and confirm valid HTTPS certificates + live HTTP 200 on all 3 hosts.
- [ ] Flip `customDomainActive: true` for `SUNRISE_INN_PROPERTY_ID` in `src/lib/property-domain.ts`, set `websiteUrl` if a marketing site exists, run test suite, and publish.

---

## 5. Pre-Launch Functional Verification Checklist (Preview & Production)

Run after publishing to Lovable Cloud with real signed-in Owner/Admin + restricted Sunrise staff accounts:

- [ ] **Room Board & Inventory:** Switch to Hotel The Sunrise Inn → verify House View shows exact 15 rooms (`101, 103, 104, 201–206, 301–306`; no Floor 4) with `Deluxe Double` (13) and `Deluxe Single` (2).
- [ ] **Staff Booking & Prefix:** Create a test Sunrise booking via **New Booking** → verify `TSIB-` reference prefix, ₹2,250 / ₹2,500 rate resolution from `room_rates`, and 5% default GST calculation. Verify **Quick Booking** redirects Sunrise staff to New Booking.
- [ ] **Same-Day Day-Use:** Create a staff same-day booking (e.g., today 10:00–18:00) on New Booking → verify full-day rate, zero early/late fee leak, and check-out releases room.
- [ ] **Checkout Dues Gate:** Attempt checkout with unpaid balance as `fo_staff` (must block) and test Owner/Admin override with mandatory written reason.
- [ ] **Invoices & PDF:** Open Proforma & final Tax Invoice for a Sunrise booking → confirm header shows Sunrise Inn legal entity, GSTIN, address, signature, footer, `PI-TSI-...` / `INV-TSI-...`, zero Excella details, and clean PDF download.
- [ ] **Cash & Night Audit:** Record a Sunrise test cash receipt & verify cash balance, night audit pending queue, and Payment Reports filter strictly to Sunrise Inn.
- [ ] **Utilities:** Verify **Counter UPI** blocks QR until Sunrise VPA is saved, **Quote Estimator** loads Sunrise categories/rates/tax, **GST Calculator** copies `"Hotel The Sunrise Inn - Tariff Breakdown"`, and **Payment Links** attaches only to matching-property bookings without duplicating receipts.
- [ ] **Public WhatsApp Booking & Portal:** Open `/whatsapp-booking?property=hotel-the-sunrise-inn` in an incognito browser → verify overnight dates enforced, Sunrise categories shown, contact-first pricing works, WhatsApp routes to Sunrise's number, and opening the resulting portal link shows Sunrise branding, `noindex`, and zero Excella info.
- [ ] **Cleanup:** Cancel/delete or archive any synthetic UAT verification bookings created during live validation.
