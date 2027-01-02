/**
 * Copilot stay, room-ops, charge, discount, deposit, housekeeping, cancel & WhatsApp ops.
 * Thin previews over canonical HEOS engines only (no direct SQL / parallel math):
 *   check-in        → addAssignment + checkInBookingItem
 *   check-out       → validateCheckout + checkOutBookingItem
 *   payment         → createBookingPayment
 *   room_shift      → listAvailableRoomsForStay + moveBookingItemRoom / addAssignment
 *   extend_stay     → updateBookingStay (per-night availability check) + pricing recompute
 *   folio_charge    → createBookingCharge
 *   apply_discount  → updateBooking + computePricing
 *   security_deposit→ refundSecurityDeposit / claimSecurityDepositIncidentals
 *   housekeeping    → setRoomHousekeepingStatus
 *   cancel_booking  → assertBookingCancellationAllowed + updateBookingStatus
 *   whatsapp_share  → getGuestPortalUrl + createPaymentLink + confirmationMessage/paymentLinkMessage
 */
import type { QueryClient } from "@tanstack/react-query";
import {
  claimSecurityDepositIncidentals,
  getBooking,
  refundSecurityDeposit,
  restoreBooking,
  setBookingStatus,
  updateBooking,
} from "@/lib/bookings-api";
import { listBookingItems, rowToLineItem } from "@/lib/booking-items-api";
import { listAvailableRoomsForStay } from "@/lib/room-availability";
import { addAssignment } from "@/lib/booking-room-assignments-api";
import {
  checkInBookingItem,
  checkOutBookingItem,
  moveBookingItemRoom,
} from "@/lib/booking-item-operations-api";
import { validateCheckout } from "@/lib/checkout-validation";
import { createBookingPayment, replacePaymentAttachment } from "@/lib/booking-payments-api";
import { attachGuestDocumentSide, type GuestDocType } from "@/lib/guest-documents-api";
import { createBookingCharge } from "@/lib/booking-charges-api";
import { computePerNightRoomDemand, updateBookingStay } from "@/lib/booking-stay";
import { getRoomTypeAvailability } from "@/lib/room-inventory";
import { applyTaxes, computePricing } from "@/lib/pricing";
import { isFabHotelsChannelBooking } from "@/lib/fabhotels-rates";
import { getFabHotelsRates, setFabHotelsRates } from "@/lib/app-settings-api";
import { bulkApplyOverrides, listRoomRates, upsertRoomRate } from "@/lib/rates-api";
import { blockRoom } from "@/lib/blocks-api";
import { logActivity } from "@/lib/activity-log";
import { normalizeCopilotRoomType } from "@/lib/copilot.functions";
import { setRoomHousekeepingStatus, mapDisplayHkStatus, type HousekeepingStatus } from "@/lib/hk-status";
import { assertBookingCancellationAllowed } from "@/lib/booking-cancellation-access";
import { logBookingActivity } from "@/lib/booking-activities-api";
import { refreshAfterBookingMutation, resolveBookingTaxRate } from "@/lib/booking-pricing-sync";
import { bookingLabel } from "@/lib/copilot-update";
import { confirmationMessage, paymentLinkMessage, bookingWhatsAppLink } from "@/lib/booking-messages";
import { getGuestPortalUrl, getPropertyDisplayName } from "@/lib/property-domain";
import { phoneToWaDigits } from "@/lib/phone";
import { createPaymentLink } from "@/lib/payment-links.functions";
import { getActivePropertyIdSnapshot } from "@/context/property-context";
import { supabase } from "@/integrations/supabase/client";
import {
  computeGuestFoodTotals,
  DEFAULT_FOOD_GST_RATE,
  type KitchenRow,
  type MenuItemRow,
} from "@/lib/food-ordering-core";
import { listKitchens, listMenuItems } from "@/lib/food-ordering-api";
import {
  formatCopilotDisallowedModeMessage,
  verifyCopilotPaymentScreenshot,
  type CopilotPaymentVerificationResult,
} from "@/lib/copilot-payment-verification";
import {
  SCREENSHOT_AMOUNT_MISMATCH_ERROR,
  isSuperAdminPaymentEmail,
  type ValidatedPaymentOcrResult,
} from "@/lib/payment-ocr-validation";

export type CopilotRoomOpt = { id: string; room_number: string };
export type CopilotShiftRoomOpt = {
  id: string;
  room_number: string;
  room_type: string;
  hkLabel: string;
  isClean: boolean;
};
export type CopilotStayItem = {
  id: string;
  room_type: string;
  roomId: string | null;
  roomNumber: string | null;
  options: CopilotRoomOpt[];
};

export type CopilotStayOp =
  | { kind: "check_in"; bookingId: string; label: string; guest_name: string; items: CopilotStayItem[]; docsPending: boolean; isFabHotels: boolean }
  | { kind: "check_out"; bookingId: string; label: string; guest_name: string; itemIds: string[]; rooms: string[]; balance: number; blocker: string | null }
  | {
      kind: "payment";
      bookingId: string;
      label: string;
      guest_name: string;
      customer_id: string | null;
      propertyId?: string | null;
      amount: number;
      mode: string;
      utr: string;
      balance: number;
      imageData?: string | null;
      ocrVerification?: CopilotPaymentVerificationResult | null;
      needsScreenshot?: boolean;
      advisoryWarning?: string | null;
    }
  | {
      kind: "guest_id_doc";
      bookingId: string;
      label: string;
      guest_name: string;
      customer_id: string | null;
      doc_type: GuestDocType;
      doc_number: string;
      address?: string | null;
      side: "front" | "back";
      imageData?: string | null;
    }
  | {
      kind: "room_shift";
      bookingId: string;
      label: string;
      guest_name: string;
      propertyId: string;
      itemId: string;
      fromRoomId: string | null;
      fromRoomNumber: string;
      toRoomId: string | null;
      toRoomNumber: string | null;
      toRoomClean: boolean;
      toRoomHkLabel: string;
      options: CopilotShiftRoomOpt[];
    }
  | {
      kind: "extend_stay";
      bookingId: string;
      label: string;
      guest_name: string;
      oldCheckIn: string;
      oldCheckOut: string;
      newCheckOut: string;
      extraNights: number;
      oldTotal: number;
      newTotal: number;
    }
  | {
      kind: "folio_charge";
      bookingId: string;
      label: string;
      guest_name: string;
      category: string;
      description: string;
      amount: number;
    }
  | {
      kind: "apply_discount";
      bookingId: string;
      label: string;
      guest_name: string;
      oldDiscount: number;
      newDiscount: number;
      discountPercent: number | null;
      oldTotal: number;
      newTotal: number;
      newSubtotal: number;
      newTaxes: number;
    }
  | {
      kind: "security_deposit_op";
      bookingId: string;
      label: string;
      guest_name: string;
      action: "refund" | "claim";
      heldAmount: number;
      amount: number;
      mode: string;
      reason: string;
    }
  | {
      kind: "housekeeping_status";
      bookingId: null;
      label: string;
      guest_name: string;
      propertyId: string;
      roomId: string;
      roomNumber: string;
      oldStatusLabel: string;
      nextStatus: HousekeepingStatus;
      nextStatusLabel: "Clean" | "Dirty" | "Under Maintenance";
    }
  | {
      kind: "cancel_booking";
      bookingId: string;
      label: string;
      guest_name: string;
      previousStatus: string;
      isNoShow: boolean;
      reason: string;
      advancePaid: number;
    }
  | {
      kind: "whatsapp_share";
      bookingId: string;
      label: string;
      guest_name: string;
      phone: string;
      phoneDigits10: string;
      propertyId: string;
      shareType: "invoice" | "payment_link" | "confirmation";
      amount: number | null;
      portalUrl: string;
      waUrl: string;
      messagePreview: string;
    }
  | {
      kind: "food_order";
      bookingId: string;
      propertyId: string;
      bookingReference: string | null;
      label: string;
      guest_name: string;
      room_number: string;
      bookingItemId?: string | null;
      rooms?: Array<{ itemId: string; roomNumber: string }>;
      phone: string;
      items: Array<{
        menuItemId: string;
        name: string;
        quantity: number;
        guestPrice: number;
        kitchenId: string;
        kitchenName: string;
        notes?: string | null;
      }>;
      subtotal: number;
      taxes: number;
      total: number;
      kotsCount: number;
      notes?: string | null;
    }
  | {
      kind: "fabhotels_rate_update";
      bookingId: null;
      propertyId: string;
      label: string;
      guest_name: string;
      start_date: string;
      end_date: string;
      room_type: string;
      single_rate_incl_gst: number;
      double_rate_incl_gst: number;
      plus_taxes: boolean;
      notes: string | null;
      waMessage: string;
      waUrl: string;
    }
  | {
      kind: "base_rate_update";
      bookingId: null;
      propertyId: string;
      label: string;
      guest_name: string;
      room_type: string;
      oldDefault: number | null;
      oldWeekday: number | null;
      oldWeekend: number | null;
      newDefault: number;
      newWeekday: number | null;
      newWeekend: number | null;
    }
  | {
      kind: "date_rate_override";
      bookingId: null;
      propertyId: string;
      label: string;
      guest_name: string;
      room_type: string;
      from_date: string;
      to_date: string;
      nightsCount: number;
      rate: number;
      note: string | null;
    }
  | {
      kind: "restore_booking";
      bookingId: string;
      label: string;
      guest_name: string;
      bookingReference: string | null;
      checkIn: string;
      checkOut: string;
      deletedAt: string;
      deletionReason: string | null;
    }
  | {
      kind: "room_maintenance";
      bookingId: null;
      propertyId: string;
      label: string;
      guest_name: string;
      roomId: string;
      roomNumber: string;
      start_date: string;
      end_date: string;
      reason: string;
    }
  | {
      kind: "force_check_in";
      bookingId: string;
      label: string;
      guest_name: string;
      items: CopilotStayItem[];
      docsPending: boolean;
      isFabHotels: boolean;
      reason: string;
    }
  | {
      kind: "override_checkout";
      bookingId: string;
      label: string;
      guest_name: string;
      itemIds: string[];
      rooms: string[];
      balance: number;
      reason: string;
      hardBlocker: string | null;
    }
  | {
      kind: "attendance_register";
      bookingId: string;
      guest_name: string;
      label: string;
      imageData: string | null;
    };

