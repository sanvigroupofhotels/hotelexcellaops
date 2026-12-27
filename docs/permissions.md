# HEOS Core v1.0 — Permission Matrix

Permission keys live in `public.permissions` and are mapped to roles via
`public.role_permissions`. Per-user overrides live in
`public.user_permission_overrides`. Effective set is returned by RPC
`my_permissions()`.

## Roles

| Role key       | Purpose                                                                                      |
|----------------|----------------------------------------------------------------------------------------------|
| `owner`        | Property owner; full access.                                                                 |
| `admin`        | Operational admin; full access.                                                              |
| `fo_staff`     | Front-office / reception staff.                                                              |
| `housekeeping` | HK staff; minimal sidebar.                                                                   |
| `kitchen`      | Kitchen / F&B staff; isolated KOT & Menu queue (`/kitchen`, `/menu` via `KitchenRouteGuard`; `/my-hr` redirects to `/kitchen`). DB `role_permissions` (`0064`/`0093`) also retain `staff.kiosk` & `staff.self_service` for universal kiosk/HR parity. |

Deprecated (blocked by trigger): `reception`, `staff`.

## Permission catalog

Grouped by module. `O/A/F/H/K` = Owner / Admin / fo_staff / Housekeeping / Kitchen.
`✓` = granted by default. Cells reflect the seed matrix after v1.0
cleanup, Kitchen rollout (`0044`), and HRMS self-service + universal kiosk (`0047` / `0064`).

### Dashboard / Navigation

| Key                     | Description                | O | A | F | H | K |
|-------------------------|----------------------------|---|---|---|---|---|
| `dashboard.view`        | View dashboard             | ✓ | ✓ | ✓ |   |   |
| `house_view.view`       | View live House View       | ✓ | ✓ | ✓ |   |   |

### Booking

| Key                 | Description        | O | A | F | H | K |
|---------------------|--------------------|---|---|---|---|---|
| `bookings.view`     | View bookings list | ✓ | ✓ |   |   |   |
| `bookings.create`   | Create booking     | ✓ | ✓ | ✓ |   |   |
| `bookings.edit`     | Edit booking       | ✓ | ✓ | ✓ |   |   |
| `bookings.checkin`  | Check-in           | ✓ | ✓ | ✓ |   |   |
| `bookings.checkout` | Checkout           | ✓ | ✓ | ✓ |   |   |
| `bookings.cancel`   | Cancel booking     | ✓ | ✓ |   |   |   |
| `bookings.refund`   | Issue refund       | ✓ | ✓ |   |   |   |
| `dues.view`         | Due Collection     | ✓ | ✓ | ✓ |   |   |

### Cash Book

| Key           | Description   | O | A | F | H | K |
|---------------|---------------|---|---|---|---|---|
| `cash.view`   | CashBook view | ✓ | ✓ | ✓ |   |   |

### Finance Engine

| Key              | Description                                                      | O | A | F | H | K |
|------------------|------------------------------------------------------------------|---|---|---|---|---|
| `finance.view`   | View Finance Overview, Monthly GST Filing, Expenses, and ITR/P&L | ✓ | ✓ |   |   |   |
| `finance.manage` | Record expenses/bills, reconcile ITC, and lock monthly GST periods | ✓ | ✓ |   |   |   |

### Complaints / CRM

| Key                | Description         | O | A | F | H | K |
|--------------------|---------------------|---|---|---|---|---|
| `complaints.view`  | View complaints     | ✓ | ✓ | ✓ |   |   |
| `customers.view`   | Customer directory  | ✓ | ✓ | ✓ |   |   |

### Operations

| Key                          | Description                | O | A | F | H | K |
|------------------------------|----------------------------|---|---|---|---|---|
| `operations.inventory`       | Inventory items            | ✓ | ✓ |   |   |   |
| `operations.vendors`         | Vendors master             | ✓ | ✓ |   |   |   |
| `operations.charge_catalog`  | Charge catalogue           |   | ✓ |   |   |   |
| `operations.hk_issue_types`  | HK issue types             |   | ✓ |   |   |   |
| `operations.linen_types`     | Linen types                |   | ✓ |   |   |   |

