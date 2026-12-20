/**
 * Shared invoice document engine.
 *
 * ONE model powers every invoice surface in HEOS:
 *   - the on-screen Invoice / Proforma modal (`invoice-dialog.tsx`)
 *   - the downloaded A4 PDF (`invoice-pdf.ts`)
 *   - the printed copy (prints the same generated PDF)
 *   - the Guest Portal (same dialog, same model)
 *
 * Proforma vs Final Invoice is a *flag on this model*, never a second
 * implementation: the only differences are the document title, the issue/date
 * metadata and the footer/terms wording.
 *
 * Financial model stays booking-level (the whole booking is one invoice), while
 * room lines and room-specific charges keep their Booking Item attribution.
 */
import type { BookingRow } from "@/lib/bookings-api";
import type { BookingItemRow } from "@/lib/booking-items-api";
import { rowToLineItem } from "@/lib/booking-items-api";
import type { BookingPaymentRow } from "@/lib/booking-payments-api";
import type { BookingChargeRow } from "@/lib/booking-charges-api";
import { computePricing, discountPercentage, aggregateGuests } from "@/lib/pricing";
import { resolvePropertyBranding, type BrandingSettings, type HotelIdentity } from "@/lib/branding";
import type { InvoiceBilling } from "@/lib/invoice-billing";

export const ACCOMMODATION_SAC = "996311";
export const FOOD_SAC = "996331";
export const invoiceMoney = (n: number) => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const roundMoney = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const small = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function integerWords(n: number): string {
  if (n < 20) return small[n] ?? "Zero";
  if (n < 100) return [tens[Math.floor(n / 10)], n % 10 ? integerWords(n % 10) : ""].filter(Boolean).join(" ");
  for (const [size, name] of [[10000000, "Crore"], [100000, "Lakh"], [1000, "Thousand"], [100, "Hundred"]] as const) {
    if (n >= size) return `${integerWords(Math.floor(n / size))} ${name}${n % size ? ` ${size === 100 ? "and " : ""}${integerWords(n % size)}` : ""}`;
  }
  return "Zero";
}
export function numberToWordsINR(amount: number): string {
  const paise = Math.round(Math.abs(amount) * 100);
  return `Indian Rupee ${integerWords(Math.floor(paise / 100))}${paise % 100 ? ` and ${integerWords(paise % 100)} Paise` : ""} Only`;
}

/** Accommodation place of supply is the hotel, not the guest's GST state. */
export function splitInvoiceGst(taxes: number, rate: number) {
  const cgst = roundMoney(taxes / 2);
  return [
    { label: "CGST", rate: rate * 50, amount: cgst },
    { label: "SGST", rate: rate * 50, amount: roundMoney(taxes - cgst) },
  ];
}

export interface InvoiceRoomLine {
  /** e.g. "Maple Room" */
  label: string;
  /** number of rooms represented by this line */
  qty: number;
  nights: number;
  rate: number;
  amount: number;
  /** Occupant / assigned-room hints, comma joined (kept compact). */
  detail: string;
  /** Booking item ids folded into this line — attribution is preserved. */
  itemIds: string[];
  checkIn: string;
  checkOut: string;
  roomNumbers: string[];
}

export interface InvoiceChargeLine {
  label: string;
  /** System-calculated amount before a Reception override (audit trail). */
  standardAmount?: number;
  /** Negotiated reduction = standardAmount − amount. */
  discount?: number;
  /** Room attribution ("Maple Room 2") or "" for booking-level charges. */
  room: string;
  qty: number;
  amount: number;
  itemId: string | null;
  sacCode?: string;
  taxRate?: number;
  taxableAmount?: number;
  taxAmount?: number;
}

export interface InvoicePaymentLine {
  date: string;
  mode: string;
  amount: number;
}