const ymd = (v: any) => String(v ?? "").slice(0, 10);

function ymdAddDays(dateISO: string, n: number): string {
  const d = new Date(dateISO + "T00:00:00");
  d.setDate(d.getDate() + n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function diffDays(a: string, b: string): number {
  return Math.round((new Date(a + "T00:00:00").getTime() - new Date(b + "T00:00:00").getTime()) / 86400000);
}

async function base(bookingId: string) {
  const b: any = await getBooking(bookingId);
  if (!b) throw new Error("Booking not found");
  const rows = (await listBookingItems(bookingId)).filter((r: any) => !["Removed", "Cancelled", "No-Show"].includes(r.item_status ?? ""));
  return { b, rows: rows as any[] };
}

async function roomNumbers(ids: string[], propertyId?: string) {
  if (!ids.length) return new Map<string, string>();
  let q = supabase.from("rooms").select("id, room_number").in("id", ids);
  if (propertyId) q = q.eq("property_id", propertyId);
  const { data } = await q;
  return new Map(((data ?? []) as any[]).map((r) => [r.id, r.room_number]));
}

export async function buildCheckInPreview(bookingId: string): Promise<CopilotStayOp> {
  const { b, rows } = await base(bookingId);
  if (["Checked-Out", "Cancelled", "No-Show"].includes(b.status)) throw new Error(`This booking is ${b.status}.`);
  const propertyId = String(b.property_id || getActivePropertyIdSnapshot());
  const todo = rows.filter((r) => (r.item_status ?? "Confirmed") === "Confirmed");
  if (!todo.length) throw new Error(`${b.guest_name} is already checked in.`);
  const nums = await roomNumbers(todo.map((r) => r.assigned_room_id).filter(Boolean), propertyId);
  const ci = ymd(b.check_in), co = ymd(b.check_out);
  const free = await listAvailableRoomsForStay({
    check_in: ci,
    check_out: co > ci ? co : ci,
    exclude_booking_id: bookingId,
    property_id: propertyId,
  });
  let hk = new Map<string, string>();
  if (free.length) {
    const { data } = await supabase
      .from("rooms" as any)
      .select("id, housekeeping_status")
      .eq("property_id", propertyId)
      .in("id", free.map((r) => r.id));
    hk = new Map(((data ?? []) as any[]).map((r) => [r.id, String(r.housekeeping_status ?? "")]));
  }
  const isClean = (id: string) => !/dirty|service|out/i.test(hk.get(id) ?? "");
  const items: CopilotStayItem[] = todo.map((r) => ({
    id: r.id,
    room_type: r.room_type,
    roomId: r.assigned_room_id ?? null,
    roomNumber: r.assigned_room_id ? nums.get(r.assigned_room_id) ?? null : null,
    options: r.assigned_room_id
      ? []
      : free.filter((f) => f.room_type === r.room_type && isClean(f.id)).slice(0, 8).map((f) => ({ id: f.id, room_number: f.room_number })),
  }));
  const { listGuestDocuments } = await import("@/lib/guest-documents-api");
  const docs = await listGuestDocuments(bookingId);
  return {
    kind: "check_in",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    items,
    docsPending: docs.length === 0,
    isFabHotels: isFabHotelsChannelBooking(b),
  };
}

export async function buildCheckOutPreview(
  bookingId: string,
  opts?: { roomNumber?: string | null },
): Promise<CopilotStayOp> {
  const { b, rows } = await base(bookingId);
  const propertyId = String(b.property_id || getActivePropertyIdSnapshot());
  const allInHouse = rows.filter((r) => r.item_status === "Checked-In");
  const allNums = await roomNumbers(
    rows.map((r) => r.assigned_room_id).filter(Boolean),
    propertyId,
  );
  const cleanRoom = (opts?.roomNumber ?? "").trim().toLowerCase();
  const inHouse = cleanRoom
    ? allInHouse.filter(
        (r) => (allNums.get(r.assigned_room_id) ?? "").trim().toLowerCase() === cleanRoom,
      )
    : allInHouse;
  if (!inHouse.length) {
    const hasConfirmed = rows.some((r) => (r.item_status ?? "Confirmed") === "Confirmed");
    if (cleanRoom) {
      const targetConfirmed = rows.find(
        (r) =>
          (r.item_status ?? "Confirmed") === "Confirmed" &&
          (allNums.get(r.assigned_room_id) ?? "").trim().toLowerCase() === cleanRoom,
      );
      if (targetConfirmed) {
        throw new Error(
          `${b.guest_name} (Room ${opts?.roomNumber}) was not checked in (still Confirmed). Please check in the room first or use Booking Detail to update.`,
        );
      }
    }
    if (hasConfirmed) {
      throw new Error(
        `${b.guest_name} has rooms that were not checked in (still Confirmed). Please check in the room(s) first or use Booking Detail to update.`,
      );
    }
    throw new Error(`${b.guest_name} is not checked in.`);
  }
  const nums = allNums;
  const v = await validateCheckout(bookingId);
  const over = v.blockers.find((x) => x.code === "overpayment");
  return {
    kind: "check_out",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    itemIds: inHouse.map((r) => r.id),
    rooms: inHouse.map((r) => nums.get(r.assigned_room_id) ?? "—"),
    balance: Math.max(0, Math.round(v.balance)),
    blocker: over?.message ?? null,
  };
}

export function dataUrlToFile(dataUrl: string, filename: string): File {
  const match = dataUrl.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (!match) throw new Error("Invalid image data");
  const mime = match[1] || "image/jpeg";
  const isBase64 = Boolean(match[2]);
  const payload = match[3] || "";
  const bytes = isBase64
    ? Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))
    : new TextEncoder().encode(decodeURIComponent(payload));
  return new File([bytes], filename, { type: mime });
}

export async function buildPaymentPreview(
  bookingId: string,
  amount: number | null,
  mode: string | null,
  utr: string | null,
  imageData: string | null = null,
  verification: CopilotPaymentVerificationResult | null = null,
): Promise<CopilotStayOp> {
  const { b } = await base(bookingId);
  const v = await validateCheckout(bookingId);
  const balance = Math.max(0, Math.round(v.balance));
  const resolvedAmount =
    amount && amount > 0
      ? amount
      : verification?.ocrData?.amount && verification.ocrData.amount > 0
        ? verification.ocrData.amount
        : balance;
  const resolvedUtr = utr ?? verification?.ocrData?.txn_id ?? "";
  return {
    kind: "payment",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    customer_id: b.customer_id ?? null,
    propertyId: b.property_id ?? null,
    amount: resolvedAmount,
    mode: mode || "Cash",
    utr: resolvedUtr,
    balance,
    imageData: imageData ?? null,
    ocrVerification: verification ?? null,
    needsScreenshot: verification?.needsScreenshot ?? false,
    advisoryWarning: verification?.advisoryWarning ?? null,
  };
}

