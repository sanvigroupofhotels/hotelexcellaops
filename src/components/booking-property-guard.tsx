import type { ReactNode } from "react";
import { Building2, ShieldAlert, ArrowRightLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getPropertyDisplayName } from "@/lib/property-domain";

export interface PropertyScopedBookingLike {
  id?: string;
  booking_reference?: string | null;
  property_id?: string | null;
}

export type BookingPropertyAccessState =
  | { allowed: true }
  | { allowed: false; reason: "not_found" }
  | { allowed: false; reason: "access_denied" }
  | {
      allowed: false;
      reason: "property_mismatch";
      bookingPropertyId: string;
      bookingReference: string;
    };

/**
 * Pure access evaluation for direct /bookings/:id and /bookings/:id/edit views.
 * - Cross-property viewing is always blocked until activePropertyId matches.
 * - Non-admin staff see Access Denied (including when RLS withholds the row).
 * - Admins/Owners see an explicit Property Mismatch screen with a manual
 *   switch action so they never silently operate under the wrong hotel.
 */
export function resolveBookingPropertyAccess(input: {
  booking: PropertyScopedBookingLike | null | undefined;
  activePropertyId: string;
  isAdminOrOwner: boolean;
}): BookingPropertyAccessState {
  const { booking, activePropertyId, isAdminOrOwner } = input;
  if (!booking) {
    return {
      allowed: false,
      reason: isAdminOrOwner ? "not_found" : "access_denied",
    };
  }
  const bookingPropertyId = booking.property_id?.trim() || "";
  if (bookingPropertyId && bookingPropertyId !== activePropertyId) {
    if (!isAdminOrOwner) {
      return { allowed: false, reason: "access_denied" };
    }
    if (activePropertyId === "all") {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: "property_mismatch",
      bookingPropertyId,
      bookingReference: booking.booking_reference?.trim() || booking.id || "Selected booking",
    };
  }
  return { allowed: true };
}

export function BookingPropertyGuard({
  access,
  activePropertyId,
  propertyNamesById,
  onSwitchProperty,
  backLink,
}: {
  access: Exclude<BookingPropertyAccessState, { allowed: true }>;
  activePropertyId: string;
  propertyNamesById?: Record<string, string>;
  onSwitchProperty?: (propertyId: string) => void;
  backLink?: ReactNode;
}) {
  if (access.reason === "access_denied") {
    return (
      <div className="px-4 md:px-8 py-12 max-w-2xl mx-auto">
        <div className="luxe-card rounded-xl border border-destructive/30 p-6 md:p-8 space-y-4">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-full bg-destructive/10 text-destructive flex items-center justify-center shrink-0">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div className="space-y-1.5">
              <h2 className="font-display text-xl text-foreground">Access Denied</h2>
              <p className="text-sm text-muted-foreground leading-relaxed">
                You do not have permission to view bookings for this property.
              </p>
            </div>
          </div>
          {backLink ? <div className="pt-2">{backLink}</div> : null}
        </div>
      </div>
    );
  }

  if (access.reason === "not_found") {
    return (
      <div className="px-4 md:px-8 py-12 max-w-2xl mx-auto">
        <div className="luxe-card rounded-xl border border-border p-6 md:p-8 space-y-4">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-full bg-muted text-muted-foreground flex items-center justify-center shrink-0">
              <Building2 className="h-5 w-5" />
            </div>
            <div className="space-y-1.5">
              <h2 className="font-display text-xl text-foreground">Booking Not Found</h2>
              <p className="text-sm text-muted-foreground leading-relaxed">
                This booking does not exist or is no longer available.
              </p>
            </div>
          </div>
          {backLink ? <div className="pt-2">{backLink}</div> : null}
        </div>
      </div>
    );
  }

  const bookingPropertyName =
    propertyNamesById?.[access.bookingPropertyId] ||
    getPropertyDisplayName(access.bookingPropertyId);
  const activePropertyName =
    propertyNamesById?.[activePropertyId] ||
    getPropertyDisplayName(activePropertyId);

  return (
    <div className="px-4 md:px-8 py-12 max-w-2xl mx-auto">
      <div className="luxe-card rounded-xl border border-amber-500/40 bg-amber-500/5 p-6 md:p-8 space-y-5">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <Building2 className="h-5 w-5" />
          </div>
          <div className="space-y-2">
            <h2 className="font-display text-xl text-foreground">Property Mismatch</h2>
            <p className="text-sm text-muted-foreground leading-relaxed">
              Booking <span className="font-medium text-foreground">{access.bookingReference}</span> belongs to{" "}
              <span className="font-medium text-foreground">{bookingPropertyName}</span>, but your current active property is set to{" "}
              <span className="font-medium text-foreground">{activePropertyName}</span>. To prevent operational errors, cross-property viewing is disabled.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          {onSwitchProperty && (
            <Button
              type="button"
              onClick={() => onSwitchProperty(access.bookingPropertyId)}
              className="gold-gradient text-charcoal hover:opacity-95"
            >
              <ArrowRightLeft className="h-4 w-4 mr-2" />
              Switch to {bookingPropertyName} and view booking
            </Button>
          )}
          {backLink}
        </div>
      </div>
    </div>
  );
}
