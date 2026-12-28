import type { BookingRow } from "@/lib/bookings-api";
import { computePricing, formatGuestParty } from "@/lib/pricing";
import { getOpsTimeLabels } from "@/lib/check-times";
import { dayUseTimeLabel, isDayUse } from "@/lib/day-use";
import {
  DEFAULT_PROPERTY_ID,
  getGuestPortalUrl,
  getPropertyDisplayName,
  normalizePropertyId,
} from "@/lib/property-domain";
import { buildPropertyReviewTagUrl } from "@/lib/review-assistant-core";

export interface MessagePropertyContext {
  id?: string | null;
  name?: string | null;
  roomNumber?: string | null;
}

function resolveHotelName(b: BookingRow, property?: MessagePropertyContext | null): string {
  const explicit = property?.name?.trim();
  if (explicit) return explicit;
  return getPropertyDisplayName(property?.id ?? b.property_id);
}

function isOriginalProperty(b: BookingRow, property?: MessagePropertyContext | null): boolean {
  const id = (property?.id ?? b.property_id ?? DEFAULT_PROPERTY_ID).trim() || DEFAULT_PROPERTY_ID;
  return id === DEFAULT_PROPERTY_ID;
}

const fmtDate = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
const inr = (n: number) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

function roomSummary(b: BookingRow) {
  return b.room_details && b.room_details.trim() ? b.room_details : formatGuestParty(b);
}

export function confirmationMessage(b: BookingRow, items?: any[], property?: MessagePropertyContext | null) {
  const hotelName = resolveHotelName(b, property);
  const original = isOriginalProperty(b, property);
  const t = getOpsTimeLabels();
  const stayLines: string[] = [];
  if (items && items.length > 0) {
    stayLines.push(`🏨 Stay Details (${items.length} Room${items.length === 1 ? "" : "s"} / Segment${items.length === 1 ? "" : "s"})`);
    stayLines.push(``);
    items.forEach((it: any, i: number) => {
      const occ = `${formatGuestParty(it)}${it.extra_bed ? ` · ${it.extra_bed} Extra Bed` : ""}`;
      stayLines.push(`Room ${i + 1}`);
      stayLines.push(`• Room Type: ${it.room_type}`);
      stayLines.push(`• Guests: ${occ}`);
      const dayUse = isDayUse(it.check_in, it.check_out);
      stayLines.push(`• Check-in: ${fmtDate(it.check_in)} | ${dayUse ? dayUseTimeLabel(b.expected_arrival_at) : t.checkIn}`);
      stayLines.push(`• Check-out: ${fmtDate(it.check_out)} | ${dayUse ? dayUseTimeLabel(b.expected_departure_at) : t.checkOut}`);
      stayLines.push(dayUse ? `• Day-Use / Transit` : `• Nights: ${it.nights}`);
      if (it.breakfast_included) stayLines.push(`• Breakfast: Included`);
      stayLines.push(`• Subtotal: ${inr(Number(it.subtotal))}`);
      stayLines.push(``);
    });
  } else {
    stayLines.push(`🏨 Stay Details`);
    const dayUse = isDayUse(b.check_in, b.check_out);
    stayLines.push(`• Check-in: ${fmtDate(b.check_in)} | ${dayUse ? dayUseTimeLabel(b.expected_arrival_at) : t.checkIn}`);
    stayLines.push(`• Check-out: ${fmtDate(b.check_out)} | ${dayUse ? dayUseTimeLabel(b.expected_departure_at) : t.checkOut}`);
    if (dayUse) stayLines.push(`• Day-Use / Transit`);
    stayLines.push(`• Guests: ${formatGuestParty(b)}`);
    stayLines.push(`• Room(s): ${roomSummary(b)}`);
    stayLines.push(``);
  }

  // Pricing breakdown — same model as Quotes / Invoices / Guest Portal.
  // Itemise extras (Early CI / Late CO / Pet / Extra Adults / Drivers) via computePricing.
  const discount = Number(b.discount || 0);
  const taxRate = Number((b as any).tax_rate ?? 0.05);
  const taxesIncluded = !!(b as any).taxes_included;
  const overrideTotal = (b as any).total_override ?? null;
  let pricing: any = null;
  try {
    pricing = items && items.length > 0
      ? computePricing(items as any, discount, taxRate, { totalOverride: overrideTotal, taxesIncluded })
      : null;
  } catch { pricing = null; }

  const subtotal = Number((b as any).subtotal || 0);
  const taxes = Number((b as any).taxes || 0);
  const total = Number(b.amount || 0);
  const paid = Number(b.advance_paid || 0);
  const balance = Math.max(0, total - paid);

  const showBreakdown = subtotal > 0 || taxes > 0;
  const pricingLines = showBreakdown
    ? [
        `💰 Pricing Breakdown`,
        `• Room Charges: ${inr(pricing?.mainStayCharges ?? (subtotal + discount))}`,
        ...((pricing?.additionalLineItems ?? []).length > 0
          ? [`• Additional Stay Charges:`, ...pricing.additionalLineItems.map((li: any) => `   – ${li.label}: ${inr(li.value)}`)]
          : []),
        ...(discount > 0 || (pricing?.discount ?? 0) > 0 ? [`• Discount: -${inr(Math.max(discount, pricing?.discount ?? 0))}`] : []),
        `• Taxable Amount: ${inr(subtotal)}`,
        `• Taxes${taxRate > 0 ? ` (${Math.round(taxRate * 100)}%)` : ""}: ${inr(taxes)}`,
        `• Final Booking Amount: ${inr(total)}`,
      ]
    : [
        `💰 Booking Amount`,
        `• Total Amount: ${inr(total)}`,
      ];

  const infoUrl = original
    ? `https://hotelexcella.in/guest`
    : getGuestPortalUrl(property?.id ?? b.property_id, b.booking_reference);

  return [
    `Greetings from ${hotelName} ✨`,
    ``,
    `Dear ${b.guest_name},`,
    ``,
    `Your booking is confirmed.`,
    ``,
    `📌 Booking Ref: ${b.booking_reference}`,
    ``,
    ...stayLines,
    ...pricingLines,
    ``,
    `📊 Payment Summary`,
    `• Total Booking Amount: ${inr(total)}`,
    `• Amount Paid: ${inr(paid)}`,
    `• Balance Due: ${inr(balance)}`,
    ``,
    `Property Information:`,
    infoUrl,
    ``,
    `Regards,`,
    hotelName,
  ].join("\n");
}