export async function buildGuestIdPreview(
  bookingId: string,
  opts: {
    doc_type?: GuestDocType | string | null;
    doc_number?: string | null;
    guest_name?: string | null;
    address?: string | null;
    side?: "front" | "back" | null;
    imageData?: string | null;
  },
): Promise<CopilotStayOp> {
  const { b } = await base(bookingId);
  const rawType = String(opts.doc_type ?? "Aadhaar");
  const doc_type: GuestDocType =
    rawType === "Passport" || rawType === "Driving License" || rawType === "PAN" || rawType === "Other"
      ? rawType
      : "Aadhaar";
  return {
    kind: "guest_id_doc",
    bookingId,
    label: bookingLabel(b),
    guest_name: opts.guest_name?.trim() || b.guest_name,
    customer_id: b.customer_id ?? null,
    doc_type,
    doc_number: opts.doc_number?.trim() || "",
    address: opts.address?.trim() || null,
    side: opts.side === "back" ? "back" : "front",
    imageData: opts.imageData ?? null,
  };
}

/** Preview moving an operational room item to a vacant destination room at the same hotel. */
export async function buildRoomShiftPreview(
  bookingId: string,
  opts: { targetRoom?: string | null; currentRoom?: string | null; propertyId?: string },
): Promise<CopilotStayOp> {
  const { b, rows } = await base(bookingId);
  if (["Checked-Out", "Cancelled", "No-Show"].includes(b.status)) throw new Error(`This booking is ${b.status}.`);
  const propertyId = opts.propertyId ?? String(b.property_id || getActivePropertyIdSnapshot());
  const nums = await roomNumbers(rows.map((r) => r.assigned_room_id).filter(Boolean), propertyId);

  let source = opts.currentRoom
    ? rows.find((r) => nums.get(r.assigned_room_id)?.toLowerCase() === opts.currentRoom?.trim().toLowerCase())
    : undefined;
  if (!source) {
    source = rows.find((r) => r.assigned_room_id && r.item_status === "Checked-In")
      ?? rows.find((r) => r.assigned_room_id)
      ?? rows[0];
  }
  if (!source) throw new Error("No active room line found on this booking.");

  const fromRoomId: string | null = source.assigned_room_id ?? null;
  const fromRoomNumber = fromRoomId ? nums.get(fromRoomId) ?? "Unassigned" : "Unassigned";
  const ci = ymd(source.check_in || b.check_in);
  const co = ymd(source.check_out || b.check_out);

  const free = await listAvailableRoomsForStay({
    check_in: ci,
    check_out: co > ci ? co : ci,
    exclude_booking_id: bookingId,
    property_id: propertyId,
  });

  const { data: propRooms } = await supabase
    .from("rooms" as any)
    .select("id, room_number, room_type, housekeeping_status, active")
    .eq("property_id", propertyId)
    .eq("active", true);
  const roomRows = (propRooms ?? []) as any[];
  const roomById = new Map(roomRows.map((r) => [r.id, r]));

  const hkIsClean = (statusRaw: any) => !/dirty|service|out/i.test(String(statusRaw ?? ""));
  const options: CopilotShiftRoomOpt[] = free
    .filter((f) => f.id !== fromRoomId)
    .map((f) => {
      const meta = roomById.get(f.id);
      const hkStatus = meta?.housekeeping_status as HousekeepingStatus | undefined;
      return {
        id: f.id,
        room_number: f.room_number,
        room_type: f.room_type ?? "Room",
        hkLabel: mapDisplayHkStatus(hkStatus),
        isClean: hkIsClean(hkStatus),
      };
    })
    .slice(0, 12);

  let toRoomId: string | null = null;
  let toRoomNumber: string | null = null;
  let toRoomClean = true;
  let toRoomHkLabel = "Ready";

  if (opts.targetRoom) {
    const cleanTarget = opts.targetRoom.trim();
    const targetRow = roomRows.find((r) => String(r.room_number).toLowerCase() === cleanTarget.toLowerCase());
    if (!targetRow) throw new Error(`Room ${cleanTarget} not found at this hotel.`);
    if (targetRow.id === fromRoomId) throw new Error(`Guest is already assigned to Room ${targetRow.room_number}.`);
    const isFree = free.some((f) => f.id === targetRow.id);
    if (!isFree) throw new Error(`Room ${targetRow.room_number} is occupied or blocked for ${ci} → ${co}.`);
    toRoomId = targetRow.id;
    toRoomNumber = targetRow.room_number;
    toRoomHkLabel = mapDisplayHkStatus(targetRow.housekeeping_status);
    toRoomClean = hkIsClean(targetRow.housekeeping_status);
  }

  return {
    kind: "room_shift",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    propertyId,
    itemId: source.id,
    fromRoomId,
    fromRoomNumber,
    toRoomId,
    toRoomNumber,
    toRoomClean,
    toRoomHkLabel,
    options,
  };
}

/** Preview extending or changing checkout date, running the per-night availability guard and tariff recalculation. */
export async function buildExtendStayPreview(
  bookingId: string,
  opts: { additionalNights?: number | null; newCheckoutDate?: string | null },
): Promise<CopilotStayOp> {
  const { b, rows } = await base(bookingId);
  if (["Checked-Out", "Cancelled", "No-Show"].includes(b.status)) throw new Error(`This booking is ${b.status}.`);
  const oldIn = ymd(b.check_in);
  const oldOut = ymd(b.check_out);
  const newCheckOut = opts.newCheckoutDate
    ? ymd(opts.newCheckoutDate)
    : opts.additionalNights && opts.additionalNights > 0
      ? ymdAddDays(oldOut, opts.additionalNights)
      : "";

  if (!newCheckOut || newCheckOut <= oldIn) {
    throw new Error("Provide additional nights or a valid new checkout date.");
  }
  const extraNights = diffDays(newCheckOut, oldOut);
  if (extraNights === 0) throw new Error(`Checkout is already ${oldOut}.`);

  const propertyId = String(b.property_id || getActivePropertyIdSnapshot());
  const resizedItems = rows.map((r) => {
    const line = rowToLineItem(r);
    const itemOut = ymd(r.check_out || oldOut);
    return {
      ...line,
      check_out: itemOut === oldOut ? newCheckOut : itemOut,
    };
  });

  // Verify availability using the same per-night peak demand engine as updateBookingStay.
  const { peakDemand } = computePerNightRoomDemand(resizedItems, oldIn, newCheckOut);
  if (Object.keys(peakDemand).length > 0) {
    const avail = await getRoomTypeAvailability({
      check_in: oldIn,
      check_out: newCheckOut,
      exclude_booking_id: bookingId,
      property_id: propertyId,
    });
    const norm = (s: string) => s.trim().replace(/\s+room$/i, "").toLowerCase();
    for (const [label, need] of Object.entries(peakDemand)) {
      const row = Object.values(avail.byType).find((r) => norm(r.room_type) === norm(label));
      const freeCount = row?.available ?? 0;
      if (freeCount < need) {
        throw new Error(`Insufficient availability for ${label} through ${newCheckOut} (need ${need}, ${freeCount} available).`);
      }
    }
  }

  const taxRate = resolveBookingTaxRate(b.tax_rate);
  const discount = Number(b.discount ?? 0) || 0;
  const p = computePricing(resizedItems, discount, taxRate, {
    totalOverride: null,
    taxesIncluded: !!b.taxes_included,
  });

  return {
    kind: "extend_stay",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    oldCheckIn: oldIn,
    oldCheckOut: oldOut,
    newCheckOut,
    extraNights,
    oldTotal: Number(b.amount ?? 0),
    newTotal: p.total,
  };
}

/** Preview posting an incidental / F&B / Extra Bed charge to the folio. */
export async function buildFolioChargePreview(
  bookingId: string,
  opts: { amount?: number | null; description?: string | null; category?: string | null },
): Promise<CopilotStayOp> {
  const { b } = await base(bookingId);
  if (["Cancelled", "No-Show"].includes(b.status)) throw new Error(`This booking is ${b.status}.`);
  const amount = Math.round(Number(opts.amount ?? 0));
  if (!(amount > 0)) throw new Error("Specify a valid charge amount greater than ₹0.");
  const category = (opts.category ?? "").trim() || "Other";
  const description = (opts.description ?? "").trim() || `${category} charge`;
  return {
    kind: "folio_charge",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    category,
    description,
    amount,
  };
}