export interface InvoiceDocModel {
  kind: "TAX INVOICE" | "PROFORMA INVOICE";
  isFinal: boolean;
  /** Invoice number — booking reference based, stable per booking. */
  number: string;
  /** ISO date the document was issued. */
  issuedAt: string;
  hotel: HotelIdentity;
  guest: { name: string; phone: string | null; email: string | null; company: string | null; gstin: string | null; address: string | null };
  taxLines: { label: string; rate: number; amount: number }[];
  amountInWords: string;
  tableLines: InvoiceTableLine[];
  stay: {
    checkIn: string;
    checkOut: string;
    nights: number;
    totalRooms: number;
    adults: number;
    children: number;
    checkInTime?: string;
    checkOutTime?: string;
  };
  roomLines: InvoiceRoomLine[];
  extraLines: { label: string; value: number }[];
  chargeLines: InvoiceChargeLine[];
  totals: {
    itemsTotal: number;
    chargesTotal: number;
    subtotal: number;
    discount: number;
    discountPercent: number;
    taxable: number;
    taxRate: number;
    taxes: number;
    total: number;
    paid: number;
    /** Signed: negative means the guest overpaid (Guest Credit). */
    balance: number;
    isCredit: boolean;
  };
  payments: InvoicePaymentLine[];
  paymentsTotal: number;
  footer: string;
  signature: { url: string | null; designation: string };
}

export interface BuildInvoiceInput {
  booking: BookingRow;
  items?: BookingItemRow[];
  payments?: BookingPaymentRow[];
  charges?: BookingChargeRow[];
  branding?: Partial<{ [K in keyof BrandingSettings]: BrandingSettings[K] | null }> | null;
  billing?: InvoiceBilling | null;
  /** Property invoice prefix (e.g. "INV-" or "INV-TSI-"). */
  invoicePrefix?: string | null;
  /** Property booking reference prefix (e.g. "HEXB-" or "TSIB-"). */
  bookingPrefix?: string | null;
  checkInTime?: string;
  checkOutTime?: string;
  /** Optional map of booking_item id → room number label, for charge attribution. */
  roomLabels?: Record<string, string>;
  /** Override issue timestamp (tests). */
  now?: Date;
}

/**
 * Format stable booking-reference-based invoice/proforma numbers per property.
 * - Default (`INV-` or omitted): `INV-HEXB-ABC123` / `PI-HEXB-ABC123` (or `INV-TSIB-...`).
 * - Property-specific prefix (e.g. `INV-TSI-`): strips duplicate booking prefix (`TSIB-`)
 *   so Sunrise Inn invoices render cleanly as `INV-TSI-ABC123` / `PI-TSI-ABC123`.
 */
export function formatInvoiceNumber(
  bookingReference: string,
  isFinal: boolean,
  invoicePrefix?: string | null,
  bookingPrefix?: string | null,
): string {
  const ref = String(bookingReference || "").trim();
  const invPrefix = (invoicePrefix ?? "").trim();
  if (!invPrefix || invPrefix === "INV-") {
    return isFinal ? `INV-${ref}` : `PI-${ref}`;
  }
  const bkPrefix = (bookingPrefix ?? "").trim();
  let suffix = ref;
  if (bkPrefix && ref.startsWith(bkPrefix)) {
    suffix = ref.slice(bkPrefix.length);
  } else if (invPrefix.startsWith("INV-TSI-") && ref.startsWith("TSIB-")) {
    suffix = ref.slice("TSIB-".length);
  }
  if (isFinal) {
    return `${invPrefix}${suffix}`;
  }
  const proformaPrefix = invPrefix.startsWith("INV-")
    ? `PI-${invPrefix.slice("INV-".length)}`
    : `PI-${invPrefix}`;
  return `${proformaPrefix}${suffix}`;
}

export interface InvoiceTableLine {
  description: string; sac: string; checkIn: string; checkOut: string;
  rooms: string; qty: number; unit: string; rate: number; amount: number;
}

const num = (v: unknown) => Number(v) || 0;

function itemRoomLabel(it: BookingItemRow, roomLabels?: Record<string, string>) {
  const room = roomLabels?.[it.id];
  return room ? `${it.room_type} ${room}` : it.room_type;
}

/**
 * Collapse booking items into compact invoice room lines.
 * Identical room type / rate / dates fold into a single "3 × Maple Room" line
 * so a 12-room group booking still prints as a handful of rows.
 */