export function paymentReminderMessage(b: BookingRow, pendingAmount?: number, property?: MessagePropertyContext | null) {
  const hotelName = resolveHotelName(b, property);
  const amt = pendingAmount ?? Number(b.amount);
  return [
    `Greetings from ${hotelName} ✨`,
    ``,
    `Dear ${b.guest_name},`,
    ``,
    `This is a friendly reminder regarding your upcoming reservation.`,
    ``,
    `📌 Booking Ref: ${b.booking_reference}`,
    ``,
    `🏨 Stay Dates`,
    `${fmtDate(b.check_in)} to ${fmtDate(b.check_out)}`,
    ``,
    `💰 Pending Amount`,
    `${inr(amt)}`,
    ``,
    `We request you to complete the payment at your earliest convenience.`,
    ``,
    `If payment has already been made, please ignore this message.`,
    ``,
    `Warm Regards,`,
    `${hotelName} Reservations Team`,
  ].join("\n");
}

export function checkInWelcomeMessage(b: BookingRow, property?: MessagePropertyContext | null) {
  const hotelName = resolveHotelName(b, property);
  const original = isOriginalProperty(b, property);
  if (!original) {
    return [
      `Welcome to ${hotelName}.`,
      ``,
      `For Information & Assistance:`,
      getGuestPortalUrl(property?.id ?? b.property_id, b.booking_reference),
      ``,
      `Breakfast & Room Service:`,
      `Please contact Reception`,
      ``,
      `We wish you a pleasant and comfortable stay.`,
    ].join("\n");
  }
  return [
    `Welcome to ${hotelName}.`,
    ``,
    `For Information & Assistance:`,
    `https://hotelexcella.in/guest`,
    ``,
    `For Lunch / Dinner:`,
    `https://hotelexcella.in/orderfood`,
    ``,
    `Breakfast:`,
    `Please contact Reception`,
    ``,
    `We wish you a pleasant and comfortable stay.`,
  ].join("\n");
}

export function checkOutThankYouMessage(b: BookingRow, property?: MessagePropertyContext | null) {
  const hotelName = resolveHotelName(b, property);
  const propertyId = normalizePropertyId(property?.id ?? b.property_id);
  const room = property?.roomNumber?.trim() || (b as any).room_number || null;
  const reviewLink = buildPropertyReviewTagUrl(propertyId, {
    room,
  });
  return [
    `Dear ${b.guest_name},`,
    ``,
    `If you enjoyed your stay, we would greatly appreciate your review:`,
    ``,
    reviewLink,
    ``,
    `We look forward to hosting you again.`,
    ``,
    `Warm Regards,`,
    hotelName,
  ].join("\n");
}

/**
 * Shared payment / booking portal link message. Used by both Booking Detail
 * ("Share Payment Link") and House View ("Payment Link"). Any change to the
 * copy must happen here — do not duplicate this template at call sites.
 */
export function paymentLinkMessage(b: BookingRow, portalUrl: string, property?: MessagePropertyContext | null) {
  const hotelName = resolveHotelName(b, property);
  const guestName = (b.guest_name || "").trim() || "Guest";
  return [
    `Dear ${guestName},`,
    ``,
    `Thank you for choosing ${hotelName}.`,
    ``,
    `Below is your booking information:`,
    ``,
    portalUrl,
    ``,
    `Booking Ref: ${b.booking_reference}`,
    ``,
    `Using this portal you can:`,
    `• View Booking & Stay Details`,
    `• Update Guest Details & Expected Arrival / Departure Time`,
    `• Make Payments`,
    `• Upload & Manage ID Documents`,
    `• View / Download Invoice`,
    `• Access In-House Services after Check-In:`,
    `   – Order Food`,
    `   – Raise Complaints`,
    `   – Submit a Review`,
    ``,
    `Warm Regards,`,
    hotelName,
  ].join("\n");
}

import { phoneToWaDigits } from "@/lib/phone";

export function bookingWhatsAppLink(b: BookingRow, text: string) {
  const phone = phoneToWaDigits(b.phone);
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}