/** Preview applying a fixed or percentage discount to an active booking. */
export async function buildDiscountPreview(
  bookingId: string,
  opts: { discountAmount?: number | null; discountPercent?: number | null },
): Promise<CopilotStayOp> {
  const { b, rows } = await base(bookingId);
  if (["Checked-Out", "Cancelled", "No-Show"].includes(b.status)) throw new Error(`This booking is ${b.status}.`);
  const items = rows.map(rowToLineItem);
  const taxRate = resolveBookingTaxRate(b.tax_rate);
  const basePricing = computePricing(items, 0, taxRate, {
    totalOverride: null,
    taxesIncluded: !!b.taxes_included,
  });
  const oldDiscount = Math.max(0, Number(b.discount ?? 0) || 0);

  let nextDiscount = 0;
  let pct: number | null = null;
  if (opts.discountPercent && opts.discountPercent > 0) {
    pct = Math.min(100, Math.round(opts.discountPercent * 100) / 100);
    nextDiscount = Math.round((basePricing.itemsTotal * pct) / 100);
  } else if (opts.discountAmount && opts.discountAmount > 0) {
    nextDiscount = Math.round(opts.discountAmount);
  }
  if (!(nextDiscount > 0)) throw new Error("Specify a discount amount or percentage.");
  nextDiscount = Math.min(basePricing.itemsTotal, nextDiscount);

  const p = computePricing(items, nextDiscount, taxRate, {
    totalOverride: null,
    taxesIncluded: !!b.taxes_included,
  });

  return {
    kind: "apply_discount",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    oldDiscount,
    newDiscount: nextDiscount,
    discountPercent: pct,
    oldTotal: Number(b.amount ?? 0),
    newTotal: p.total,
    newSubtotal: p.subtotal,
    newTaxes: p.taxes,
  };
}

/** Preview refunding or deducting incidentals from a held refundable security deposit. */
export async function buildDepositOpPreview(
  bookingId: string,
  opts: { action?: "refund" | "claim" | null; amount?: number | null; mode?: string | null; reason?: string | null },
): Promise<CopilotStayOp> {
  const { b } = await base(bookingId);
  const heldAmount = Math.max(0, Number(b.security_deposit_amount ?? 0));
  if (heldAmount <= 0 || b.security_deposit_status !== "held") {
    throw new Error(`${b.guest_name} does not have a held security deposit.`);
  }
  const action = opts.action === "claim" ? "claim" : "refund";
  const amount = action === "refund"
    ? (opts.amount && opts.amount > 0 ? Math.min(heldAmount, Math.round(opts.amount)) : heldAmount)
    : Math.min(heldAmount, Math.max(0, Math.round(Number(opts.amount ?? 0))));
  if (action === "claim" && !(amount > 0)) {
    throw new Error("Specify the incidental deduction amount from the security deposit.");
  }
  return {
    kind: "security_deposit_op",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    action,
    heldAmount,
    amount,
    mode: opts.mode || "Cash",
    reason: opts.reason?.trim() || (action === "claim" ? "Incidentals / Damage claim" : "Security deposit refunded"),
  };
}

/** Preview changing room housekeeping status for a room belonging to the active hotel. */
export async function buildHousekeepingPreview(
  roomNumber: string | null | undefined,
  status: "Clean" | "Dirty" | "Under Maintenance" | null | undefined,
  propertyId?: string,
): Promise<CopilotStayOp> {
  const cleanRoom = (roomNumber ?? "").trim();
  if (!cleanRoom) throw new Error("Which room number should I update?");
  const effectivePropertyId = propertyId ?? getActivePropertyIdSnapshot();
  const { data: room, error } = await supabase
    .from("rooms" as any)
    .select("id, room_number, housekeeping_status, property_id")
    .eq("property_id", effectivePropertyId)
    .eq("room_number", cleanRoom)
    .maybeSingle();
  if (error) throw error;
  if (!room) throw new Error(`Room ${cleanRoom} not found at this hotel.`);
  const r = room as any;
  const targetLabel: "Clean" | "Dirty" | "Under Maintenance" =
    status === "Dirty" ? "Dirty" : status === "Under Maintenance" ? "Under Maintenance" : "Clean";
  const nextStatus: HousekeepingStatus =
    targetLabel === "Dirty" ? "dirty" : targetLabel === "Under Maintenance" ? "out_of_service" : "ready";
  return {
    kind: "housekeeping_status",
    bookingId: null,
    label: `Room ${r.room_number} · ${getPropertyDisplayName(effectivePropertyId)}`,
    guest_name: `Room ${r.room_number}`,
    propertyId: effectivePropertyId,
    roomId: r.id,
    roomNumber: r.room_number,
    oldStatusLabel: mapDisplayHkStatus(r.housekeeping_status),
    nextStatus,
    nextStatusLabel: targetLabel,
  };
}

/** Preview cancelling or marking a booking as No-Show (Owner/Admin role verified). */
export async function buildCancelPreview(
  bookingId: string,
  opts: { reason?: string | null; isNoShow?: boolean | null },
): Promise<CopilotStayOp> {
  await assertBookingCancellationAllowed();
  const { b } = await base(bookingId);
  if (["Checked-Out", "Cancelled", "No-Show"].includes(b.status)) {
    throw new Error(`This booking is already ${b.status}.`);
  }
  const isNoShow = Boolean(opts.isNoShow);
  return {
    kind: "cancel_booking",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    previousStatus: b.status,
    isNoShow,
    reason: opts.reason?.trim() || (isNoShow ? "Guest no-show" : "Guest cancelled"),
    advancePaid: Math.max(0, Number(b.advance_paid ?? 0) || 0),
  };
}

/** Preview preparing a 1-click WhatsApp invoice, portal, confirmation, or payment-link message. */
export async function buildWhatsAppSharePreview(
  bookingId: string,
  opts: { shareType?: "invoice" | "payment_link" | "confirmation" | null; amount?: number | null },
): Promise<CopilotStayOp> {
  const { b, rows } = await base(bookingId);
  const propertyId = String(b.property_id || getActivePropertyIdSnapshot());
  const portalUrl = getGuestPortalUrl(propertyId, b.portal_token || b.booking_reference || b.id);
  const propCtx = { id: propertyId, name: getPropertyDisplayName(propertyId) };
  const shareType = opts.shareType ?? "invoice";
  const amount = opts.amount && opts.amount > 0 ? Math.round(opts.amount) : null;

  let text: string;
  if (shareType === "confirmation") {
    text = confirmationMessage(b, rows, propCtx);
  } else if (shareType === "payment_link") {
    text = paymentLinkMessage(b, portalUrl, propCtx) + (amount ? `\n\nAmount requested: ₹${amount.toLocaleString("en-IN")}` : "");
  } else {
    text = [
      `Dear ${(b.guest_name || "Guest").trim()},`,
      ``,
      `Please view your booking folio & invoice for ${propCtx.name} (Ref: ${b.booking_reference}):`,
      portalUrl,
      ``,
      `Warm Regards,`,
      propCtx.name,
    ].join("\n");
  }

  return {
    kind: "whatsapp_share",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    phone: b.phone ?? "",
    phoneDigits10: phoneToWaDigits(b.phone).slice(-10),
    propertyId,
    shareType,
    amount,
    portalUrl,
    waUrl: bookingWhatsAppLink(b, text),
    messagePreview: text,
  };
}

