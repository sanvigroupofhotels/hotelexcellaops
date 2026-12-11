/**
 * usePaymentModes — single source of truth for the Payment Mode dropdown
 * across every surface (Add Payment, Advance on new/quick booking,
 * Payment Reports filter, Refunds, etc.).
 *
 * Reads active rows from `master_data.payment_method`.
 * - For `purpose: "reporting"`, returns ALL active modes so owners & staff
 *   can audit historical collections across every channel.
 * - For `purpose: "collection"` (default), filters modes by `allowed_roles`
 *   and `allowed_user_emails` (falling back to role defaults: Reception = Cash + UPI,
 *   Owner/Admin = UPI only), while Super Admin (`shobhan.india@gmail.com`) retains
 *   unrestricted access to all active modes.
 */
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { useMasterData } from "@/hooks/use-master-data";
import { PAYMENT_MODES as LEGACY_PAYMENT_MODES } from "@/lib/booking-payments-api";
import { resolvePermittedPaymentModes } from "@/lib/payment-mode-policy";

export interface UsePaymentModesOptions {
  purpose?: "collection" | "reporting";
}

export function usePaymentModes(options: UsePaymentModesOptions = {}) {
  const purpose = options.purpose ?? "collection";
  const md = useMasterData("payment_method", [...LEGACY_PAYMENT_MODES]);
  const { user } = useAuth();
  const { role, isLoading: roleLoading } = useUserRole();

  const modes = resolvePermittedPaymentModes({
    rows: md.rows,
    fallbackModes: LEGACY_PAYMENT_MODES,
    purpose,
    userEmail: user?.email ?? null,
    userRoles: roleLoading ? [] : [role],
  });

  return { modes, isLoading: md.isLoading || (purpose === "collection" && roleLoading) };
}
