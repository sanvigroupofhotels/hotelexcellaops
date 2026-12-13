/**
 * Shared alert preferences (default ON) and privacy-safe kitchen push payload builder.
 *
 * Preferences default to enabled (`true`) for all users. Users can untoggle either
 * phone push notifications or the active-screen KDS audio chime from Settings
 * (or the compact Alert Settings control inside /kitchen).
 */

export const PUSH_ALERTS_PREF_KEY = "heos-push-alerts-enabled";

export function getPushAlertsEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(PUSH_ALERTS_PREF_KEY);
    if (raw === "false" || raw === "0") return false;
    return true;
  } catch {
    return true;
  }
}

export function setPushAlertsEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PUSH_ALERTS_PREF_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage quota / private mode issues
  }
}

export type KitchenKotPushInput = {
  event: "new" | "cancelled";
  kotReference: string;
  orderReference: string;
  roomNumber?: string | null;
  guestName?: string | null;
  itemsSummary?: string | null;
  notes?: string | null;
  reason?: string | null;
  kitchenType: "in_house" | "third_party";
};

/**
 * Builds a kitchen-scoped Web Push notification title & body.
 * Strictly excludes any hotel guest selling prices, markup, or currency amounts
 * for third-party kitchen logins (and keeps payloads concise for lock screens).
 */
export function buildKitchenKotPushPayload(input: KitchenKotPushInput): {
  title: string;
  body: string;
} {
  const target = input.roomNumber ? `Room ${input.roomNumber}` : input.guestName || "Guest";
  const stripPrices = (text: string) =>
    text.replace(/₹\s?[\d,]+(?:\.\d+)?/g, "").replace(/\s{2,}/g, " ").trim();

  if (input.event === "cancelled") {
    const rawReason = input.reason ? `Reason: ${input.reason}` : null;
    const body = [
      `KOT #${input.kotReference} cancelled.`,
      rawReason ? (input.kitchenType === "third_party" ? stripPrices(rawReason) : rawReason) : null,
    ]
      .filter(Boolean)
      .join(" ");
    return {
      title: `KOT Cancelled · ${target} (#${input.kotReference})`,
      body,
    };
  }

  const rawItems = input.itemsSummary?.trim() || "New kitchen ticket ready to prepare.";
  const rawNotes = input.notes?.trim() ? `Notes: ${input.notes.trim()}` : null;
  const body = [
    input.kitchenType === "third_party" ? stripPrices(rawItems) : rawItems,
    rawNotes ? (input.kitchenType === "third_party" ? stripPrices(rawNotes) : rawNotes) : null,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    title: `New KOT · ${target} (#${input.kotReference})`,
    body,
  };
}
