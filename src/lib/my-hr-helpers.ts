/**
 * Pure helpers & validation rules for Employee Self-Service (/my-hr),
 * zero-leave new-staff defaults, and Homepage Face Kiosk visibility.
 */

export const NEW_STAFF_LEAVE_QUOTA_DEFAULTS = {
  leave_quota_cl: 0,
  leave_quota_sl: 0,
  leave_quota_el: 0,
} as const;

export const MY_HR_ALLOWED_BANK_FIELDS = [
  "bank_account_number",
  "ifsc_code",
  "upi_id",
] as const;

const INPUT_TO_DB_KEY: Record<string, (typeof MY_HR_ALLOWED_BANK_FIELDS)[number]> = {
  bank_account_number: "bank_account_number",
  bank_account_no: "bank_account_number",
  ifsc_code: "ifsc_code",
  bank_ifsc: "ifsc_code",
  upi_id: "upi_id",
};

export interface MyHrBankPatch {
  bank_account_number: string | null;
  ifsc_code: string | null;
  upi_id: string | null;
}

/**
 * Validates and builds the self-service bank/UPI patch for `public.staff`.
 * Rejects any unexpected/admin-only field (salary, role, property, geofencing, etc.).
 */
export function parseMyHrBankProfilePatch(rawInput: Record<string, unknown>): MyHrBankPatch {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    throw new Error("Invalid profile update payload");
  }

  for (const key of Object.keys(rawInput)) {
    if (!INPUT_TO_DB_KEY[key]) {
      throw new Error(`Unauthorized profile field cannot be modified via My HR: ${key}`);
    }
  }

  const rawAcct = rawInput.bank_account_number ?? rawInput.bank_account_no;
  const rawIfsc = rawInput.ifsc_code ?? rawInput.bank_ifsc;
  const rawUpi = rawInput.upi_id;

  const acct = typeof rawAcct === "string" ? rawAcct.trim() : rawAcct == null ? "" : String(rawAcct).trim();
  const ifsc = typeof rawIfsc === "string" ? rawIfsc.trim().toUpperCase() : rawIfsc == null ? "" : String(rawIfsc).trim().toUpperCase();
  const upi = typeof rawUpi === "string" ? rawUpi.trim() : rawUpi == null ? "" : String(rawUpi).trim();

  if (acct.length > 40) throw new Error("Bank account number must be 40 characters or fewer");
  if (ifsc.length > 20) throw new Error("IFSC code must be 20 characters or fewer");
  if (upi.length > 60) throw new Error("UPI ID must be 60 characters or fewer");

  return {
    bank_account_number: acct || null,
    ifsc_code: ifsc || null,
    upi_id: upi || null,
  };
}

/**
 * Determines whether the Homepage / Dashboard floating Face Kiosk shortcut
 * should be displayed for the signed-in user.
 * Visible to Owner, Admin, Front Desk (`fo_staff`), Housekeeping, and In-House Kitchen;
 * strictly hidden for third-party external kitchen vendors.
 */
export function canAccessHomepageFaceKiosk(opts: {
  role: string | null | undefined;
  isKitchen?: boolean;
  activeKitchenType?: string | null;
}): boolean {
  const role = opts.role;
  if (!role || role === "kitchen_staff") return false;
  if ((opts.isKitchen || role === "kitchen") && opts.activeKitchenType === "third_party") {
    return false;
  }
  return (
    role === "owner" ||
    role === "admin" ||
    role === "fo_staff" ||
    role === "housekeeping" ||
    role === "kitchen"
  );
}

const WEEKDAY_NAMES_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function formatWeekOffDays(days: number[] | null | undefined): string {
  if (!Array.isArray(days) || days.length === 0) return "None";
  return days
    .map((d) => WEEKDAY_NAMES_SHORT[d])
    .filter(Boolean)
    .join(", ") || "None";
}

export async function fileToBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * Verifies effective `staff.kiosk` permission for Attendance Kiosk data loading
 * and server-side biometric descriptor matching.
 */
export function assertKioskAccessPermission(permSet: Set<string>): void {
  if (!permSet.has("staff.kiosk")) {
    throw new Error("Forbidden: effective staff.kiosk permission required.");
  }
}

/**
 * Verifies effective per-method permissions for Attendance Kiosk punch submission.
 * Enforces `staff.kiosk` for shared kiosk face punches, `staff.self_service` (and own profile)
 * for `/my-hr` self-kiosk punches, and Admin/Owner + effective kiosk/attendance/master for manual punches.
 */
export function assertKioskPunchMethodPermission(opts: {
  method: "kiosk_face" | "self_kiosk" | "manual";
  permSet: Set<string>;
  isAdminOrOwner: boolean;
}): void {
  if (opts.method === "manual") {
    if (!opts.isAdminOrOwner) {
      throw new Error("Manual attendance fallback is restricted to Hotel Admin and Super Admin.");
    }
    if (
      !opts.permSet.has("staff.kiosk") &&
      !opts.permSet.has("staff.attendance") &&
      !opts.permSet.has("staff.master")
    ) {
      throw new Error("Forbidden: effective kiosk or attendance permission required for manual punch.");
    }
    return;
  }

  if (opts.method === "self_kiosk") {
    if (!opts.permSet.has("staff.self_service")) {
      throw new Error("Forbidden: effective staff.self_service permission required for self-kiosk punch.");
    }
    return;
  }

  if (!opts.permSet.has("staff.kiosk")) {
    throw new Error("Forbidden: effective staff.kiosk permission required for kiosk face punch.");
  }
}

/**
 * Verifies ownership for `self_kiosk` punches after loading the target staff row.
 */
export function assertSelfKioskStaffOwnership(opts: {
  method: "kiosk_face" | "self_kiosk" | "manual";
  callerUserId: string;
  targetAuthUserId: string | null | undefined;
}): void {
  if (opts.method === "self_kiosk" && opts.targetAuthUserId !== opts.callerUserId) {
    throw new Error("Forbidden: self-kiosk punch is restricted to your own staff profile.");
  }
}

/**
 * Aligns My HR self-service face enrollment and clearing with `enroll_staff_face_for_kiosk` (0094):
 * - Inactive staff cannot enroll Face ID.
 * - Initial enrollment is allowed for active staff with `staff.self_service`.
 * - Re-registering or clearing an existing `face_descriptor` requires effective `staff.master`
 *   so employees cannot bypass kiosk re-registration restrictions via `/my-hr`.
 */
export function assertMyHrFaceMutationAllowed(opts: {
  isActive: boolean;
  hasExistingDescriptor: boolean;
  permSet: Set<string>;
  action: "enroll" | "clear";
}): void {
  if (opts.action === "enroll" && !opts.isActive) {
    throw new Error("Only active staff can enroll Face ID.");
  }
  if (opts.hasExistingDescriptor && !opts.permSet.has("staff.master")) {
    throw new Error(
      opts.action === "clear"
        ? "Forbidden: ask Admin or Owner to clear a registered Face ID."
        : "Face already registered; ask Admin or Owner to re-register.",
    );
  }
}