function escapeRegexToken(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasWholeWord(haystack: string, word: string): boolean {
  const cleanWord = word.trim();
  if (!cleanWord) return false;
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegexToken(cleanWord)}(?:$|[^a-z0-9])`, "i").test(haystack);
}

/** Fuzzy-matches a spoken/typed dish name against approved, in-stock dishes using whole-word boundaries. */
export function matchCopilotMenuItem(
  requestedName: string,
  items: ReadonlyArray<MenuItemRow>,
  activeKitchenIds?: Set<string>,
): MenuItemRow | null {
  const clean = requestedName.trim().toLowerCase().replace(/\s+/g, " ");
  if (!clean) return null;
  const eligible = items.filter(
    (it) =>
      it.in_stock &&
      it.pricing_status === "approved" &&
      it.guest_price != null &&
      (!activeKitchenIds || activeKitchenIds.has(it.kitchen_id)),
  );
  if (eligible.length === 0) return null;

  // 1. Exact normalized match
  const exact = eligible.find((it) => it.name.trim().toLowerCase() === clean);
  if (exact) return exact;

  // 2. Whole-word phrase match (prevents "tea" from matching "Steamed Rice")
  const wholePhrase = eligible.find(
    (it) => hasWholeWord(it.name.toLowerCase(), clean) || hasWholeWord(clean, it.name.trim().toLowerCase()),
  );
  if (wholePhrase) return wholePhrase;

  // 3. Whole-word token scoring
  const tokens = clean.split(" ").filter((t) => t.length >= 2);
  let best: MenuItemRow | null = null;
  let bestScore = 0;
  for (const it of eligible) {
    const nameLower = it.name.toLowerCase();
    const score = tokens.filter((t) => hasWholeWord(nameLower, t)).length;
    if (score > bestScore) {
      bestScore = score;
      best = it;
    }
  }
  return bestScore > 0 ? best : null;
}

/** Preview a Copilot food order matching active booking, room number, and dining dishes. */
export async function buildFoodOrderPreview(
  bookingId: string,
  opts: {
    roomNumber?: string | null;
    items: Array<{ name: string; quantity: number; notes?: string | null }>;
    notes?: string | null;
    propertyId?: string | null;
  },
  deps?: { menuItems?: MenuItemRow[]; kitchens?: KitchenRow[] },
): Promise<CopilotStayOp> {
  const { b, rows } = await base(bookingId);
  const propertyId = String(opts.propertyId || b.property_id || getActivePropertyIdSnapshot());
  const nums = await roomNumbers(rows.map((r) => r.assigned_room_id).filter(Boolean), propertyId);
  const roomSlots = rows
    .filter((r) => r.assigned_room_id && nums.get(r.assigned_room_id))
    .map((r) => ({ itemId: String(r.id), roomNumber: String(nums.get(r.assigned_room_id)) }));
  const assignedRoom = roomSlots[0]?.roomNumber ?? "";
  const roomNumber = (opts.roomNumber ?? assignedRoom ?? "").trim();
  const matchedSlot = roomSlots.find(
    (s) => s.roomNumber.toLowerCase() === roomNumber.toLowerCase(),
  ) ?? roomSlots[0] ?? null;

  if (!opts.items || opts.items.length === 0) {
    throw new Error("Specify which dishes and quantities you want to order.");
  }

  const [kitchenList, menuList] = await Promise.all([
    deps?.kitchens ? Promise.resolve(deps.kitchens) : listKitchens(propertyId),
    deps?.menuItems ? Promise.resolve(deps.menuItems) : listMenuItems({ propertyId }),
  ]);

  const activeKitchenIds = new Set(kitchenList.filter((k) => k.active).map((k) => k.id));
  const kitchenById = new Map(kitchenList.map((k) => [k.id, k]));

  const matchedItems: Array<{
    menuItemId: string;
    name: string;
    quantity: number;
    guestPrice: number;
    kitchenId: string;
    kitchenName: string;
    notes?: string | null;
  }> = [];

  for (const req of opts.items) {
    const qty = Math.max(1, Math.floor(Number(req.quantity) || 1));
    const itemNote = req.notes?.trim() || null;
    const found = matchCopilotMenuItem(req.name, menuList, activeKitchenIds);
    if (!found) {
      throw new Error(`Could not find "${req.name}" in approved available dishes.`);
    }
    const existing = matchedItems.find((m) => m.menuItemId === found.id);
    if (existing) {
      existing.quantity += qty;
      if (itemNote) existing.notes = existing.notes ? `${existing.notes}; ${itemNote}` : itemNote;
    } else {
      matchedItems.push({
        menuItemId: found.id,
        name: found.name,
        quantity: qty,
        guestPrice: Number(found.guest_price ?? 0),
        kitchenId: found.kitchen_id,
        kitchenName: kitchenById.get(found.kitchen_id)?.name || "Kitchen",
        ...(itemNote ? { notes: itemNote } : {}),
      });
    }
  }

  const totals = computeGuestFoodTotals(
    matchedItems.map((it) => ({ guest_unit_price: it.guestPrice, quantity: it.quantity })),
    DEFAULT_FOOD_GST_RATE,
  );
  const kotsCount = new Set(matchedItems.map((it) => it.kitchenId)).size;
  const occupantPhone = String((b as any).guest_phone || b.phone || "").trim();

  return {
    kind: "food_order",
    bookingId,
    propertyId,
    bookingReference: b.booking_reference ?? null,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    room_number: roomNumber,
    bookingItemId: matchedSlot?.itemId ?? null,
    rooms: roomSlots,
    phone: occupantPhone,
    items: matchedItems,
    subtotal: totals.subtotal,
    taxes: totals.taxes,
    total: totals.total,
    kotsCount,
    notes: opts.notes?.trim() || null,
  };
}

export async function buildFabHotelsRateUpdatePreview(
  input: {
    start_date?: string | null;
    end_date?: string | null;
    room_type?: string | null;
    single_rate?: number | null;
    double_rate?: number | null;
    plus_taxes?: boolean | null;
    notes?: string | null;
  },
  propertyId: string,
): Promise<CopilotStayOp> {
  const pid = propertyId && propertyId !== "all" ? propertyId : getActivePropertyIdSnapshot();
  const start = input.start_date && /^\d{4}-\d{2}-\d{2}$/.test(input.start_date) ? input.start_date : "";
  const end = input.end_date && /^\d{4}-\d{2}-\d{2}$/.test(input.end_date) ? input.end_date : start;
  if (!start || !end) throw new Error("Please specify the start and end dates for the FabHotels tariff update.");
  if (end < start) throw new Error("End date must be on or after start date.");
  const plusTaxes = input.plus_taxes !== false;
  const rawSingle = Number(input.single_rate ?? input.double_rate ?? 0);
  const rawDouble = Number(input.double_rate ?? input.single_rate ?? 0);
  if (!(rawSingle > 0) && !(rawDouble > 0)) {
    throw new Error("Please specify the Single and/or Double tariff amount.");
  }
  const singleIncl = plusTaxes ? applyTaxes(rawSingle).total : Math.round(rawSingle);
  const doubleIncl = plusTaxes ? applyTaxes(rawDouble).total : Math.round(rawDouble);
  const roomType = normalizeCopilotRoomType(input.room_type);
  const propName = getPropertyDisplayName(pid);
  const waMessage = [
    `Hi Pratibha,`,
    `Please update ${propName} FabHotels tariffs for ${start} to ${end}:`,
    `• Category: ${roomType}`,
    `• Single: ₹${singleIncl.toLocaleString("en-IN")} (incl. GST)`,
    `• Double: ₹${doubleIncl.toLocaleString("en-IN")} (incl. GST)`,
    input.notes ? `Note: ${input.notes}` : "",
    `Regards, Shobhan`,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    kind: "fabhotels_rate_update",
    bookingId: null,
    propertyId: pid,
    label: `FabHotels Tariff · ${roomType}`,
    guest_name: `${start} → ${end}`,
    start_date: start,
    end_date: end,
    room_type: roomType,
    single_rate_incl_gst: singleIncl,
    double_rate_incl_gst: doubleIncl,
    plus_taxes: plusTaxes,
    notes: input.notes?.trim() || null,
    waMessage,
    waUrl: `https://wa.me/?text=${encodeURIComponent(waMessage)}`,
  };
}

export async function buildBaseRateUpdatePreview(
  input: {
    room_type?: string | null;
    default_rate?: number | null;
    weekday_rate?: number | null;
    weekend_rate?: number | null;
  },
  propertyId: string,
): Promise<CopilotStayOp> {
  const pid = propertyId && propertyId !== "all" ? propertyId : getActivePropertyIdSnapshot();
  const roomType = normalizeCopilotRoomType(input.room_type);
  const existing = (await listRoomRates(pid)).find(
    (r) => r.room_type.trim().toLowerCase() === roomType.trim().toLowerCase(),
  );
  const newDefault =
    Number(input.default_rate ?? input.weekday_rate ?? input.weekend_rate ?? existing?.default_rate ?? 0);
  if (!(newDefault > 0)) throw new Error("Please specify a valid base rate amount.");
  const newWeekday = input.weekday_rate != null ? Math.round(input.weekday_rate) : (existing?.weekday_rate ?? null);
  const newWeekend = input.weekend_rate != null ? Math.round(input.weekend_rate) : (existing?.weekend_rate ?? null);
  return {
    kind: "base_rate_update",
    bookingId: null,
    propertyId: pid,
    label: `Base Rates · ${roomType}`,
    guest_name: roomType,
    room_type: roomType,
    oldDefault: existing?.default_rate ?? null,
    oldWeekday: existing?.weekday_rate ?? null,
    oldWeekend: existing?.weekend_rate ?? null,
    newDefault: Math.round(newDefault),
    newWeekday,
    newWeekend,
  };
}

