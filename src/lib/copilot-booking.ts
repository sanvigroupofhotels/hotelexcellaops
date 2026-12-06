/**
 * Copilot booking preview + creation. Reuses the canonical engines only:
 * rates (resolveAverageRate), inventory (getRoomTypeAvailability), guest
 * allocation, pricing (computePricing) and creation (submitNewBooking).
 */
import type { CopilotDraft } from "@/lib/copilot.functions";
import { listRoomRates, listRateOverrides } from "@/lib/rates-api";
import { resolveAverageRate } from "@/lib/rates";
import { getRoomTypeAvailability, maxSelectableRooms } from "@/lib/room-inventory";
import { allocateGuestsToLines } from "@/lib/guest-allocation";
import { computePricing, DEFAULT_TAX_RATE } from "@/lib/pricing";
import { submitNewBooking } from "@/lib/booking-create";
import { getPaymentSettings, DEFAULT_PAYMENT_SETTINGS, getPropertyTaxRate } from "@/lib/app-settings-api";
import { getActivePropertyIdSnapshot } from "@/context/property-context";
import type { LineItem } from "@/components/line-items-editor";
import { checkBookingDuplicates, type DuplicateBookingMatch } from "@/lib/booking-duplicates-api";
import { billableStayDays, DAY_USE_DEPARTURE_TIME, isDayUse, stayTimeISO } from "@/lib/day-use";

export type CopilotPreview = {
  draft: Required<{ [K in keyof CopilotDraft]: NonNullable<CopilotDraft[K]> }>;
  rate: number;
  nights: number;
  available: number;
  total: number;
  subtotal: number;
  taxes: number;
  taxRate: number;
  discount: number;
  items: LineItem[];
  /** Staff-agreed total (all rooms × nights); null = rack rate. */
  totalOverride: number | null;
  taxesIncluded: boolean;
  /** Active bookings for the same phone on overlapping nights (advisory). */
  duplicates: DuplicateBookingMatch[];
};

export async function buildCopilotPreview(d: CopilotDraft): Promise<CopilotPreview> {
  if (!d.guest_name || !d.phone || !d.check_in || !d.check_out || d.check_out < d.check_in) throw new Error("Guest contact and valid stay dates are required.");
  const draft = {
    guest_name: d.guest_name, phone: d.phone, check_in: d.check_in, check_out: d.check_out,
    adults: Math.max(1, d.adults ?? 2), children: Math.max(0, d.children ?? 0),
    room_type: d.room_type ?? "Oak Room", rooms: Math.max(1, d.rooms ?? 1),
    agreed_rate: d.agreed_rate ?? 0, gst_included: !!d.gst_included,
    expected_arrival_time: d.expected_arrival_time ?? "",
    expected_departure_time: d.expected_departure_time ?? (isDayUse(d.check_in, d.check_out) ? DAY_USE_DEPARTURE_TIME : ""),
  } as CopilotPreview["draft"];
  if (isDayUse(draft.check_in, draft.check_out) && draft.expected_arrival_time && draft.expected_departure_time <= draft.expected_arrival_time) throw new Error("Day-use departure must be after arrival.");
  const propertyId = getActivePropertyIdSnapshot();
  const [rates, overrides, avail, duplicates, taxInfo] = await Promise.all([
    listRoomRates(propertyId),
    listRateOverrides({ from: draft.check_in, to: draft.check_out, propertyId }),
    getRoomTypeAvailability({ check_in: draft.check_in, check_out: draft.check_out, property_id: propertyId }),
    checkBookingDuplicates({ phone: draft.phone, checkIn: draft.check_in, checkOut: draft.check_out }).catch(() => []),
    getPropertyTaxRate(propertyId).catch(() => ({ percent: DEFAULT_TAX_RATE * 100, rate: DEFAULT_TAX_RATE })),
  ]);
  const rate = resolveAverageRate(draft.room_type, draft.check_in, draft.check_out, rates, overrides) ?? 0;
  if (!rate) throw new Error(`No inventory rate configured for ${draft.room_type}`);
  const inv = maxSelectableRooms(avail, draft.room_type, 0);
  const base: LineItem = {
    room_type: draft.room_type, rooms: draft.rooms, adults: 0, children: 0,
    check_in: draft.check_in, check_out: draft.check_out,
    breakfast_included: false, extra_bed: 0, rate,
    early_check_in: false, early_check_in_slot: null,
    late_check_out: false, late_check_out_slot: null,
    pet_size: "none", extra_adults: 0, drivers: 0,
  } as LineItem;
  const items = allocateGuestsToLines([base], { adults: draft.adults, children: draft.children });
  const nights = billableStayDays(draft.check_in, draft.check_out);
  const totalOverride = draft.agreed_rate > 0 ? draft.agreed_rate * nights * draft.rooms : null;
  // Inventory rates and agreed prices are GST-inclusive; the difference shows as discount.
  const taxesIncluded = true;
  const p = computePricing(items, 0, taxInfo.rate, { totalOverride, taxesIncluded });
  return { duplicates, totalOverride, taxesIncluded, draft, rate, nights, available: inv.available, total: p.total, subtotal: p.subtotal, taxes: p.taxes, taxRate: p.taxRate, discount: p.discount ?? 0, items };
}

export async function createCopilotBooking(pv: CopilotPreview) {
  if (pv.available < pv.draft.rooms) throw new Error(`Only ${pv.available} ${pv.draft.room_type} available`);
  const propertyId = getActivePropertyIdSnapshot();
  const s = await getPaymentSettings(propertyId).catch(() => DEFAULT_PAYMENT_SETTINGS);
  const d = pv.draft;
  const { booking } = await submitNewBooking({
    linkedCustomerId: null,
    forceNew: false,
    booking: {
      source_quote_id: null, guest_name: d.guest_name.trim(), phone: `+91${d.phone}`, email: null,
      check_in: d.check_in, check_out: d.check_out, adults: d.adults, children: d.children,
      expected_arrival_at: d.expected_arrival_time ? stayTimeISO(d.check_in, d.expected_arrival_time) : null,
      expected_departure_at: d.expected_departure_time ? stayTimeISO(d.check_out, d.expected_departure_time) : null,
      guests: d.adults + d.children, room_details: `${d.room_type.replace(" Room", "")} × ${d.rooms}`, room_id: null,
      amount: pv.total, subtotal: pv.subtotal, taxes: pv.taxes, tax_rate: pv.taxRate, discount: pv.discount,
      notes: null, internal_notes: "Created via HEOS Copilot", payment_status: "None", lead_source: "Direct",
      total_override: pv.totalOverride ?? null, taxes_included: pv.taxesIncluded ?? false,
      allow_full_payment: s.allow_full_payment, allow_part_payment: s.allow_part_payment,
      allow_pay_at_hotel: s.allow_pay_at_hotel, part_payment_type: "percent", part_payment_value: s.default_part_percent,
    },
    items: pv.items,
  });
  return booking;
}
