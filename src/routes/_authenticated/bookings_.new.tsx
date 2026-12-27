import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";
import { motion } from "framer-motion";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { getCustomer, type CustomerRow } from "@/lib/customers-api";
import { useExistingCustomerByContact } from "@/lib/customer-resolution";
import { getQuote } from "@/lib/quotes-api";
import { getLead, linkInboxBooking } from "@/lib/leads.functions";
import { leadRoomLines, parseLeadTimingFromNotes } from "@/lib/whatsapp-inbox-tools";
import { assertZeroBookingAllowed, type BookingInput } from "@/lib/bookings-api";
import { defaultLeadSourceForCreator, submitNewBooking } from "@/lib/booking-create";
import { useDuplicateBookingGuard } from "@/components/duplicate-booking-warning-dialog";
import { formatBookingSaveError, OFFLINE_BOOKING_SAVE_MESSAGE, runBookingCreateAttempt } from "@/lib/offline-network";
import { applyClonedOccupants, buildBookingClonePrefill } from "@/lib/booking-clone";
import { getPaymentSettings, DEFAULT_PAYMENT_SETTINGS, getOpsSettings } from "@/lib/app-settings-api";
import { useProperty, resolveConcretePropertyId } from "@/context/property-context";
import { listQuoteItems, rowToLineItem } from "@/lib/quote-items-api";
import { CustomerAutocomplete, ExistingCustomerBanner } from "@/components/customer-lookup";
import {
  type LineItem,
} from "@/components/line-items-editor";
import { aggregateGuests, computeBookingDatesFromItems, computePricing } from "@/lib/pricing";
import { summarizeActiveBookingRoomDetails } from "@/lib/booking-pricing-sync";
import { PricingBreakdownCard, StickyPricingFooter } from "@/components/pricing-breakdown";
import { lineSubtotal, nightsOf } from "@/components/line-items-editor";
import { useResolvedRate } from "@/hooks/use-resolved-rate";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { NumField } from "@/components/num-field";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import {
  StayFormSections, emptyStayValue, primaryToLineItem, lineItemToPrimary,
  type SharedStayValue,
} from "@/components/shared/stay-form-sections";

import { useUserRole } from "@/hooks/use-role";
import { ArrowLeft, Loader2, BedDouble } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { getPaymentLink, linkPaymentLinkToBooking } from "@/lib/payment-links.functions";
import { PaymentSettingsSection, type BookingPaymentFlags } from "@/components/payment-settings-section";
import { departureAfterDateChange, stayTimeISO } from "@/lib/day-use";
import { AdvanceAttachmentDialog, type AdvanceAttachmentPayload } from "@/components/advance-attachment-dialog";

