# FabHotels Manual Check-in Email Request

## Verified current state

- Booking Details is `src/routes/_authenticated/bookings_.$id.tsx`; its `moreActionsMenu` already contains Email Confirmation, Guest Documents, and Activity History.
- FabHotels is canonically identified by `bookings.lead_source = "FabHotels"`. The live database has 71 active FabHotels bookings, all with `bookings.external_ref` populated; this is the FabHotels booking ID to use in the email, not the internal `booking_reference`.
- `BookingRow` in `src/lib/bookings-api.ts` does not currently declare `external_ref`, although `getBooking()` selects all columns.
- Guest IDs use `src/lib/guest-documents-api.ts`, `GuestDocumentsDialog`, the `guest_documents` table, and the private `guest-documents` storage bucket. `listGuestDocuments(bookingId)` returns non-deleted booking-linked and customer-linked documents.
- Storage is private (`public = false`). Front/back/selfie paths are stored separately; signed URLs are already supported for staff viewing.
- Booking permissions include `bookings.edit` for Owner, Super Admin, and Front Office. RLS also applies `can_access_frontdesk_data()` and booking property access.
- `booking_activities` is the existing booking audit/history table, with actor, action, notes, metadata, and timestamp fields.
- The existing `sendTransactionalEmail` service uses Resend and `reservations@notify.hotelexcella.in`. Resend reports `hotelexcella.in` as `failed`, and no Lovable email domain is configured.
- The existing Gmail connection is authorized for `hotelexcellavizag@gmail.com`: Gmail profile and primary/default Send-As both match that mailbox, and granted scopes include `gmail.send` and `gmail.compose`. Its server credentials are `LOVABLE_API_KEY` and `GOOGLE_MAIL_API_KEY`.

## Implementation plan

### 1. Booking Details action and preview

- Add **Request Manual Check-in** to `moreActionsMenu` in `src/routes/_authenticated/bookings_.$id.tsx`, near Email Confirmation.
- Show it only when the loaded booking's normalized `lead_source` is exactly `FabHotels` and the user has `bookings.edit`. Do not infer eligibility from notes or show it for other channels.
- Add `external_ref` to `BookingRow`; if it is blank, block sending and explain that the FabHotels booking ID is missing.
- Add a focused `ManualCheckinRequestDialog` using the existing Dialog/Button components.
- Reuse the already loaded `guestDocs`/`listGuestDocuments` data. A suitable document is non-deleted, non-expired, and has at least one front/back ID file; selfie-only records are not suitable.
- If none exists, disable sending and direct staff to the existing **Manage Documents** flow. Do not add an upload field or a second screenshot to this dialog.
- If multiple documents exist, require selection of the correct document and front/back side. Default to the front side when available; never attach `selfie_path`.
- Preview To, CC, From, subject, full body, selected document type/side, and an optional staff-only attachment preview through the existing short-lived signed-URL mechanism.
- Require a confirmation checkbox that the guest's ID may be shared with FabHotels for check-in verification, then an explicit **Send Request** action.
- Do not change `GuestDocumentsDialog` upload behavior; uploading a document must never trigger this email.

### 2. Server-side send through the authorized Gmail mailbox

- Add `sendFabHotelsManualCheckinEmailFn` in `src/lib/email.functions.ts` with `requireSupabaseAuth` and Zod validation for booking ID, document ID, side, idempotency key, and explicit resend reference.
- Use `context.supabase` for the booking, permission, document, and property checks. Require `bookings.edit`, `can_access_frontdesk_data()`, and successful caller-scoped booking access before any privileged operation.
- Re-read the selected document server-side and verify it belongs to the booking or its linked customer, is active/unexpired, and has the selected front/back path. Do not trust client-supplied paths, recipients, or attachment content.
- Download the selected private storage object through the caller-authorized server client. Convert its bytes to a MIME attachment; never create a public URL or expose storage paths in the response.
- Send through the existing Gmail connector gateway using `GOOGLE_MAIL_API_KEY` and `LOVABLE_API_KEY`, read inside the handler. Construct an RFC 2822 `multipart/mixed` message and call Gmail `users/me/messages/send` server-side.
- Use the authorized sender `Hotel Excella <hotelexcellavizag@gmail.com>`; do not spoof the From header and do not fall back to Resend.
- Use these exact values, with `{booking ID}` replaced by `bookings.external_ref`:
  - To: `inventory@fabhotels.com`
  - CC: `hotelexcellavizag@gmail.com, pratibha.tiwari@fabhotels.com`
  - Subject: `Please provide checkin - {booking ID}`
  - Body: the user-supplied FabHotels Team message and Shobhan / Hotel Excella / Visakhapatnam signature.