### Housekeeping

| Key                    | Description             | O | A | F | H | K |
|------------------------|-------------------------|---|---|---|---|---|
| `housekeeping.view`    | View HK board           | ✓ | ✓ | ✓ | ✓ |   |
| `housekeeping.work`    | Claim/complete tasks    |   | ✓ |   | ✓ |   |

### Laundry

| Key               | Description                | O | A | F | H | K |
|-------------------|----------------------------|---|---|---|---|---|
| `laundry.view`    | View queue and batches     | ✓ | ✓ | ✓ | ✓ |   |
| `laundry.manage`  | Manage batches / statuses  |   | ✓ |   | ✓ |   |

### Night Audit

| Key                | Description              | O | A | F | H | K |
|--------------------|--------------------------|---|---|---|---|---|
| `night_audit.run`  | Execute Night Audit      | ✓ | ✓ | ✓ |   |   |

### Guest Portal (Ops surface)

| Key                        | Description                      | O | A | F | H | K |
|----------------------------|----------------------------------|---|---|---|---|---|
| `guest_portal.ops_view`    | Open guest portal from ops       | ✓ | ✓ | ✓ |   |   |

### Master Data

| Key              | Description                     | O | A | F | H | K |
|------------------|---------------------------------|---|---|---|---|---|
| `master.rooms`   | Rooms master                    | ✓ | ✓ |   |   |   |
| `master.rates`   | Rates master                    | ✓ | ✓ |   |   |   |
| `master.others`  | Lead sources, expense types, …  | ✓ | ✓ |   |   |   |

### Staff

| Key                   | Description          | O | A | F | H | K |
|-----------------------|----------------------|---|---|---|---|---|
| `staff.master`        | Staff master         | ✓ | ✓ |   |   |   |
| `staff.attendance`    | Attendance           | ✓ | ✓ | ✓ |   |   |
| `staff.salary`        | Salary / advances    | ✓ | ✓ |   |   |   |
| `staff.kiosk`         | Attendance Kiosk*    | ✓ | ✓ | ✓ | ✓ | ✓ |
| `staff.self_service`  | Staff Self-Service   | ✓ | ✓ | ✓ | ✓ | ✓ |

\* `staff.kiosk` is granted to `housekeeping` and `kitchen` in migration `0064`; external `third_party` kitchen vendors (and legacy `kitchen_staff`) are excluded from viewing or punching via the Face Kiosk by application and server-function checks.

### Reporting

| Key                             | Description        | O | A | F | H | K |
|---------------------------------|--------------------|---|---|---|---|---|
| `reporting.analytics.view`      | CRM + Owner        | ✓ | ✓ |   |   |   |
| `reporting.payments.view`       | Payment reports    | ✓ | ✓ |   |   |   |
| `reporting.housekeeping.view`   | HK reports         | ✓ | ✓ |   |   |   |
| `reporting.laundry.view`        | Laundry reports    | ✓ | ✓ |   |   |   |
| `reporting.staff.view`          | Staff reports      | ✓ | ✓ |   |   |   |
| `reporting.night_audit.view`    | Audit history      | ✓ | ✓ |   |   |   |

### Users & Access (admin-only)

| Key                     | Description         | O | A | F | H | K |
|-------------------------|---------------------|---|---|---|---|---|
| `users.manage_users`    | User CRUD           | ✓ | ✓ |   |   |   |
| `users.manage_roles`    | Role permissions    | ✓ | ✓ |   |   |   |
| `users.manage_access`   | Per-user overrides  | ✓ | ✓ |   |   |   |

### Settings (admin-only)