export function buildRoomLines(
  items: BookingItemRow[],
  roomLabels?: Record<string, string>,
): InvoiceRoomLine[] {
  const groups = new Map<string, InvoiceRoomLine>();
  for (const it of items) {
    if (it.item_status === "Removed" || it.item_status === "Cancelled") continue;
    const nights = num(it.nights) || 1;
    const rate = num(it.rate);
    const key = `${it.room_type}|${rate}|${it.check_in}|${it.check_out}`;
    const qty = Math.max(1, num(it.rooms) || 1);
    const detailBits = [it.primary_occupant_name, roomLabels?.[it.id]].filter(Boolean) as string[];
    const existing = groups.get(key);
    if (existing) {
      existing.qty += qty;
      existing.amount += rate * nights * qty;
      existing.itemIds.push(it.id);
      if (roomLabels?.[it.id]) existing.roomNumbers.push(roomLabels[it.id]);
      if (detailBits.length) existing.detail = [existing.detail, detailBits.join(" ")].filter(Boolean).join(", ");
    } else {
      groups.set(key, {
        label: it.room_type,
        qty,
        nights,
        rate,
        amount: rate * nights * qty,
        detail: detailBits.join(" "),
        itemIds: [it.id],
        checkIn: it.check_in,
        checkOut: it.check_out,
        roomNumbers: roomLabels?.[it.id] ? [roomLabels[it.id]] : [],
      });
    }
  }
  return [...groups.values()];
}

/** Booking charges as invoice lines, keeping per-room (booking item) attribution. */
export function buildChargeLines(
  charges: BookingChargeRow[],
  items: BookingItemRow[],
  roomLabels?: Record<string, string>,
): InvoiceChargeLine[] {
  const byItem = new Map(items.map((i) => [i.id, i]));
  return charges.map((c) => {
    const it = c.item_id ? byItem.get(c.item_id) : undefined;
    const isFood = c.category === "Food" || c.category === "Food Order";
    const baseLabel =
      (c.category === "Other" || isFood) && c.other_description
        ? `${c.category} · ${c.other_description}`
        : c.category;
    // Negotiated Early/Late services print the existing discount pattern:
    // Standard → Discount → Net, on the same line (presentation only).
    const qty = num(c.quantity) || 1;
    const amount = num(c.amount);
    const standardAmount = c.price_overridden
      ? Number((num(c.standard_unit_price) * qty).toFixed(2))
      : amount;
    const discount = Math.max(0, Number((standardAmount - amount).toFixed(2)));
    const rawRate = num((c as any).tax_rate);
    const taxRate = rawRate > 1 ? rawRate / 100 : rawRate;
    const taxAmount = roundMoney(num((c as any).tax_amount));
    const sacCode = String((c as any).sac_code || (isFood ? FOOD_SAC : "")).trim();
    const taxableAmount =
      taxAmount > 0
        ? (c as any).taxable_amount != null
          ? roundMoney(num((c as any).taxable_amount))
          : roundMoney(Math.max(0, amount - taxAmount))
        : amount;
    return {
      label: discount > 0 ? `${baseLabel} (Negotiated)` : baseLabel,
      ...(discount > 0 ? { standardAmount, discount } : {}),
      room: it ? itemRoomLabel(it, roomLabels) : "",
      qty,
      amount,
      itemId: c.item_id ?? null,
      sacCode,
      taxRate,
      taxableAmount,
      taxAmount,
    };
  });
}

/**
 * Canonical invoice/proforma document model. Every number here comes from the
 * shared pricing engine so the document always matches Booking Detail.
 */