- Sanitize header values and filenames, reject CR/LF injection, and fail clearly if Gmail credentials are unavailable. Never report a simulated or unchecked send as successful.
- Do not call `setBookingStatus`, `checkInBookingItem`, or any check-in workflow. Leave booking and item statuses unchanged; only the existing verified check-in process or a separate confirmed FabHotels update may change them.

### 3. Audit history and duplicate prevention

- Reuse `booking_activities` with a new action such as `fabhotels_manual_checkin_email`; extend `BookingActivityAction` and `formatActivity` accordingly.
- Record actor ID/name/role, `from_status` and unchanged `to_status`, recipients, CC, subject, FabHotels external reference, selected document ID/side, provider, provider message/thread ID, status, timestamps, and resend parent in `metadata`. Keep storage paths and signed URLs out of audit metadata.
- Add one additive database migration for a partial unique index on `booking_id` plus `metadata->>'idempotency_key'` for this action. No new email or document table is needed.
- Reserve a `sending` activity row before calling Gmail, then update it to `sent` or `failed` using the server client after caller authorization. A repeated idempotency key must return the existing attempt without another Gmail call.
- Disable the button while sending. If a successful request already exists, require an explicit **Resend** confirmation and a new idempotency key linked by `resend_of_activity_id`; retain every attempt in Activity History.
- Provider failures must be recorded as failed, return a clear error, and leave the booking status untouched.

## Privacy and accepted ID handling

- Send only the selected ID front/back file required for FabHotels verification; never include selfies or unrelated documents.
- Accept an existing masked Aadhaar or another supported ID already in `GUEST_DOC_TYPES`; do not require an unmasked replacement or silently create a new document.
- Keep all document reads and previews behind authenticated staff access and existing private-storage RLS.
- Keep the Gmail account as a shared hotel operations mailbox; staff receive only the send result and audit metadata, not mailbox access.

## Focused tests

- Action appears for FabHotels and is hidden for non-FabHotels bookings, even when notes mention FabHotels.
- Missing `external_ref`, missing `bookings.edit`, cross-property access, and housekeeping/kitchen callers are blocked server-side.
- No document, expired/deleted document, or selfie-only document blocks sending; multiple documents require selection; masked Aadhaar and other existing ID types remain usable.
- Preview uses the exact To, CC, From, subject, body, and `external_ref`; the internal HEOS reference is not substituted.
- Gmail MIME contains the selected private attachment and correct recipients; no public attachment URL is generated.
- Double-click and concurrent calls with one idempotency key produce one Gmail send and one attempt; intentional resend creates linked history.
- Gmail failure records `failed`, returns an error, and does not mark the booking checked in.
- Successful send records provider message/thread IDs and leaves booking/item statuses and existing check-in tests unchanged.
- Existing booking confirmation, invoice email, guest-document, and Booking Details tests continue to pass.

## Required setup

- Use the already connected and authorized `hotelexcellavizag@gmail.com` Gmail mailbox; no sender spoofing or new mailbox is required.
- Do not use the current Resend path for this feature unless its failed domain is separately repaired; it is not a valid fallback for this request.
- Apply only the additive audit idempotency-index migration during implementation. No provider configuration, email sending, deployment, or schema change is part of this planning step.