| Key                          | Description         | O | A | F | H | K |
|------------------------------|---------------------|---|---|---|---|---|
| `settings.general`           | General settings    | ✓ | ✓ |   |   |   |
| `settings.operations`        | Ops settings        | ✓ | ✓ |   |   |   |
| `settings.branding`          | Branding            | ✓ | ✓ |   |   |   |
| `settings.documents`         | Retention rules     | ✓ | ✓ |   |   |   |
| `settings.payment_settings`  | Payment config      | ✓ | ✓ |   |   |   |
| `settings.integrations`      | Integrations config | ✓ | ✓ |   |   |   |

## Admin-only / Owner-only operations

- Anything under `/settings/*` is guarded by `AdminOnly`.
- Calendar (`/calendar`) is admin-only.
- Owner Dashboard is admin-only + `reporting.analytics.view`.
- Enum-value app roles (`owner`/`admin`) are not seeded through the UI;
  they are assigned via migration or by an existing owner.

## Export / approval operations

- **Exports** — every report page uses `csv.ts`. No dedicated export
  permission; gated by the report's `view` permission.
- **Approvals** — cancellation, refund, and Night Audit close require
  the corresponding role permission; there is no separate approver
  workflow yet.

## Extending permissions

1. Add a row to `public.permissions` in a migration.
2. Add role grants in `public.role_permissions` in the same migration.
3. Reference the key in `AppSidebar` / `PermissionGate` /
   engine-side checks.
4. Document here.

## Kiosk Biometric & Liveness Security Boundary (Residual Risk)

- **Server-controlled biometric matching & attestation (`0095`):**
  - `face_descriptor` templates are never returned to the browser.
  - `verifyKioskFaceDescriptorFn` matches descriptors server-side and issues a
    short-lived (90s), single-use, HMAC-SHA256-signed attestation stored in
    `public.kiosk_face_attestations` (service-role only), bound to
    `caller_user_id`, `staff_id`, `property_id`, and current IST `dateYmd`.
  - `recordUniversalKioskPunchFn` atomically consumes the attestation, ignores
    client-supplied `faceDistance`, `dateYmd`, `timeHHMM`, and `action` for
    `kiosk_face` and `self_kiosk` punches, and blocks offline `kiosk_face` queuing.
  - Direct PostgREST kiosk attendance policies (`attendance_insert_kiosk`,
    `attendance_update_kiosk`) are dropped in migration `0095`.
- **`self_kiosk` (`/my-hr`) is self-service attendance, not biometric authentication:**
  - `self_kiosk` does not require a face attestation; it is authorized strictly
    by the caller's authenticated session, effective `staff.self_service`
    permission (`my_permissions()`), linked profile ownership
    (`staff.auth_user_id === context.userId`), property geofence, and
    server-derived IST date/time/direction.
- **Browser-originated face descriptor & liveness telemetry (residual risk):**
  - Both the 128-d face descriptor (`descriptor`) and optional liveness
    telemetry (`livenessSamples`: `ear`, `landmarks`, `timestamp`) are extracted
    in the browser (`face-api.js`) and submitted by the client.
  - Consequently, server-side comparison in `verifyKioskFaceDescriptorFn` proves
    that the submitted vector matches a stored template — it does **not** prove
    that the descriptor came from a live camera at that moment, nor can the
    server prove `livenessSamples` originated from a live camera session.
    An authenticated caller who replays or supplies a matching descriptor (and
    synthesized telemetry if `liveness_required` is enabled) could still obtain
    a server attestation without a live camera.
  - **Acceptance boundary:** The current design provides server-verified
    biometric descriptor matching and server-side evaluation of submitted
    liveness telemetry, **not** hardware-attested anti-spoofing or live-camera
    proof. A future server-verifiable liveness/capture mechanism (e.g.,
    server-issued challenge-response or server-side video frame inspection) is
    required before treating face attendance as high-assurance biometric
    authentication.