export const Route = createFileRoute("/_authenticated/bookings_/new")({
  validateSearch: (
    s: Record<string, unknown>,
  ): {
    customerId?: string;
    fromQuoteId?: string;
    fromBookingId?: string;
    fromLeadId?: string;
    roomType?: string;
    checkIn?: string;
    checkOut?: string;
    fromPaymentLinkId?: string;
  } => ({
    customerId: typeof s.customerId === "string" ? s.customerId : undefined,
    fromQuoteId: typeof s.fromQuoteId === "string" ? s.fromQuoteId : undefined,
    fromBookingId: typeof s.fromBookingId === "string" ? s.fromBookingId : undefined,
    fromLeadId: typeof s.fromLeadId === "string" ? s.fromLeadId : undefined,
    roomType: typeof s.roomType === "string" ? s.roomType : undefined,
    checkIn: typeof s.checkIn === "string" ? s.checkIn : undefined,
    checkOut: typeof s.checkOut === "string" ? s.checkOut : undefined,
    fromPaymentLinkId: typeof s.fromPaymentLinkId === "string" ? s.fromPaymentLinkId : undefined,
  }),
  head: () => ({ meta: [
    { title: "New Booking — Hotel Excella" },
    { name: "description", content: "Review guest details, room availability and direct booking prices at Hotel Excella." },
    { property: "og:title", content: "New Booking — Hotel Excella" },
    { property: "og:description", content: "Review guest details, room availability and direct booking prices at Hotel Excella." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: NewBooking,
});

const inputCls =
  "w-full bg-input/60 border border-border rounded-md px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40 focus:border-gold/50 transition";

function NewBooking() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { customerId, fromQuoteId, fromBookingId, fromLeadId, roomType: prefillRoomType, checkIn: prefillIn, checkOut: prefillOut, fromPaymentLinkId } = Route.useSearch();

  const { user } = useAuth();
  const { role } = useUserRole();
  const creatorDefaultLead = defaultLeadSourceForCreator({
    email: user?.email ?? null,
    username: (user?.user_metadata as any)?.username ?? null,
    role,
    roles: role ? [role] : [],
  });
  const stayLeadTouchedRef = useRef(false);
  // Shared stay sections shape (same as Quote forms).
  const [stay, setStay] = useState<SharedStayValue>(() => {
    const base = emptyStayValue();
    if (prefillRoomType) base.room_type = prefillRoomType;
    if (prefillIn) base.check_in = prefillIn;
    if (prefillOut) base.check_out = prefillOut;
    if (!fromQuoteId && !fromLeadId && !fromBookingId && creatorDefaultLead) {
      base.lead_source = creatorDefaultLead;
    }
    base.expected_departure_time = departureAfterDateChange(base.check_in, base.check_out, base.expected_departure_time);
    return base;
  });
  useEffect(() => {
    if (creatorDefaultLead && !fromQuoteId && !fromLeadId && !fromBookingId && !stayLeadTouchedRef.current && stay.lead_source === "Direct") {
      setStay((s) => (s.lead_source === "Direct" ? { ...s, lead_source: creatorDefaultLead } : s));
    }
  }, [creatorDefaultLead, fromQuoteId, fromLeadId, fromBookingId, stay.lead_source]);
  const { activePropertyId, isAllPropertiesMode, properties } = useProperty();
  const [selectedPropId, setSelectedPropId] = useState<string>("hotel-excella");
  const propertyId = isAllPropertiesMode ? selectedPropId : resolveConcretePropertyId(activePropertyId);
  const propertyRoomTypes = usePropertyRoomTypes(propertyId);
  const [extras, setExtras] = useState<LineItem[]>([]);

  // Booking-only fields. Payment status (Pending/Advance Paid/Full Paid) is auto-derived server-side.
  const [advancePaid, setAdvancePaid] = useState<number>(0);
  const { modes: paymentModes, isLoading: paymentModesLoading } = usePaymentModes({ purpose: "collection" });
  const [paymentMethod, setPaymentMethod] = useState<string>("");
  useEffect(() => {
    if (!paymentModesLoading && paymentModes.length > 0 && !paymentModes.includes(paymentMethod)) {
      setPaymentMethod(paymentModes[0]);
    }
  }, [paymentModesLoading, paymentModes, paymentMethod]);
  const [linkedCustomerId, setLinkedCustomerId] = useState<string | null>(customerId ?? null);
  const [matchedCustomer, setMatchedCustomer] = useState<CustomerRow | null>(null);
  const [forceNew, setForceNew] = useState(false);
  const [totalOverride, setTotalOverride] = useState<number | null>(null);
  const [taxesIncluded, setTaxesIncluded] = useState<boolean>(true);
  const [securityDepositAmount, setSecurityDepositAmount] = useState<number>(0);
  const [securityDepositNotes, setSecurityDepositNotes] = useState<string>("");
  const { canManage } = useUserRole();
  const { data: paymentDefaults = DEFAULT_PAYMENT_SETTINGS } = useQuery({
    queryKey: ["app-settings", "payment_settings", propertyId],
    queryFn: () => getPaymentSettings(propertyId),
    staleTime: 5 * 60 * 1000,
  });
  const { data: opsSettings } = useQuery({
    queryKey: ["ops-settings", propertyId],
    queryFn: () => getOpsSettings(propertyId),
    staleTime: 5 * 60 * 1000,
  });
  const propertyTaxRate = (opsSettings?.tax_rate_percent ?? 5) / 100;
  const [paymentFlags, setPaymentFlags] = useState<BookingPaymentFlags | null>(null);
  const [paymentFlagsPropertyId, setPaymentFlagsPropertyId] = useState<string>(propertyId);
  const { data: sourceLead } = useQuery({
    queryKey: ["booking-lead-prefill", fromLeadId], enabled: !!fromLeadId,
    queryFn: () => {
      if (!fromLeadId) throw new Error("Enquiry not selected");
      return getLead({ data: { id: fromLeadId } });
    },
  });
  const { data: sourceLink } = useQuery({
    queryKey: ["booking-payment-link-prefill", fromPaymentLinkId], enabled: !!fromPaymentLinkId,
    queryFn: () => getPaymentLink({ data: { id: fromPaymentLinkId! } }),
  });
  useEffect(() => {
    if (!sourceLink) return;
    if (sourceLink.booking_id) { toast.info("This payment is already linked to a booking"); return; }
    setStay((s) => ({ ...s, guest_name: sourceLink.guest_name, phone: sourceLink.phone }));
  }, [sourceLink]);
  useEffect(() => {
    if (!sourceLead) return;
    if (sourceLead.booking_id) {
      toast.info("This enquiry already has a booking");
      void navigate({ to: "/bookings/$id", params: { id: sourceLead.booking_id } });
      return;
    }
    const lines = leadRoomLines(sourceLead);
    const first = lines[0];
    if (!first) return;
    setLinkedCustomerId(sourceLead.customer_id);
    const timing = parseLeadTimingFromNotes(sourceLead.notes);
    const resolvedEarlySlot = first.early_check_in_slot ?? timing.earlySlot;
    const resolvedLateSlot = first.late_check_out_slot ?? timing.lateSlot;
    setStay((s) => ({
      ...s,
      ...lineItemToPrimary(first),
      // Keep rate null unless clone/override sets one so useResolvedRate() reads live DB room_rates
      rate: first.rate != null && Number.isFinite(first.rate) ? first.rate : null,
      check_in: sourceLead.check_in || s.check_in,
      check_out: sourceLead.check_out || s.check_out,
      line1_check_in: sourceLead.check_in || s.check_in,
      line1_check_out: sourceLead.check_out || s.check_out,
      guest_name: sourceLead.guest_name,
      phone: sourceLead.phone,
      email: sourceLead.email ?? "",
      lead_source: sourceLead.source_channel ?? "WhatsApp",
      guests: first.adults + first.children,
      early_check_in: !!resolvedEarlySlot,
      early_check_in_slot: resolvedEarlySlot ?? null,
      late_check_out: !!resolvedLateSlot,
      late_check_out_slot: resolvedLateSlot ?? null,
      expected_arrival_time: timing.expectedArrivalTime || s.expected_arrival_time,
      expected_departure_time: timing.expectedDepartureTime || s.expected_departure_time,
      special_requests: sourceLead.notes ?? "",
    }));
    setExtras(
      lines.slice(1).map((item) => {
        if (item.rate != null && Number.isFinite(item.rate)) return item;
        const matched = propertyRoomTypes.find((r) => r.name === item.room_type);
        return matched ? { ...item, rate: matched.rate } : item;
      }),
    );
  }, [sourceLead, navigate]);
  // Hydrate any lead-converted extra leg missing a live room_rates tariff once rates load
  useEffect(() => {
    if (!propertyRoomTypes.length) return;
    setExtras((prev) => {
      let changed = false;
      const next = prev.map((item) => {
        if (item.rate != null && Number.isFinite(item.rate)) return item;
        const matched = propertyRoomTypes.find((r) => r.name === item.room_type);
        if (!matched) return item;
        changed = true;
        return { ...item, rate: matched.rate };
      });
      return changed ? next : prev;
    });
  }, [propertyRoomTypes]);
  // Prefill per-booking flags from Property Payment Settings once loaded (and reset on property change).
  useEffect(() => {
    if (paymentFlags && paymentFlagsPropertyId === propertyId) return;
    setPaymentFlagsPropertyId(propertyId);
    setPaymentFlags({
      allow_full_payment: paymentDefaults.allow_full_payment,
      allow_part_payment: paymentDefaults.allow_part_payment,
      allow_pay_at_hotel: paymentDefaults.allow_pay_at_hotel,
      part_payment_value: paymentDefaults.default_part_percent,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentDefaults, propertyId]);


  // Prefill customer (?customerId)
  const { data: cust } = useQuery({
    queryKey: ["customer", linkedCustomerId],
    queryFn: () => getCustomer(linkedCustomerId as string),
    enabled: !!linkedCustomerId,
  });
  useEffect(() => {
    if (!cust) return;
    setStay((s) => ({
      ...s,
      guest_name: s.guest_name || cust.guest_name,
      phone: s.phone || cust.phone || "",
      email: s.email || cust.email || "",
    }));
    setMatchedCustomer(cust);
  }, [cust]);

  // Existing-customer auto-detect — shared resolution hook used by every booking source.
  const { matchedCustomer: lookupMatch, exactMatch } = useExistingCustomerByContact({
    phone: stay.phone,
    email: stay.email,
    name: stay.guest_name,
    enabled: !forceNew && !linkedCustomerId,
  });
  useEffect(() => {
    if (forceNew || linkedCustomerId) return;
    if (exactMatch) {
      setLinkedCustomerId(exactMatch.id);
      setMatchedCustomer(null);
    } else {
      setMatchedCustomer(lookupMatch);
    }
  }, [lookupMatch, exactMatch, forceNew, linkedCustomerId]);

  // P1 SAFETY: if user edits phone after a customer is linked, and the new phone
  // does not match the linked customer's phone, automatically unlink so the booking
  // doesn't get attached to the wrong customer (root cause of the Jayvardhan bug).
  useEffect(() => {
    if (!linkedCustomerId || !cust) return;
    const norm = (s: string | null | undefined) => (s ?? "").replace(/[^0-9]/g, "");
    const formPhone = norm(stay.phone);
    const linkedPhone = norm(cust.phone);
    if (formPhone && linkedPhone && formPhone !== linkedPhone) {
      setLinkedCustomerId(null);
      setMatchedCustomer(null);
      setForceNew(false);
      toast.info("Phone changed — customer link cleared. Re-link or create new on save.");
    }
  }, [stay.phone, cust, linkedCustomerId]);

  // Prefill from source quote (Convert to Booking)
  const { data: quote } = useQuery({
    queryKey: ["quote", fromQuoteId],
    queryFn: () => getQuote(fromQuoteId!),
    enabled: !!fromQuoteId,
  });
  const { data: qItems = [], isLoading: qItemsLoading } = useQuery({
    queryKey: ["quote-items", fromQuoteId],
    queryFn: () => listQuoteItems(fromQuoteId!),
    enabled: !!fromQuoteId,
  });
  const quoteLoadingPending = Boolean(fromQuoteId) && qItemsLoading;
  useEffect(() => {
    if (!quote) return;
    setLinkedCustomerId((id) => id || quote.customer_id || null);
    setStay((s) => ({
      ...s,
      guest_name: quote.guest_name, phone: quote.phone, email: quote.email ?? "",
      lead_source: quote.lead_source ?? s.lead_source,
      special_requests: quote.special_requests ?? "",
      adults: (quote as any).adults ?? s.adults,
      children: (quote as any).children ?? s.children,
      guests: (quote as any).guests ?? s.guests,
      check_in: quote.check_in, check_out: quote.check_out,
      room_type: quote.room_type, rooms: quote.rooms, extra_bed: quote.extra_bed,
      breakfast_included: quote.breakfast_included ?? true,
      extra_breakfast_guests: quote.extra_breakfast_guests ?? 0,
      early_check_in: quote.early_check_in,
      early_check_in_slot: quote.early_check_in_slot ?? null,
      late_check_out: quote.late_check_out,
      late_check_out_slot: quote.late_check_out_slot ?? null,
      pet_size: (quote as any).pet_size ?? "none",
      pet_charges: quote.pet_charges,
      extra_adults: quote.extra_adults ?? 0,
      drivers: quote.drivers ?? 0,
      discount: Number(quote.discount) || 0,
      internal_notes: quote.internal_notes ?? "",
    }));
  }, [quote]);
  useEffect(() => {
    if (!fromQuoteId || qItems.length === 0) return;
    // Use quote item 0 as primary, rest as extras
    const items = qItems.map(rowToLineItem);
    if (items.length > 0) {
      setStay((s) => ({ ...s, ...lineItemToPrimary(items[0]) } as SharedStayValue));
      setExtras(items.slice(1));
    }
  }, [fromQuoteId, qItems]);

  // ---- Clone Booking (shared clone service) --------------------------------
  // Copies only the commercial shape of the source booking. Payments, charges,
  // status, occupancy, housekeeping and documents are never carried over.
  const { data: clonePrefill } = useQuery({
    queryKey: ["booking-clone-prefill", fromBookingId],
    queryFn: () => buildBookingClonePrefill(fromBookingId!),
    enabled: !!fromBookingId,
  });
  const [cloneOccupants, setCloneOccupants] = useState<(string | null)[]>([]);
  // Negotiated nightly rate carried over from the source booking (sticky).
  const [cloneRate, setCloneRate] = useState<number | null>(null);
  useEffect(() => {
    if (!clonePrefill) return;
    setLinkedCustomerId((id) => id || clonePrefill.customerId);
    setStay((s) => ({ ...s, ...clonePrefill.stay } as SharedStayValue));
    setExtras(clonePrefill.extras);
    setCloneOccupants(clonePrefill.occupants);
    setCloneRate(clonePrefill.rateOverride);
    setTotalOverride(clonePrefill.totalOverride);
    setTaxesIncluded(clonePrefill.taxesIncluded);
    toast.info(`Cloned from ${clonePrefill.sourceReference} — dates default to today → tomorrow; review rooms and rates before saving.`);
  }, [clonePrefill]);

  // Live totals — shared pricing engine (mirrors Quotes 1:1).
  // Rate is now resolved from Rates & Inventory (override → weekend/weekday → default).
  const rateFromRules = useResolvedRate(stay.room_type, stay.check_in, stay.check_out, stay.breakfast_included, propertyId);
  // Clone keeps the negotiated rate; everything else resolves from Rates.
  const resolvedRate = cloneRate ?? rateFromRules;
  const { pricing, roomCharges, extraCharges, nights, derivedDates } = useMemo(() => {
    const primary = primaryToLineItem(stay, resolvedRate);

    const all = [primary, ...extras];
    const p = computePricing(all, Number(stay.discount) || 0, propertyTaxRate, {
      totalOverride,
      taxesIncluded,
      securityDeposit: securityDepositAmount,
    });
    const d = computeBookingDatesFromItems(all, { check_in: stay.check_in, check_out: stay.check_out });
    return {
      pricing: p,
      roomCharges: lineSubtotal(primary),
      extraCharges: extras.reduce((s, i) => s + lineSubtotal(i), 0),
      nights: d.nights,
      derivedDates: d,
    };
  }, [stay, extras, resolvedRate, totalOverride, taxesIncluded, propertyTaxRate, securityDepositAmount]);
  const amount = pricing.total;
  const balance = Math.max(0, pricing.grandTotal - Number(advancePaid || 0));
  const isZeroRestricted =
    !isSuperAdminPaymentEmail(user?.email, role) &&
    (pricing.total <= 0 || (pricing.itemsTotal > 0 && Number(stay.discount) >= pricing.itemsTotal));


  // Reset the customer link entirely (P3 — Change button reopens search fresh)
  const unlinkCustomer = () => {
    setLinkedCustomerId(null);
    setMatchedCustomer(null);
    setForceNew(false);
    setStay((s) => ({ ...s, guest_name: "", phone: "", email: "" }));
    toast.info("Customer unlinked. Search or create a new customer.");
  };

  const useExistingCustomer = () => {
    if (!matchedCustomer) return;
    setLinkedCustomerId(matchedCustomer.id);
    setStay((s) => ({
      ...s,
      guest_name: matchedCustomer.guest_name,
      phone: matchedCustomer.phone ?? s.phone,
      email: matchedCustomer.email ?? s.email,
    }));
    setForceNew(false);
    toast.success(`Using existing customer: ${matchedCustomer.guest_name}`);
  };

  const dupGuard = useDuplicateBookingGuard();
  const confirmNotDuplicate = () => dupGuard.confirm({
    phone: stay.phone,
    customerId: linkedCustomerId ?? null,
    checkIn: stay.check_in,
    checkOut: stay.check_out,
    propertyId: clonePrefill?.propertyId ?? (quote as any)?.property_id ?? propertyId,
  });

  const isSuperAdminBooking = isSuperAdminPaymentEmail(user?.email, role);
  const [advanceDialogOpen, setAdvanceDialogOpen] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async (opts?: { skipAdvance?: boolean; attachment?: AdvanceAttachmentPayload }) => {
      assertZeroBookingAllowed(pricing.total, Number(stay.discount) || 0, pricing.itemsTotal, user?.email, role);
      const effectiveAdvance = opts?.skipAdvance ? 0 : advancePaid;
      if (stay.check_in === stay.check_out && stay.expected_arrival_time && stay.expected_departure_time && stay.expected_departure_time <= stay.expected_arrival_time) {
        throw new Error("Day-use departure must be after arrival.");
      }
      const primary = primaryToLineItem(stay, resolvedRate);
      const allLines = [primary, ...extras];
      const masterDates = computeBookingDatesFromItems(allLines, { check_in: stay.check_in, check_out: stay.check_out });
      const roomDetails = summarizeActiveBookingRoomDetails(allLines as any[]) ?? `${stay.room_type} × ${stay.rooms}`;
      const depositAmt = Math.max(0, Number(securityDepositAmount) || 0);
      const booking: Omit<BookingInput, "customer_id"> = {
        property_id: clonePrefill?.propertyId ?? (quote as any)?.property_id ?? propertyId,
        source_quote_id: fromQuoteId ?? null,
        guest_name: stay.guest_name, phone: stay.phone, email: stay.email,
        check_in: masterDates.check_in, check_out: masterDates.check_out,
        expected_arrival_at: stay.expected_arrival_time ? stayTimeISO(masterDates.check_in, stay.expected_arrival_time) : null,
        expected_departure_at: stay.expected_departure_time ? stayTimeISO(masterDates.check_out, stay.expected_departure_time) : null,
        ...aggregateGuests(allLines, stay),
        room_details: roomDetails,
        room_id: null,
        amount,
        subtotal: pricing.subtotal,
        taxes: pricing.taxes,
        tax_rate: pricing.taxRate,
        discount: stay.discount,
        security_deposit_amount: depositAmt,
        security_deposit_status: depositAmt > 0 ? "held" : "none",
        security_deposit_notes: securityDepositNotes.trim() || null,
        notes: stay.special_requests, internal_notes: stay.internal_notes,
        payment_status: "None",
        lead_source: stay.lead_source || "Direct",
        source_channel: "PMS",
        total_override: totalOverride,
        taxes_included: taxesIncluded,
        allow_full_payment: paymentFlags?.allow_full_payment ?? paymentDefaults.allow_full_payment,
        allow_part_payment: paymentFlags?.allow_part_payment ?? paymentDefaults.allow_part_payment,
        allow_pay_at_hotel: paymentFlags?.allow_pay_at_hotel ?? paymentDefaults.allow_pay_at_hotel,
        part_payment_type: "percent",
        part_payment_value: paymentFlags?.part_payment_value ?? paymentDefaults.default_part_percent,
      };
      const { booking: b, createdCustomerId } = await submitNewBooking({
        linkedCustomerId,
        forceNew,
        fromQuoteId: fromQuoteId ?? null,
        creator: {
          email: user?.email ?? null,
          username: (user?.user_metadata as any)?.username ?? null,
        },
        booking,
        items: allLines,
        advance: effectiveAdvance > 0
          ? { amount: effectiveAdvance, payment_mode: paymentMethod, ...(opts?.attachment ?? {}) }
          : undefined,
      });
      if (fromLeadId) {
        try { await linkInboxBooking({ data: { lead_id: fromLeadId, booking_id: b.id } }); }
        catch { toast.error("Booking saved, but enquiry linking failed. Do not create another booking; open the saved booking to share its payment link."); }
      }
      if (sourceLink && !sourceLink.booking_id) {
        try { await linkPaymentLinkToBooking({ data: { id: sourceLink.id, booking_id: b.id } }); }
        catch { toast.error("Booking saved, but the paid link was not attached. Use Link from Payment Links."); }
      }
      if (createdCustomerId) toast.success(`New customer created for ${b.guest_name}`);
      // Expected Arrival / Departure → auto Early Check-In / Late Check-Out
      // services via the shared engine (idempotent, per-room fan-out).
      if (stay.expected_arrival_time || stay.expected_departure_time) {
        try {
          const { syncExpectedTimes } = await import("@/lib/expected-time-charges");
          await syncExpectedTimes(b.id, {
            expectedArrivalAt: stay.expected_arrival_time
              ? stayTimeISO(stay.check_in, stay.expected_arrival_time) : undefined,
            expectedDepartureAt: stay.expected_departure_time
              ? stayTimeISO(stay.check_out, stay.expected_departure_time) : undefined,
            syncEarly: !!stay.expected_arrival_time,
            syncLate: !!stay.expected_departure_time,
          });
        } catch { /* never block booking creation on the charge reconciliation */ }
      }
      // Clone: carry Primary Occupant names onto the new operational rooms.
      if (fromBookingId && cloneOccupants.length > 0) {
        try {
          await applyClonedOccupants(b.id, cloneOccupants);
        } catch { /* descriptive metadata only — never block the booking */ }
      }
      return b;
    },
    onSuccess: async (b) => {
      setSubmissionError(null);
      setAdvanceDialogOpen(false);
      await queryClient.invalidateQueries();
      toast.success(`Booking ${b.booking_reference} created`);
      navigate({ to: "/bookings/$id", params: { id: b.id } });
    },
    onError: (e: any) => {
      const msg = formatBookingSaveError(e);
      setSubmissionError(msg);
      toast.error(msg);
    },
  });

  const handleCreateBookingClick = async () => {
    setSubmissionError(null);
    await runBookingCreateAttempt({
      confirmNotDuplicate,
      onError: (msg) => {
        setSubmissionError(msg);
        toast.error(msg);
      },
      onProceed: () => {
        if (advancePaid > 0 && paymentMethod.trim().toLowerCase() !== "cash") {
          setAdvanceDialogOpen(true);
          return;
        }
        save.mutate({});
      },
    });
  };

  const customerSlot = (
    <>
      {matchedCustomer && !forceNew && !linkedCustomerId && (
        <div className="mt-4">
          <ExistingCustomerBanner
            customer={matchedCustomer}
            onUseExisting={useExistingCustomer}
            onCreateNew={() => { setForceNew(true); toast.info("Will create a new customer record."); }}
          />
        </div>
      )}
      {linkedCustomerId && cust && (
        <div className="mt-3 rounded-md border border-gold/30 bg-gold-soft/30 px-3 py-2 text-xs flex items-center justify-between">
          <span>Linked to <Link to="/customers/$id" params={{ id: cust.id }} className="text-gold font-medium hover:underline">{cust.guest_name}</Link> <span className="font-mono text-muted-foreground">{cust.customer_reference}</span></span>
          <button onClick={unlinkCustomer} className="text-[10px] uppercase text-muted-foreground hover:text-foreground">Change</button>
        </div>
      )}
      {!linkedCustomerId && !matchedCustomer && (stay.guest_name.trim().length >= 2 || stay.phone.trim().length >= 2) && (
        <div className="mt-3">
          <CustomerAutocomplete
            name={stay.guest_name} phone={stay.phone} email={stay.email}
            onPick={(c) => {
              setLinkedCustomerId(c.id);
              setStay((s) => ({
                ...s, guest_name: c.guest_name,
                phone: c.phone ?? s.phone, email: c.email ?? s.email,
              }));
              setMatchedCustomer(c); setForceNew(false);
            }}
          />
        </div>
      )}
    </>
  );

  return (
    <>
      {dupGuard.dialog}
      <Topbar title={fromBookingId ? "Clone Booking" : "New Booking"} subtitle={fromQuoteId ? "Converting quote to booking" : fromBookingId ? `Cloned from ${clonePrefill?.sourceReference ?? "booking"} — nothing is copied except commercial details` : "Create a direct booking"} />
      {isAllPropertiesMode && (
        <div className="mx-4 md:mx-8 mt-4 rounded-xl border border-gold/40 bg-gold-soft/15 px-4 py-3 flex flex-wrap items-center justify-between gap-3 max-w-[1400px]">
          <div className="text-xs">
            <span className="font-medium text-foreground">All Properties Mode:</span>{" "}
            <span className="text-muted-foreground">Select the target hotel for this booking.</span>
          </div>
          <select
            aria-label="Target Hotel"
            value={propertyId}
            onChange={(e) => setSelectedPropId(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-3 text-xs font-medium"
          >
            {properties.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
      )}
      <div className="px-4 md:px-8 py-6 md:py-8 max-w-[1400px] pb-56 lg:pb-8">
        <Link to="/bookings" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-4">
          <ArrowLeft className="h-4 w-4" /> All bookings
        </Link>

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6">
          <div className="space-y-6">
            <StayFormSections
              value={stay}
              onChange={(next) => {
                if (next.lead_source !== stay.lead_source) stayLeadTouchedRef.current = true;
                setStay(next);
              }}
              extras={extras} onExtrasChange={setExtras}
              customerSlot={customerSlot}
              primaryRate={resolvedRate}
              mode="booking"
              hideAdditional
            />

            {/* Pricing & Payment (status is auto-derived server-side) */}
            <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
              className="luxe-card rounded-xl p-5 md:p-6 space-y-4">
              <h4 className="font-display text-lg">Billing &amp; Advance Payment</h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <NumField
                    label="Accommodation Total (₹)"
                    value={totalOverride != null ? totalOverride : amount}
                    min={isSuperAdminBooking ? 0 : 1}
                    onChange={(v) => setTotalOverride(Number(v))}
                    prefix="₹"
                  />
                  <label className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-gold"
                      checked={taxesIncluded}
                      onChange={(e) => setTaxesIncluded(e.target.checked)}
                    />
                    <span>Taxes Included</span>
                  </label>
                </div>
                <NumField label="Discount (₹)" value={stay.discount} min={0}
                  max={isSuperAdminBooking ? undefined : Math.max(0, pricing.itemsTotal - 1)}
                  onChange={(v) => setStay((s) => ({
                    ...s,
                    discount: isSuperAdminBooking ? v : Math.min(v, Math.max(0, pricing.itemsTotal - 1)),
                  }))} prefix="₹" />
                <NumField label="Advance Paid (₹)" value={advancePaid} min={0} onChange={setAdvancePaid} prefix="₹" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <NumField
                    label="Refundable Security Deposit (₹)"
                    value={securityDepositAmount}
                    min={0}
                    onChange={setSecurityDepositAmount}
                    prefix="₹"
                  />
                  <p className="text-[10px] text-muted-foreground mt-1">
                    Held for incidentals/damages. Excluded from room GST invoice.
                  </p>
                </div>
                <label className="block">
                  <span className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Deposit Notes (optional)</span>
                  <input
                    className={inputCls}
                    placeholder="e.g. Refundable damage hold"
                    value={securityDepositNotes}
                    onChange={(e) => setSecurityDepositNotes(e.target.value)}
                  />
                </label>
              </div>
              <label className="block">
                <span className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Advance Payment Method</span>
                <select className={inputCls} value={paymentMethod} disabled={paymentModesLoading} onChange={(e) => setPaymentMethod(e.target.value)}>
                  {paymentModesLoading ? (
                    <option value="">Loading…</option>
                  ) : (
                    paymentModes.map((m) => <option key={m} value={m}>{m}</option>)
                  )}
                </select>
              </label>
              {advancePaid > 0 && paymentMethod && paymentMethod.trim().toLowerCase() !== "cash" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                  <span>
                    {isSuperAdminBooking
                      ? "You will be prompted to attach a payment screenshot or proceed without attachment when saving."
                      : "Non-cash advances require a screenshot. You will be prompted to attach it when saving."}
                  </span>
                  {!isSuperAdminBooking && (
                    <button
                      type="button"
                      onClick={() => setAdvancePaid(0)}
                      className="rounded-md border border-amber-400/50 bg-background/60 px-2.5 py-1 font-medium text-foreground hover:border-gold"
                    >
                      Continue without Payment (₹0 Advance)
                    </button>
                  )}
                </div>
              )}
              <p className="text-[10px] text-muted-foreground">
                Room number is assigned later from Check-In or House View. Dates: {derivedDates.check_in} → {derivedDates.check_out}.
              </p>
              <div className="rounded-md bg-secondary/40 border border-border px-3 py-2.5 space-y-1 text-xs">
                <div className="flex justify-between"><span className="text-muted-foreground">Accommodation Charges (Tariff + Extra Persons)</span><span className="tabular-nums">₹{pricing.itemsTotal.toLocaleString("en-IN")}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">GST ({Math.round(pricing.taxRate * 100)}%)</span><span className="tabular-nums">₹{pricing.taxes.toLocaleString("en-IN")}</span></div>
                <div className="flex justify-between font-medium"><span>Total Accommodation</span><span className="tabular-nums">₹{pricing.total.toLocaleString("en-IN")}</span></div>
                {pricing.securityDeposit > 0 && (
                  <div className="flex justify-between"><span className="text-muted-foreground">Refundable Security Deposit</span><span className="tabular-nums">₹{pricing.securityDeposit.toLocaleString("en-IN")}</span></div>
                )}
                <div className="flex justify-between font-semibold pt-1 border-t border-border/60"><span>Grand Total Payable</span><span className="tabular-nums">₹{pricing.grandTotal.toLocaleString("en-IN")}</span></div>
                {advancePaid > 0 && (
                  <div className="flex justify-between text-success"><span>Less: Advance Paid</span><span className="tabular-nums">−₹{advancePaid.toLocaleString("en-IN")}</span></div>
                )}
                <div className="flex items-center justify-between pt-1 border-t border-border/60">
                  <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Balance Due</span>
                  <span className="font-display text-lg gold-text-gradient tabular-nums">₹{balance.toLocaleString("en-IN")}</span>
                </div>
              </div>
            </motion.section>

            {/* Internal Notes */}
            <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
              className="luxe-card rounded-xl p-5 md:p-6 space-y-3">
              <h4 className="font-display text-lg">Internal Notes</h4>
              <textarea rows={3} className={cn(inputCls, "resize-none")}
                placeholder="Never shared with guest"
                value={stay.internal_notes}
                onChange={(e) => setStay((s) => ({ ...s, internal_notes: e.target.value }))} />
            </motion.section>

            {/* Guest Portal Overrides — collapsed by default */}
            {paymentFlags && (
              <PaymentSettingsSection
                value={paymentFlags}
                onChange={setPaymentFlags}
                hint="Override global payment settings for this booking only."
              />
            )}



            {/* Inline breakdown is hidden on mobile — the sticky footer below shows the
                editable breakdown so it's always reachable above the keyboard. */}
          </div>

          <div className="hidden lg:block lg:sticky lg:top-24 self-start space-y-4">
            <PricingBreakdownCard
              roomCharges={roomCharges}
              extraCharges={extraCharges}
              pricing={pricing}
              nights={nights}
              party={aggregateGuests([primaryToLineItem(stay, resolvedRate), ...extras], stay)}
              editable={true}
              overrideValue={totalOverride}
              onOverrideChange={setTotalOverride}
              onTaxesIncludedChange={setTaxesIncluded}
            />
            {(advancePaid > 0 || securityDepositAmount > 0) && (
              <div className="luxe-card rounded-xl p-5">
                <SummaryRow label="Grand Total Payable" value={pricing.grandTotal} />
                {advancePaid > 0 && <SummaryRow label="Advance Paid" value={-Number(advancePaid)} />}
                <div className="luxe-divider my-2" />
                <div className="flex items-baseline justify-between">
                  <span className="text-sm text-muted-foreground">Balance</span>
                  <span className="font-display text-2xl gold-text-gradient">₹{balance.toLocaleString("en-IN")}</span>
                </div>
              </div>
            )}
            {isZeroRestricted && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                Only Super Admin is authorized to create a ₹0 booking or grant 100% discount.
              </div>
            )}
            {submissionError && (
              <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {submissionError}
              </div>
            )}
            <button onClick={handleCreateBookingClick} disabled={save.isPending || quoteLoadingPending || !stay.guest_name.trim() || !stay.phone.trim() || isZeroRestricted}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-3 text-sm font-medium text-charcoal hover:shadow-[0_0_24px_oklch(0.82_0.13_82/0.35)] disabled:opacity-60">
              {(save.isPending || quoteLoadingPending) && <Loader2 className="h-4 w-4 animate-spin" />}
              <BedDouble className="h-4 w-4" /> {quoteLoadingPending ? "Loading quote items…" : "Create Booking"}
            </button>
            <p className="text-[10px] text-muted-foreground text-center">Customer is automatically created/linked from phone or email.</p>
          </div>
        </div>

        {/* Sticky footer: editable pricing breakdown + Create Booking — mobile only */}
        <StickyPricingFooter
          pricing={pricing}
          editable={true}
          overrideValue={totalOverride}
          onOverrideChange={setTotalOverride}
          onTaxesIncludedChange={setTaxesIncluded}
          actions={
            <div className="w-full space-y-2">
              {submissionError && (
                <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {submissionError}
                </div>
              )}
              <button onClick={handleCreateBookingClick} disabled={save.isPending || quoteLoadingPending || !stay.guest_name.trim() || !stay.phone.trim() || isZeroRestricted}
                className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal disabled:opacity-60">
                {(save.isPending || quoteLoadingPending) && <Loader2 className="h-4 w-4 animate-spin" />}
                {quoteLoadingPending ? "Loading quote items…" : "Create Booking"}
              </button>
            </div>
          }
        />
      </div>
      <AdvanceAttachmentDialog
        open={advanceDialogOpen}
        onOpenChange={setAdvanceDialogOpen}
        amount={advancePaid}
        paymentMode={paymentMethod}
        isSuperAdmin={isSuperAdminBooking}
        isSubmitting={save.isPending}
        onSaveWithAttachment={(attachment) => save.mutate({ attachment })}
        onProceedWithoutAttachment={() => save.mutate({})}
        onContinueWithoutPayment={() => {
          setAdvancePaid(0);
          save.mutate({ skipAdvance: true });
        }}
      />
    </>
  );
}

function SummaryRow({ label, value, mute }: { label: string; value: number; mute?: boolean }) {
  return (
    <div className={cn("flex items-center justify-between py-1.5 text-sm", mute && "text-muted-foreground/60")}>
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("tabular-nums", value < 0 && "text-success")}>
        {value === 0 ? "—" : `${value < 0 ? "-" : ""}₹${Math.abs(value).toLocaleString("en-IN")}`}
      </span>
    </div>
  );
}