export async function buildDateRateOverridePreview(
  input: {
    room_type?: string | null;
    from_date?: string | null;
    to_date?: string | null;
    rate?: number | null;
    note?: string | null;
  },
  propertyId: string,
): Promise<CopilotStayOp> {
  const pid = propertyId && propertyId !== "all" ? propertyId : getActivePropertyIdSnapshot();
  const from = input.from_date && /^\d{4}-\d{2}-\d{2}$/.test(input.from_date) ? input.from_date : "";
  const to = input.to_date && /^\d{4}-\d{2}-\d{2}$/.test(input.to_date) ? input.to_date : from;
  if (!from || !to) throw new Error("Please specify the date range for the rate override.");
  if (to < from) throw new Error("End date must be on or after start date.");
  const rate = Math.round(Number(input.rate ?? 0));
  if (!(rate > 0)) throw new Error("Please specify a valid override rate.");
  const roomType = normalizeCopilotRoomType(input.room_type);
  const nightsCount = Math.max(
    1,
    Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000) + 1,
  );
  return {
    kind: "date_rate_override",
    bookingId: null,
    propertyId: pid,
    label: `Date Override · ${roomType}`,
    guest_name: `${from} → ${to}`,
    room_type: roomType,
    from_date: from,
    to_date: to,
    nightsCount,
    rate,
    note: input.note?.trim() || null,
  };
}

export async function buildRestoreBookingPreview(
  target: string,
  propertyId: string,
): Promise<CopilotStayOp> {
  const pid = propertyId && propertyId !== "all" ? propertyId : undefined;
  const q = target.trim();
  if (!q) throw new Error("Please specify the deleted booking reference, guest name, or mobile number.");
  let query = supabase
    .from("bookings" as any)
    .select("id, booking_reference, guest_name, phone, check_in, check_out, deleted_at, deletion_reason")
    .not("deleted_at", "is", null)
    .order("deleted_at", { ascending: false })
    .limit(10);
  if (pid) query = query.eq("property_id", pid);
  const { data, error } = await query;
  if (error) throw error;
  const needle = q.toLowerCase();
  const match = ((data ?? []) as any[]).find(
    (b) =>
      String(b.booking_reference ?? "").toLowerCase().includes(needle) ||
      String(b.guest_name ?? "").toLowerCase().includes(needle) ||
      String(b.phone ?? "").toLowerCase().includes(needle),
  );
  if (!match) {
    throw new Error(`No deleted booking found in the Recycle Bin matching "${q}".`);
  }
  return {
    kind: "restore_booking",
    bookingId: match.id,
    label: bookingLabel(match),
    guest_name: match.guest_name,
    bookingReference: match.booking_reference ?? null,
    checkIn: ymd(match.check_in),
    checkOut: ymd(match.check_out),
    deletedAt: String(match.deleted_at ?? ""),
    deletionReason: match.deletion_reason ?? null,
  };
}

export async function buildRoomMaintenancePreview(
  input: {
    room_number?: string | null;
    start_date?: string | null;
    end_date?: string | null;
    reason?: string | null;
  },
  propertyId: string,
): Promise<CopilotStayOp> {
  const pid = propertyId && propertyId !== "all" ? propertyId : getActivePropertyIdSnapshot();
  const num = String(input.room_number ?? "").trim();
  if (!num) throw new Error("Please specify which room number to put under maintenance.");
  const start = input.start_date && /^\d{4}-\d{2}-\d{2}$/.test(input.start_date) ? input.start_date : ymd(new Date().toISOString());
  const end = input.end_date && /^\d{4}-\d{2}-\d{2}$/.test(input.end_date) ? input.end_date : start;
  if (end < start) throw new Error("End date must be on or after start date.");
  const { data: room, error } = await supabase
    .from("rooms" as any)
    .select("id, room_number")
    .eq("property_id", pid)
    .ilike("room_number", num)
    .maybeSingle();
  if (error) throw error;
  if (!room) throw new Error(`Room ${num} was not found.`);
  return {
    kind: "room_maintenance",
    bookingId: null,
    propertyId: pid,
    label: `Room ${(room as any).room_number} · Maintenance`,
    guest_name: `${start} → ${end}`,
    roomId: (room as any).id,
    roomNumber: (room as any).room_number,
    start_date: start,
    end_date: end,
    reason: input.reason?.trim() || "Maintenance block",
  };
}

export async function buildForceCheckInPreview(
  bookingId: string,
  reason?: string | null,
): Promise<CopilotStayOp> {
  const baseOp = await buildCheckInPreview(bookingId);
  if (baseOp.kind !== "check_in") throw new Error("Invalid check-in state.");
  if (baseOp.isFabHotels && baseOp.docsPending) {
    throw new Error(
      "FabHotels Policy: Guest ID document is mandatory for all FabHotels check-ins. Force Check-In is disabled even for Admin/Owner.",
    );
  }
  return {
    kind: "force_check_in",
    bookingId: baseOp.bookingId,
    label: baseOp.label,
    guest_name: baseOp.guest_name,
    items: baseOp.items,
    docsPending: baseOp.docsPending,
    isFabHotels: baseOp.isFabHotels,
    reason: reason?.trim() || "",
  };
}

export async function buildOverrideCheckoutPreview(
  bookingId: string,
  reason?: string | null,
): Promise<CopilotStayOp> {
  const { b, rows } = await base(bookingId);
  const propertyId = String(b.property_id || getActivePropertyIdSnapshot());
  const inHouse = rows.filter((r) => r.item_status === "Checked-In");
  if (!inHouse.length) throw new Error(`${b.guest_name} is not checked in.`);
  const nums = await roomNumbers(inHouse.map((r) => r.assigned_room_id).filter(Boolean), propertyId);
  const v = await validateCheckout(bookingId);
  const hard = v.blockers.find((x) => x.code !== "balance_due");
  const due = v.blockers.find((x) => x.code === "balance_due");
  return {
    kind: "override_checkout",
    bookingId,
    label: bookingLabel(b),
    guest_name: b.guest_name,
    itemIds: inHouse.map((r) => r.id),
    rooms: inHouse.map((r) => nums.get(r.assigned_room_id) ?? r.room_type),
    balance: due?.amount ?? 0,
    reason: reason?.trim() || "",
    hardBlocker: hard?.message ?? null,
  };
}