export function buildInvoiceDocument(input: BuildInvoiceInput): InvoiceDocModel {
  const { booking, items = [], payments = [], charges = [], branding, roomLabels, billing } = input;
  const identity = resolvePropertyBranding((booking as any).property_id, branding);
  const isFinal = ["Checked-Out", "Stay Completed"].includes(booking.status as string);
  const discount = num((booking as any).discount);
  const taxRate = num((booking as any).tax_rate);

  let pricing: ReturnType<typeof computePricing> | null = null;
  if (items.length) {
    try {
      pricing = computePricing(items.filter((i) => i.item_status !== "Removed" && i.item_status !== "Cancelled").map(rowToLineItem), discount, taxRate, {
        totalOverride: (booking as any).total_override ?? null,
        taxesIncluded: !!(booking as any).taxes_included,
      });
    } catch { pricing = null; }
  }

  const bookingAmount = num(booking.amount);
  const chargesTotal = charges.reduce((s, c) => s + num(c.amount), 0);
  const total = bookingAmount + chargesTotal;
  const paid = num(booking.advance_paid);
  const isClosedOrDeleted =
    Boolean((booking as any).deleted_at) ||
    booking.status === "Cancelled" ||
    booking.status === "No-Show";
  const balance = isClosedOrDeleted ? 0 : total - paid;
  const chargeLines = buildChargeLines(charges, items, roomLabels);
  const chargeTaxes = roundMoney(chargeLines.reduce((s, c) => s + (c.taxAmount ?? 0), 0));
  const chargesNetTotal = roundMoney(
    chargeLines.reduce((s, c) => s + ((c.taxAmount ?? 0) > 0 ? (c.taxableAmount ?? c.amount) : c.amount), 0),
  );
  const itemsTotal = pricing?.itemsTotal ?? Math.max(0, bookingAmount + discount - num((booking as any).taxes));
  const stayTaxes = pricing?.taxes ?? num((booking as any).taxes);
  const taxes = roundMoney(stayTaxes + chargeTaxes);
  // Authoritative discount = whatever the shared pricing engine resolved. This
  // covers the manual discount field AND an implicit discount derived from a
  // negotiated total override (override < computed items total). Never inferred
  // here — the PDF/document layer is presentation only.
  const effectiveDiscount = pricing ? pricing.discount : discount;
  // Taxable uses net-of-GST charge totals so Taxable + Tax = Total cleanly
  // without folding 5% Food GST (SAC 996331) into room taxable value.
  const taxable = roundMoney(bookingAmount - stayTaxes + chargesNetTotal);


  const roomLines = buildRoomLines(items, roomLabels);
  // When there are no booking items (legacy bookings) fall back to a single
  // summary stay line so the document is never empty.
  if (!roomLines.length) {
    roomLines.push({
      label: booking.room_details || "Accommodation",
      qty: 1,
      nights: num(booking.nights) || 1,
      rate: itemsTotal / (num(booking.nights) || 1),
      amount: itemsTotal,
      detail: "",
      itemIds: [],
      checkIn: booking.check_in,
      checkOut: booking.check_out,
      roomNumbers: [],
    });
  }

  const extraLines = (pricing?.additionalLineItems ?? []).map((x) => ({
    label: (x.discount ?? 0) > 0
      ? `${x.label} · Negotiated (Std INR ${invoiceMoney(x.standardValue ?? x.value)}, Disc INR ${invoiceMoney(x.discount ?? 0)})`
      : x.label,
    value: x.value, quantity: x.quantity, unit: x.unit,
  }));
  const netFactor = booking.taxes_included ? 1 / (1 + taxRate) : 1;
  const netDiscount = roundMoney(effectiveDiscount * netFactor);
  const tableLines: InvoiceTableLine[] = roomLines.map((r) => {
    const baseDescription = r.qty > 1 ? `${r.qty} × ${r.label}` : r.label;
    const assignedRooms = [...new Set(r.roomNumbers)].filter(Boolean);
    const roomsDisplay = assignedRooms.length > 0
      ? assignedRooms.join(", ")
      : `${r.qty} ${r.qty === 1 ? "Room" : "Rooms"}`;
    return {
      description: `${baseDescription}${r.detail ? ` · ${r.detail}` : ""}`,
      sac: ACCOMMODATION_SAC,
      checkIn: r.checkIn,
      checkOut: r.checkOut,
      rooms: roomsDisplay,
      qty: r.qty * r.nights,
      unit: "Room-days",
      rate: roundMoney(r.rate * netFactor),
      amount: roundMoney(r.amount * netFactor),
    };
  });
  tableLines.push(...extraLines.map((e) => ({
    description: e.label, sac: ACCOMMODATION_SAC, checkIn: "", checkOut: "", rooms: "",
    qty: e.quantity, unit: e.unit, rate: roundMoney(e.value * netFactor / e.quantity), amount: roundMoney(e.value * netFactor),
  })), ...chargeLines.map((c) => {
    const netAmount = (c.taxAmount ?? 0) > 0 ? (c.taxableAmount ?? c.amount) : c.amount;
    return {
      description: c.label,
      sac: c.sacCode || "",
      checkIn: "",
      checkOut: "",
      rooms: c.room,
      qty: c.qty,
      unit: "Units",
      rate: roundMoney(netAmount / c.qty),
      amount: roundMoney(netAmount),
    };
  }));
  // Negotiated or overridden stay totals are absorbed into the room lines so the
  // document never shows an artificial "adjustment" row. The folio total is
  // unchanged: room amounts are scaled proportionally and rates re-derived.
  const roomCount = roomLines.length;
  const adjustment = roundMoney(taxable + netDiscount - tableLines.reduce((s, r) => s + r.amount, 0));
  if (Math.abs(adjustment) >= 0.01 && roomCount) {
    const roomRows = tableLines.slice(0, roomCount);
    const roomSum = roomRows.reduce((s, r) => s + r.amount, 0);
    let remaining = adjustment;
    roomRows.forEach((r, i) => {
      const share = i === roomCount - 1 ? remaining : roundMoney(roomSum > 0 ? adjustment * (r.amount / roomSum) : adjustment / roomCount);
      remaining = roundMoney(remaining - share);
      r.amount = roundMoney(r.amount + share);
      r.rate = roundMoney(r.qty > 0 ? r.amount / r.qty : r.amount);
    });
  }

  const activeRoomItems = items.filter((i) => i.item_status !== "Removed" && i.item_status !== "Cancelled");
  const parsedFallbackRooms = (() => {
    const details = String(booking.room_details ?? "");
    const counts = [...details.matchAll(/(?:[×x]\s*(\d+)|\b(\d+)\s*[×x](?!\d))/gi)]
      .map((m) => Math.max(1, Number(m[1] ?? m[2]) || 1));
    return counts.length > 0 ? counts.reduce((s, c) => s + c, 0) : 1;
  })();
  const totalRooms = activeRoomItems.length > 0
    ? activeRoomItems.reduce((sum, it) => sum + Math.max(1, num(it.rooms) || 1), 0)
    : parsedFallbackRooms;

  return {
    kind: isFinal ? "TAX INVOICE" : "PROFORMA INVOICE",
    isFinal,
    number: formatInvoiceNumber(booking.booking_reference, isFinal, input.invoicePrefix, input.bookingPrefix),
    issuedAt: (input.now ?? new Date()).toISOString(),
    hotel: identity,
    guest: { name: booking.guest_name, phone: booking.phone ?? null, email: booking.email ?? null,
      company: billing?.company_name ?? null, gstin: billing?.gst_number ?? null, address: billing?.company_address ?? null },
    taxLines: (() => {
      const baseTaxLines = splitInvoiceGst(stayTaxes, taxRate);
      const sacBuckets = new Map<string, { sac: string; rate: number; tax: number }>();
      for (const c of chargeLines) {
        const amt = c.taxAmount ?? 0;
        if (!(amt > 0)) continue;
        const sac = c.sacCode || FOOD_SAC;
        const r = c.taxRate || 0.05;
        const key = `${sac}|${r}`;
        const prev = sacBuckets.get(key);
        if (prev) prev.tax = roundMoney(prev.tax + amt);
        else sacBuckets.set(key, { sac, rate: r, tax: amt });
      }
      for (const b of sacBuckets.values()) {
        const [cgst, sgst] = splitInvoiceGst(b.tax, b.rate);
        const prefix = b.sac === FOOD_SAC ? `Food ` : "";
        baseTaxLines.push(
          { label: `${prefix}CGST · SAC ${b.sac}`, rate: cgst.rate, amount: cgst.amount },
          { label: `${prefix}SGST · SAC ${b.sac}`, rate: sgst.rate, amount: sgst.amount },
        );
      }
      return baseTaxLines;
    })(),
    amountInWords: numberToWordsINR(total),
    tableLines,
    stay: {
      checkIn: booking.check_in,
      checkOut: booking.check_out,
      nights: num(booking.nights),
      totalRooms,
      adults: aggregateGuests(items, booking as any).adults,
      children: aggregateGuests(items, booking as any).children,
      checkInTime: input.checkInTime,
      checkOutTime: input.checkOutTime,
    },
    roomLines,
    // Negotiated extras keep the same Standard → Discount → Net presentation.
    extraLines,
    chargeLines,
    totals: {
      itemsTotal,
      chargesTotal,
      subtotal: roundMoney(taxable + netDiscount),
      discount: netDiscount,
      discountPercent: discountPercentage(netDiscount, itemsTotal),
      taxable,
      taxRate,
      taxes,
      total,
      paid,
      balance,
      isCredit: balance < 0 && !isClosedOrDeleted,
    },
    payments: payments.map((p) => ({ date: p.occurred_at, mode: p.payment_mode, amount: num(p.amount) })),
    paymentsTotal: payments.reduce((s, p) => s + num(p.amount), 0),
    footer:
      branding?.invoice_footer ||
      (isFinal
        ? `Thank you for staying with ${identity.name || "us"}. We hope to welcome you again.`
        : "This is a Proforma Invoice. A final GST invoice will be issued after checkout."),
    signature: {
      url: branding?.signature_url ?? null,
      designation: branding?.signatory_designation || "Authorised Signatory",
    },
  };
}
