export interface KioskGeofenceCheckInput {
  geoFenceEnabled: boolean;
  geoRadiusMeters: number;
  staffGeofenceRequired?: boolean | null;
  gps: { lat: number; lng: number; distanceMeters: number | null; verified: boolean } | null;
  method: "kiosk_face" | "self_kiosk" | "manual";
}

/**
 * Enforces property GPS geo-fencing unless disabled globally or bypassed
 * for this staff member (`geofence_required === false`).
 */
export function assertStaffKioskGeofence(input: KioskGeofenceCheckInput): void {
  if (input.method === "manual") return;
  const needsGeofence = input.staffGeofenceRequired ?? true;
  if (!input.geoFenceEnabled || !needsGeofence) return;

  if (input.gps && !input.gps.verified) {
    throw new Error(
      `Outside property geo-fence (${input.gps.distanceMeters}m > ${input.geoRadiusMeters}m allowed)`,
    );
  }
  if (!input.gps && (input.method === "kiosk_face" || input.method === "self_kiosk")) {
    throw new Error("GPS location required for geo-fenced attendance");
  }
}