/** Executes through canonical engines; RLS and engine guards apply as the signed-in user. */
export async function executeStayOp(
  op: CopilotStayOp,
  opts: {
    collectedBy: string;
    rooms?: Record<string, string>;
    overrideDocs?: boolean;
    settleMode?: string;
    targetRoomId?: string;
    reason?: string;
    mode?: string;
    amount?: number;
    utr?: string;
    docType?: string;
    docNumber?: string;
    guestName?: string;
    address?: string;
    side?: "front" | "back";
    overrideReason?: string | null;
    bookingItemId?: string | null;
    roomNumber?: string | null;
    userEmail?: string | null;
    permittedModes?: ReadonlyArray<string>;
    extractOcr?: (input: { imageData: string }) => Promise<{
      extracted: Partial<ValidatedPaymentOcrResult>;
      raw_text?: string;
    }>;
    createFoodOrderFn?: (payload: any) => Promise<any>;
  },
  qc: QueryClient,
) {
  if (op.kind === "check_in") {
    if (opts.overrideDocs && op.isFabHotels) {
      throw new Error("FabHotels Policy: Guest ID document is mandatory for all FabHotels check-ins. Force Check-In is disabled.");
    }
    for (const it of op.items) {
      const roomId = it.roomId ?? opts.rooms?.[it.id];
      if (!roomId) throw new Error(`Pick a room for the ${it.room_type}.`);
      if (!it.roomId) await addAssignment(op.bookingId, roomId, { item_id: it.id });
      await checkInBookingItem(it.id, { allowOverride: !!opts.overrideDocs });
    }
  } else if (op.kind === "force_check_in") {
    if (op.isFabHotels && op.docsPending) {
      throw new Error("FabHotels Policy: Guest ID document is mandatory for all FabHotels check-ins. Force Check-In is disabled.");
    }
    const finalReason = (opts.reason ?? op.reason ?? "").trim();
    if (!finalReason) {
      throw new Error("A written reason is required for Force Check-In.");
    }
    for (const it of op.items) {
      const roomId = it.roomId ?? opts.rooms?.[it.id];
      if (!roomId) throw new Error(`Pick a room for the ${it.room_type}.`);
      if (!it.roomId) await addAssignment(op.bookingId, roomId, { item_id: it.id });
      await checkInBookingItem(it.id, { allowOverride: true });
    }
    await logActivity({
      page: "Copilot",
      action: "force_check_in",
      entity_type: "booking",
      entity_id: op.bookingId,
      entity_reference: op.label,
      summary: `Copilot Force Check-In without documents · ${finalReason}`,
      metadata: { reason: finalReason },
      source: "manual",
    }).catch(() => {});
    await logBookingActivity({
      booking_id: op.bookingId,
      action: "force_check_in" as any,
      notes: `Forced via Copilot: ${finalReason}`,
    }).catch(() => {});
  } else if (op.kind === "override_checkout") {
    if (op.hardBlocker) throw new Error(op.hardBlocker);
    const finalReason = (opts.reason ?? op.reason ?? "").trim();
    if (!finalReason) {
      throw new Error("A written reason is required for Balance-Due Checkout Override.");
    }
    for (const id of op.itemIds) {
      await checkOutBookingItem(id, { allowOverride: true, overrideReason: finalReason });
    }
    await logBookingActivity({
      booking_id: op.bookingId,
      action: "check_out",
      notes: `Copilot Override with balance due ₹${op.balance.toLocaleString("en-IN")}: ${finalReason}`,
      metadata: { override: true, balance_due: op.balance, reason: finalReason },
    }).catch(() => {});
  } else if (op.kind === "fabhotels_rate_update") {
    const existing = await getFabHotelsRates(op.propertyId);
    const newRule = {
      id: `fab-${Date.now()}`,
      start_date: op.start_date,
      end_date: op.end_date,
      room_type: op.room_type,
      single_rate_incl_gst: op.single_rate_incl_gst,
      double_rate_incl_gst: op.double_rate_incl_gst,
      notes: op.notes,
      active: true,
    };
    await setFabHotelsRates([...existing, newRule], op.propertyId);
    await logActivity({
      page: "Copilot",
      action: "fabhotels_rate_update",
      entity_type: "settings",
      entity_id: op.propertyId,
      summary: `Updated FabHotels tariff for ${op.room_type} (${op.start_date} → ${op.end_date}): Single ₹${op.single_rate_incl_gst}, Double ₹${op.double_rate_incl_gst}`,
      property_id: op.propertyId,
      source: "manual",
    }).catch(() => {});
    qc.invalidateQueries({ queryKey: ["fabhotels-rates"] });
  } else if (op.kind === "base_rate_update") {
    await upsertRoomRate(
      {
        room_type: op.room_type,
        default_rate: op.newDefault,
        weekday_rate: op.newWeekday,
        weekend_rate: op.newWeekend,
      },
      op.propertyId,
    );
    await logActivity({
      page: "Copilot",
      action: "base_rate_update",
      entity_type: "room_rates",
      entity_id: op.room_type,
      summary: `Updated ${op.room_type} base rates via Copilot (Default ₹${op.newDefault}${op.newWeekday ? `, Weekday ₹${op.newWeekday}` : ""}${op.newWeekend ? `, Weekend ₹${op.newWeekend}` : ""})`,
      property_id: op.propertyId,
      source: "manual",
    }).catch(() => {});
    qc.invalidateQueries({ queryKey: ["room-rates"] });
  } else if (op.kind === "date_rate_override") {
    await bulkApplyOverrides({
      property_id: op.propertyId,
      room_type: op.room_type,
      from: op.from_date,
      to: op.to_date,
      rate: op.rate,
      note: op.note ?? undefined,
    });
    await logActivity({
      page: "Copilot",
      action: "date_rate_override",
      entity_type: "rate_overrides",
      entity_id: op.room_type,
      summary: `Applied ₹${op.rate} rate override on ${op.room_type} (${op.from_date} → ${op.to_date})`,
      property_id: op.propertyId,
      source: "manual",
    }).catch(() => {});
    qc.invalidateQueries({ queryKey: ["rate-overrides"] });
  } else if (op.kind === "restore_booking") {
    await restoreBooking(op.bookingId);
    qc.invalidateQueries({ queryKey: ["bookings"] });
    qc.invalidateQueries({ queryKey: ["deleted-bookings"] });
  } else if (op.kind === "room_maintenance") {
    const finalReason = (opts.reason ?? op.reason ?? "").trim() || "Maintenance block";
    await blockRoom({
      room_id: op.roomId,
      start_date: op.start_date,
      end_date: op.end_date,
      reason: finalReason,
    });
    const todayYmd = ymd(new Date().toISOString());
    if (op.start_date <= todayYmd && todayYmd <= op.end_date) {
      await setRoomHousekeepingStatus({
        roomId: op.roomId,
        next: "out_of_service",
        reason: finalReason,
        actorName: opts.collectedBy,
      }).catch(() => {});
    }
    await logActivity({
      page: "Copilot",
      action: "room_maintenance",
      entity_type: "room",
      entity_id: op.roomId,
      entity_reference: op.roomNumber,
      summary: `Blocked Room ${op.roomNumber} (${op.start_date} → ${op.end_date}): ${finalReason}`,
      property_id: op.propertyId,
      source: "manual",
    }).catch(() => {});
    qc.invalidateQueries({ queryKey: ["room-maintenance"] });
    qc.invalidateQueries({ queryKey: ["rooms"] });
    qc.invalidateQueries({ queryKey: ["house-view"] });
  } else if (op.kind === "check_out") {
    if (op.balance > 0) {
      if (!opts.settleMode) throw new Error(`Balance ₹${op.balance} is due. Pick a payment mode to settle.`);
      const isSuperAdmin = isSuperAdminPaymentEmail(opts.userEmail);
      const isCashSettle = opts.settleMode.trim().toLowerCase() === "cash";
      if (!isSuperAdmin && opts.permittedModes) {
        const allowed = opts.permittedModes.some(
          (m) => m.trim().toLowerCase() === opts.settleMode!.trim().toLowerCase(),
        );
        if (!allowed) {
          throw new Error(formatCopilotDisallowedModeMessage(opts.settleMode, opts.permittedModes));
        }
      }
      if (!isCashSettle && !isSuperAdmin) {
        throw new Error(
          `Please attach a payment screenshot via Record Payment to settle ₹${op.balance.toLocaleString("en-IN")} via ${opts.settleMode} before checking out.`,
        );
      }
      const { data: bk } = await supabase.from("bookings").select("customer_id").eq("id", op.bookingId).maybeSingle();
      await createBookingPayment({
        booking_id: op.bookingId,
        customer_id: (bk as any)?.customer_id ?? null,
        amount: op.balance,
        payment_mode: opts.settleMode,
        collected_by: opts.collectedBy,
        notes: "Settled at checkout via Copilot",
        skip_screenshot_check: isCashSettle || isSuperAdmin,
      });
    }
    for (const id of op.itemIds) await checkOutBookingItem(id);
  } else if (op.kind === "payment") {
    const paymentAmount = opts.amount && opts.amount > 0 ? opts.amount : op.amount;
    const paymentMode = opts.mode || op.mode;
    const isCash = paymentMode.trim().toLowerCase() === "cash";
    const isSuperAdmin = isSuperAdminPaymentEmail(opts.userEmail);
    if (!isSuperAdmin && opts.permittedModes) {
      const allowed = opts.permittedModes.some(
        (m) => m.trim().toLowerCase() === paymentMode.trim().toLowerCase(),
      );
      if (!allowed) {
        throw new Error(formatCopilotDisallowedModeMessage(paymentMode, opts.permittedModes));
      }
    }

    let verification = op.ocrVerification ?? null;
    if (!verification && (opts.extractOcr || (!op.imageData && !isCash && !isSuperAdmin))) {
      verification = await verifyCopilotPaymentScreenshot({
        imageData: op.imageData ?? null,
        paymentMode,
        expectedAmount: paymentAmount,
        propertyId: op.propertyId ?? null,
        userEmail: opts.userEmail,
        extractOcr: opts.extractOcr,
      });
    }

    if (verification?.needsScreenshot) {
      throw new Error(verification.promptMessage || "Please attach the payment screenshot to record this payment.");
    }

    if (
      verification?.ocrData &&
      !isSuperAdmin &&
      typeof verification.ocrData.amount === "number" &&
      verification.ocrData.amount > 0 &&
      Math.abs(paymentAmount - verification.ocrData.amount) > 0.001
    ) {
      throw new Error(SCREENSHOT_AMOUNT_MISMATCH_ERROR);
    }

    let uploadedPath: string | null = null;
    if (op.imageData && (supabase as any)?.storage?.from) {
      try {
        const file = dataUrlToFile(op.imageData, "copilot-upi-receipt.jpg");
        const path = `${op.bookingId}/${crypto.randomUUID()}.jpg`;
        const up = await (supabase as any).storage
          .from("payment-screenshots")
          .upload(path, file, { cacheControl: "3600", upsert: false, contentType: file.type || "image/jpeg" });
        if (!up.error) uploadedPath = path;
      } catch {
        // Fallback below if storage upload is unavailable
      }
    }

    const payment = await createBookingPayment({
      booking_id: op.bookingId,
      customer_id: op.customer_id,
      property_id: op.propertyId ?? null,
      amount: paymentAmount,
      payment_mode: paymentMode,
      collected_by: opts.collectedBy,
      utr: (opts.utr ?? op.utr) || null,
      paid_to: verification?.ocrData?.merchant_name ?? null,
      notes: op.imageData ? "Recorded via Copilot with screenshot" : "Recorded via Copilot",
      ...(uploadedPath ? { ocr_image_path: uploadedPath } : {}),
      ...(verification?.ocrRawText ? { ocr_extracted_text: verification.ocrRawText } : {}),
      ...(verification?.ocrData ? { ocr_data: verification.ocrData } : {}),
      ...(verification ? {
        ocr_amount_unverified: verification.ocrAmountUnverified,
        ocr_payee_unverified: verification.ocrPayeeUnverified,
        ocr_extracted_payee: verification.ocrExtractedPayee,
      } : {}),
    });
    if (op.imageData && !uploadedPath && payment?.id) {
      const file = dataUrlToFile(op.imageData, "copilot-upi-receipt.jpg");
      await replacePaymentAttachment(payment.id, op.bookingId, file);
    }
  } else if (op.kind === "guest_id_doc") {
    if (!op.imageData) throw new Error("No document image attached.");
    const docType = (opts.docType || op.doc_type || "Aadhaar") as GuestDocType;
    const side = opts.side || op.side || "front";
    const guestName = (opts.guestName ?? op.guest_name ?? "").trim();
    const docNumber = (opts.docNumber ?? op.doc_number ?? "").trim();
    const address = (opts.address ?? op.address ?? "").trim();
    const notes = [
      guestName && `Name: ${guestName}`,
      docNumber && `ID: ${docNumber}`,
      address && `Address: ${address}`,
    ]
      .filter(Boolean)
      .join(" | ");
    const file = dataUrlToFile(op.imageData, `copilot-id-${side}.jpg`);
    await attachGuestDocumentSide({
      bookingId: op.bookingId,
      customerId: op.customer_id,
      docType,
      side,
      file,
      notes: notes || undefined,
      uploadedByName: opts.collectedBy || "Front Desk",
      source: "copilot",
      overrideReason: opts.overrideReason ?? null,
    });
    await logBookingActivity({
      booking_id: op.bookingId,
      action: "document_uploaded",
      notes: `${docType} (${side}) attached via Copilot by ${opts.collectedBy || "Front Desk"}`,
    }).catch(() => {});
  } else if (op.kind === "room_shift") {
    const destRoomId = opts.targetRoomId ?? op.toRoomId;
    if (!destRoomId) throw new Error("Pick a vacant destination room.");
    if (op.fromRoomId) {
      await moveBookingItemRoom({ itemId: op.itemId, newRoomId: destRoomId });
    } else {
      await addAssignment(op.bookingId, destRoomId, { item_id: op.itemId });
    }
  } else if (op.kind === "extend_stay") {
    await updateBookingStay({
      booking_id: op.bookingId,
      new_check_out: op.newCheckOut,
      source: "manual",
      page: "copilot",
    });
  } else if (op.kind === "folio_charge") {
    await createBookingCharge({
      booking_id: op.bookingId,
      category: op.category,
      other_description: op.description,
      quantity: 1,
      unit_price: op.amount,
      added_by: opts.collectedBy,
      notes: "Added via HEOS Copilot",
    });
  } else if (op.kind === "apply_discount") {
    if (
      (op.newTotal <= 0 || (op.newSubtotal > 0 && op.newDiscount >= op.newSubtotal)) &&
      !isSuperAdminPaymentEmail(opts.userEmail)
    ) {
      throw new Error("Only Super Admin can approve a 100% discount or ₹0 stay.");
    }
    await updateBooking(op.bookingId, {
      discount: op.newDiscount,
      amount: op.newTotal,
      subtotal: op.newSubtotal,
      taxes: op.newTaxes,
      total_override: null,
    });
    await logBookingActivity({
      booking_id: op.bookingId,
      action: "booking_updated",
      notes: `Discount updated via Copilot: ₹${op.oldDiscount} → ₹${op.newDiscount}`,
    }).catch(() => {});
  } else if (op.kind === "security_deposit_op") {
    const mode = opts.mode || op.mode || "Cash";
    const reason = opts.reason?.trim() || op.reason;
    if (op.action === "claim") {
      await claimSecurityDepositIncidentals({
        bookingId: op.bookingId,
        claimAmount: op.amount,
        description: reason,
        refundRemainder: op.heldAmount > op.amount,
        refundMode: mode,
        notes: `Processed via HEOS Copilot · ${reason}`,
      });
    } else {
      await refundSecurityDeposit({
        bookingId: op.bookingId,
        refundMode: mode,
        notes: reason,
      });
    }
  } else if (op.kind === "housekeeping_status") {
    await setRoomHousekeepingStatus({
      roomId: op.roomId,
      next: op.nextStatus,
      reason: "Updated via HEOS Copilot",
      actorName: opts.collectedBy,
    });
    qc.invalidateQueries({ queryKey: ["house-view"] });
    qc.invalidateQueries({ queryKey: ["rooms"] });
    return;
  } else if (op.kind === "cancel_booking") {
    await assertBookingCancellationAllowed();
    const reason = opts.reason?.trim() || op.reason;
    if (!op.isNoShow && reason) {
      await supabase.from("bookings" as any).update({ cancel_reason: reason } as any).eq("id", op.bookingId);
    }
    const targetStatus = op.isNoShow ? "No-Show" : "Cancelled";
    await setBookingStatus(op.bookingId, targetStatus as any);
    await logBookingActivity({
      booking_id: op.bookingId,
      action: op.isNoShow ? "no_show" : "cancelled",
      from_status: op.previousStatus,
      to_status: targetStatus,
      notes: reason ? `${reason} (via HEOS Copilot)` : "Processed via HEOS Copilot",
    }).catch(() => {});
  } else if (op.kind === "whatsapp_share") {
    let url = op.waUrl;
    if (op.shareType === "payment_link" && op.amount && op.amount > 0 && op.phoneDigits10.length === 10) {
      try {
        const res = await createPaymentLink({
          data: {
            amount: op.amount,
            guest_name: op.guest_name,
            phone: op.phoneDigits10,
            purpose: `Stay payment · ${op.label}`,
            expiry: "24h",
            property_id: op.propertyId,
          },
        });
        if (res?.short_url) {
          const text = `${op.messagePreview}\n\nRazorpay Payment Link: ${res.short_url}`;
          url = `https://wa.me/91${op.phoneDigits10}?text=${encodeURIComponent(text)}`;
        }
      } catch {
        // Fallback to guest portal payment link if Razorpay keys aren't configured
      }
    }
    if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener");
    }
    return;
  } else if (op.kind === "food_order") {
    const guestPhone = (op.phone || "").trim();
    if (guestPhone.replace(/\D/g, "").length < 8) {
      throw new Error("Guest mobile number is required on the booking before placing a food order.");
    }
    const chosenRoom = (opts.roomNumber ?? op.room_number ?? "").trim() || null;
    const chosenItemId = opts.bookingItemId !== undefined ? opts.bookingItemId : (op.bookingItemId ?? null);
    const payload = {
      property_id: op.propertyId,
      guest_name: op.guest_name,
      phone: guestPhone,
      room_number: chosenRoom,
      booking_reference: op.bookingReference || null,
      booking_item_id: chosenItemId,
      notes: op.notes ?? null,
      source: "copilot" as const,
      items: op.items.map((it) => ({
        menu_item_id: it.menuItemId,
        quantity: it.quantity,
        notes: it.notes?.trim() || null,
      })),
    };
    const submitFn = opts.createFoodOrderFn
      ? opts.createFoodOrderFn
      : async (d: any) => {
          const { createPublicFoodOrderFn } = await import("@/lib/food-ordering.functions");
          return createPublicFoodOrderFn({ data: d } as any);
        };
    const res = await submitFn(payload);
    let kitchens: KitchenRow[] = [];
    try {
      kitchens = await listKitchens(op.propertyId);
    } catch {
      kitchens = [];
    }
    qc.invalidateQueries({ queryKey: ["food-orders"] });
    qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
    qc.invalidateQueries({ queryKey: ["booking-charges", op.bookingId] });
    if (op.bookingId) {
      await refreshAfterBookingMutation(qc, op.bookingId);
    }
    qc.invalidateQueries();
    return {
      foodOrderResult: {
        order: res?.order ?? null,
        kots: (res?.kots ?? []) as Array<{ id: string; kitchen_id: string; kot_reference: string; order_reference: string }>,
        kitchens,
      },
    };
  }

  if (op.bookingId) {
    await refreshAfterBookingMutation(qc, op.bookingId);
  }
  qc.invalidateQueries();
  return undefined;
}
