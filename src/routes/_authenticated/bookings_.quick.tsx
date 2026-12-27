/**
 * Quick Booking Form — speed-optimized Reception flow.
 *
 * This screen is intentionally NOT a second implementation of the booking
 * pipeline. It's the second consumer of the shared services that the
 * Detailed Booking Form (`bookings_.new.tsx`) also calls:
 *
 *   • Pricing        → `@/lib/pricing` (`computePricing`)
 *   • Inventory      → `@/lib/room-inventory` (`useRoomTypeAvailability`,
 *                                              `maxSelectableRooms`)
 *   • Rate resolution→ `@/hooks/use-resolved-rate`
 *   • Customer       → `@/components/customer-lookup` autocomplete + banner
 *   • Creation       → `@/lib/booking-create` (`submitNewBooking`)
 *                       which wraps createBooking + items + advance payment
 *                       + notifications + DB-side activity triggers.
 *   • Charges dialog → `@/components/in-house-charges-section` (ChargeFormDialog)
 *   • Payment dialog → `@/components/add-booking-payment-modal`
 *
 * The form supports two flows:
 *   1. Create-and-go: fill fields → Create Booking → land on detail page.
 *   2. Stage charges/payments inline: pressing "Add Charges" or "Add Payment"
 *      auto-creates the booking first (validating identical rules), then
 *      opens the existing dialog against the new booking id.
 */
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useProperty, resolveConcretePropertyId } from "@/context/property-context";
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { Loader2, Sparkles, Star, UserCheck, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";

import { type CustomerRow } from "@/lib/customers-api";
import { useExistingCustomerByPhone } from "@/lib/customer-resolution";
import { computeBookingDatesFromItems, computePricing } from "@/lib/pricing";
import { PricingBreakdownCard } from "@/components/pricing-breakdown";
import { LineItemsEditor, type LineItem, nightsOf } from "@/components/line-items-editor";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { listRoomRates, listRateOverrides } from "@/lib/rates-api";
import { resolveAverageRate } from "@/lib/rates";
import { useRoomTypeAvailability, maxSelectableRooms } from "@/lib/room-inventory";
import { defaultLeadSourceForCreator, submitNewBooking } from "@/lib/booking-create";
import { useDuplicateBookingGuard } from "@/components/duplicate-booking-warning-dialog";
import { formatBookingSaveError, runBookingCreateAttempt } from "@/lib/offline-network";
import { AdvanceAttachmentDialog, type AdvanceAttachmentPayload } from "@/components/advance-attachment-dialog";
import { assertZeroBookingAllowed, updateBooking, type BookingInput } from "@/lib/bookings-api";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import { updateBookingStay } from "@/lib/booking-stay";
import { replaceBookingItems } from "@/lib/booking-items-api";
import {
  buildQuickBookingCategoryItems,
  formatQuickBookingRoomDetails,
  initQuickCategorySelections,
  type QuickCategorySelectionMap,
} from "@/lib/quick-booking-categories";
import { getPaymentSettings, DEFAULT_PAYMENT_SETTINGS, getOpsSettings } from "@/lib/app-settings-api";
import { toLocalYMD, localYMDOffset, cn } from "@/lib/utils";
import { ChargeFormDialog } from "@/components/in-house-charges-section";
import { AddBookingPaymentModal } from "@/components/add-booking-payment-modal";
import { NumField } from "@/components/num-field";
import { PhoneField } from "@/components/phone-field";
import { RoomStepper } from "@/components/room-stepper";
import { useChargeCategories } from "@/hooks/use-charge-categories";
import { PaymentSettingsSection, type BookingPaymentFlags } from "@/components/payment-settings-section";
import { useMasterData } from "@/hooks/use-master-data";
import { LEAD_SOURCES } from "@/lib/mock-data";
import { openCopilot } from "@/components/copilot/copilot-drawer";
import { departureAfterDateChange, isDayUse, stayTimeISO } from "@/lib/day-use";

export const Route = createFileRoute("/_authenticated/bookings_/quick")({
  head: () => ({ meta: [
    { title: "Quick Booking — Operations Portal" },
    { name: "description", content: "Create reception bookings quickly with live room categories, tariffs, and guest parties." },
    { property: "og:title", content: "Quick Booking — Operations Portal" },
    { property: "og:description", content: "Create reception bookings quickly with live room categories, tariffs, and guest parties." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: QuickBookingPage,
});

// PAYMENT_MODES legacy fallback kept only for zero-import initial paint;
// the actual dropdown reads `usePaymentModes()` (Master Data → Finance).
const PAYMENT_MODES = ["Cash", "UPI", "Card", "Bank Transfer", "Other"];

function QuickBookingPage() {
  const { activePropertyId, isAllPropertiesMode, properties } = useProperty();
  const [selectedPropId, setSelectedPropId] = useState<string>("hotel-excella");
  const propertyId = isAllPropertiesMode ? selectedPropId : resolveConcretePropertyId(activePropertyId);
  const roomCategories = usePropertyRoomTypes(propertyId);
  const navigate = useNavigate();
  const qc = useQueryClient();

  // ---- Stay basics (one set of dates for the whole stay) ----
  const [checkIn, setCheckIn] = useState(toLocalYMD());
  const [checkOut, setCheckOut] = useState(localYMDOffset(1));
  const [arrivalTime, setArrivalTime] = useState("");
  const [departureTime, setDepartureTime] = useState("");
  const dayUse = isDayUse(checkIn, checkOut);
  const updateDates = (nextIn: string, nextOut: string) => {
    setCheckIn(nextIn);
    setCheckOut(nextOut);
    setDepartureTime((current) => departureAfterDateChange(nextIn, nextOut, current, checkIn, checkOut));
  };
  const nights = Math.max(1, nightsOf({ check_in: checkIn, check_out: checkOut }));

  // ---- Guest ----
  const [guestName, setGuestName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [linkedCustomer, setLinkedCustomer] = useState<CustomerRow | null>(null);

  // ---- Occupancy & dynamic room category steppers ----
  const [adults, setAdults] = useState(2);
  const [kids, setKids] = useState(0);
  const [categorySelections, setCategorySelections] = useState<QuickCategorySelectionMap>(() =>
    initQuickCategorySelections(roomCategories),
  );
  const lastPropertyRef = useRef(propertyId);
  const [extraLines, setExtraLines] = useState<LineItem[]>([]);
  const [scheduleOpen, setScheduleOpen] = useState(false);

  const categorySignature = roomCategories.map((c) => c.name).join("|");
  useEffect(() => {
    const propertyChanged = lastPropertyRef.current !== propertyId;
    lastPropertyRef.current = propertyId;
    setCategorySelections((prev) => initQuickCategorySelections(roomCategories, propertyChanged ? undefined : prev));
    if (propertyChanged) setExtraLines([]);
  }, [propertyId, categorySignature]); // eslint-disable-line react-hooks/exhaustive-deps

  const setRooms = (roomType: string, count: number) => {
    setCategorySelections((prev) => ({
      ...prev,
      [roomType]: {
        rooms: Math.max(0, Math.floor(count || 0)),
        extraPerRoom: prev[roomType]?.extraPerRoom ?? 0,
      },
    }));
  };

  const setExtraPerRoom = (roomType: string, count: number) => {
    setCategorySelections((prev) => ({
      ...prev,
      [roomType]: {
        rooms: prev[roomType]?.rooms ?? 0,
        extraPerRoom: Math.max(0, Math.min(3, Math.floor(count || 0))),
      },
    }));
  };

  // ---- Pricing override / discount / other charges / refundable deposit ----
  const [otherCharges, setOtherCharges] = useState(0);
  const [otherDescription, setOtherDescription] = useState("");
  const [discount, setDiscount] = useState(0);
  const [securityDepositAmount, setSecurityDepositAmount] = useState(0);
  const [securityDepositNotes, setSecurityDepositNotes] = useState("");
  const [totalOverride, setTotalOverride] = useState<number | null>(null);
  const [taxesIncluded, setTaxesIncluded] = useState<boolean>(true);

  // ---- Per-booking payment flags (parity with Detailed Booking). Collapsed by default. ----
  // Initialize only after the admin's saved settings actually load — otherwise a
  // hardcoded fallback would seed the form and get persisted on submit, silently
  // overriding options the owner explicitly turned off.
  const { data: paymentDefaults, isSuccess: paymentDefaultsLoaded } = useQuery({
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
  useEffect(() => {
    if (!paymentDefaultsLoaded || !paymentDefaults) return;
    if (paymentFlags && paymentFlagsPropertyId === propertyId) return;
    setPaymentFlagsPropertyId(propertyId);
    setPaymentFlags({
      allow_full_payment: paymentDefaults.allow_full_payment,
      allow_part_payment: paymentDefaults.allow_part_payment,
      allow_pay_at_hotel: paymentDefaults.allow_pay_at_hotel,
      part_payment_value: paymentDefaults.default_part_percent,
    });
  }, [paymentDefaultsLoaded, paymentDefaults, propertyId, paymentFlags, paymentFlagsPropertyId]);

  // ---- More Options (lead source / requests / internal notes) ----
  const { user } = useAuth();
  const { role } = useUserRole();
  const creatorDefaultLead = defaultLeadSourceForCreator({
    email: user?.email ?? null,
    username: (user?.user_metadata as any)?.username ?? null,
    role,
    roles: role ? [role] : [],
  });
  const [leadSource, setLeadSource] = useState<string>(() => creatorDefaultLead ?? "Direct");
  const leadSourceTouchedRef = useRef(false);
  useEffect(() => {
    if (creatorDefaultLead && !leadSourceTouchedRef.current && leadSource === "Direct") {
      setLeadSource(creatorDefaultLead);
    }
  }, [creatorDefaultLead, leadSource]);
  const [specialRequests, setSpecialRequests] = useState<string>("");
  const [internalNotes, setInternalNotes] = useState<string>("");
  const { values: rawLeadSources } = useMasterData("lead_source", [...LEAD_SOURCES]);
  const leadSources = useMemo(() => {
    const set = new Set<string>(rawLeadSources);
    set.add("Shobhan");
    set.add("Dileep");
    set.add("Walk-In");
    if (leadSource) set.add(leadSource);
    return Array.from(set);
  }, [rawLeadSources, leadSource]);
  const [moreOpen, setMoreOpen] = useState<boolean>(false);


  // ---- Auto-focus mobile field on mount for speed ----

  // Shared customer-resolution hook — single source of truth for normalization,
  // validation, and existing-customer detection. Same hook is used by every
  // booking source (Detailed, Quick, future Website/OTA/Walk-in/API flows).
  const { normalizedPhone, isValid: phoneValid, matchedCustomer } = useExistingCustomerByPhone(phone);
  useEffect(() => {
    if (matchedCustomer) {
      setLinkedCustomer(matchedCustomer);
      // Auto-populate name/email if the form is still empty.
      setGuestName((g) => g.trim() ? g : (matchedCustomer.guest_name ?? ""));
      setEmail((e) => e.trim() ? e : (matchedCustomer.email ?? ""));
    } else {
      setLinkedCustomer(null);
    }
  }, [matchedCustomer]); // eslint-disable-line

  // ---- Rate resolution for active property categories ----
  const { data: rates = [] } = useQuery({
    queryKey: ["room-rates", propertyId],
    queryFn: () => listRoomRates(propertyId),
    staleTime: 60_000,
  });
  const { data: overrides = [] } = useQuery({
    queryKey: ["rate-overrides", propertyId, checkIn, checkOut],
    queryFn: () => listRateOverrides({ from: checkIn, to: checkOut, propertyId }),
    enabled: !!(checkIn && checkOut && checkOut >= checkIn),
    staleTime: 30_000,
  });

  const resolvedRatesByType = useMemo(() => {
    const map: Record<string, number> = {};
    for (const cat of roomCategories) {
      const resolved = checkIn && checkOut && checkOut >= checkIn
        ? resolveAverageRate(cat.name, checkIn, checkOut, rates, overrides)
        : null;
      map[cat.name] = resolved ?? cat.rate;
    }
    return map;
  }, [roomCategories, checkIn, checkOut, rates, overrides]);

  // ---- Inventory (same hook + helper as Detailed form) ----
  const { data: availability } = useRoomTypeAvailability(checkIn, checkOut);
  const categoryInventories = useMemo(() => {
    const map: Record<string, ReturnType<typeof maxSelectableRooms>> = {};
    for (const cat of roomCategories) {
      const selected = categorySelections[cat.name]?.rooms ?? 0;
      map[cat.name] = maxSelectableRooms(availability, cat.name, selected);
    }
    return map;
  }, [roomCategories, availability, categorySelections]);

  // Clamp room counts to available inventory across all active categories.
  useEffect(() => {
    setCategorySelections((prev) => {
      let changed = false;
      const next: QuickCategorySelectionMap = { ...prev };
      for (const cat of roomCategories) {
        const cur = prev[cat.name];
        const maxAvail = Math.max(0, categoryInventories[cat.name]?.max ?? 0);
        if (cur && cur.rooms > maxAvail) {
          next[cat.name] = { ...cur, rooms: maxAvail };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [roomCategories, categoryInventories]);

  // ---- Line items (rooms only — Other Charges is persisted via booking_charges) ----
  const { items, activeCategories, usesPerRoomMultiplier } = useMemo(
    () =>
      buildQuickBookingCategoryItems({
        categories: roomCategories,
        selections: categorySelections,
        resolvedRates: resolvedRatesByType,
        checkIn,
        checkOut,
        adults,
        children: kids,
        extraLines,
      }),
    [roomCategories, categorySelections, resolvedRatesByType, checkIn, checkOut, adults, kids, extraLines],
  );

  const masterDates = useMemo(
    () => computeBookingDatesFromItems(items, { check_in: checkIn, check_out: checkOut }),
    [items, checkIn, checkOut],
  );
  const effectiveAdults = useMemo(
    () => (usesPerRoomMultiplier || extraLines.length > 0)
      ? items.reduce((s, i) => s + (i.adults || 0), 0)
      : adults,
    [items, usesPerRoomMultiplier, extraLines.length, adults],
  );
  const effectiveKids = useMemo(
    () => (extraLines.length > 0 ? items.reduce((s, i) => s + (i.children || 0), 0) : kids),
    [items, extraLines.length, kids],
  );

  // ---- Other Charges modelled as a synthetic LineItem so it flows through the
  // shared pricing engine (taxable + GST + override math). Stripped from
  // persisted booking_items; recorded as a booking_charges row instead. ----
  const pricingItems = useMemo(() => {
    if (!(otherCharges > 0)) return items;
    const n = Math.max(1, nights);
    const synthetic: LineItem = {
      room_type: "Other Charges",
      rooms: 1, adults: 0, children: 0,
      check_in: masterDates.check_in, check_out: masterDates.check_out,
      breakfast_included: false, extra_bed: 0,
      rate: otherCharges / n,
      early_check_in: false, early_check_in_slot: null,
      late_check_out: false, late_check_out_slot: null,
      pet_size: "none", extra_adults: 0, drivers: 0,
    };
    return [...items, synthetic];
  }, [items, otherCharges, nights, masterDates.check_in, masterDates.check_out]);

  const overrideNum = totalOverride;
  const pricing = computePricing(pricingItems, discount, propertyTaxRate, {
    totalOverride: overrideNum,
    taxesIncluded,
    securityDeposit: securityDepositAmount,
  });

  // ---- Advance payment captured inline (stored via createBookingPayment) ----
  const [advanceAmount, setAdvanceAmount] = useState(0);
  const { modes: paymentModes, isLoading: paymentModesLoading } = usePaymentModes({ purpose: "collection" });
  const [paymentMode, setPaymentMode] = useState("");
  useEffect(() => {
    if (paymentModes.length > 0 && !paymentModes.includes(paymentMode)) {
      setPaymentMode(paymentModes[0]);
    }
  }, [paymentModes, paymentMode]);

  // ---- Validation guard rails ----
  const errors = useMemo(() => {
    const e: string[] = [];
    if (!guestName.trim()) e.push("Guest name is required");
    if (!phoneValid) e.push("Enter a valid phone number for the selected country");
    if (!checkIn || !checkOut || checkOut < checkIn) e.push("Check-out cannot be before Check-in");
    if (dayUse && arrivalTime && departureTime && departureTime <= arrivalTime) e.push("Day-use departure must be after arrival");
    const selectedRoomsTotal = activeCategories.reduce((s, c) => s + c.rooms, 0) +
      extraLines.reduce((s, l) => s + Math.max(1, l.rooms || 1), 0);
    if (selectedRoomsTotal < 1) e.push("Select at least one room");
    if (activeCategories.some((c) => c.rooms > Math.max(0, categoryInventories[c.roomType]?.max ?? 0))) {
      e.push("Room count exceeds available inventory");
    }
    if (effectiveAdults < 1) e.push("At least one adult required");
    if (!isSuperAdminPaymentEmail(user?.email, role) && (pricing.total <= 0 || (pricing.itemsTotal > 0 && discount >= pricing.itemsTotal))) {
      e.push("Only Super Admin (shobhan.india@gmail.com) is authorized to create a ₹0 booking or grant 100% discount.");
    }
    return e;
  }, [guestName, phoneValid, checkIn, checkOut, activeCategories, extraLines, categoryInventories, effectiveAdults, dayUse, arrivalTime, departureTime, advanceAmount, paymentMode, user?.email, role]);

  // ---- Booking creation (shared submitNewBooking helper) ----
  const [createdBookingId, setCreatedBookingId] = useState<string | null>(null);
  const [createdCustomerId, setCreatedCustomerId] = useState<string | null>(null);

  const dupGuard = useDuplicateBookingGuard();
  const confirmNotDuplicate = () => dupGuard.confirm({
    phone: normalizedPhone, customerId: linkedCustomer?.id ?? null, checkIn, checkOut, propertyId,
  });

  const [advanceDialogOpen, setAdvanceDialogOpen] = useState(false);

  const save = useMutation({
    mutationFn: async (opts?: { skipAdvance?: boolean; attachment?: AdvanceAttachmentPayload }) => {
      assertZeroBookingAllowed(pricing.total, discount, pricing.itemsTotal, user?.email, role);
      if (errors.length > 0) throw new Error(errors[0]);
      const effectiveAdvance = opts?.skipAdvance ? 0 : advanceAmount;
      const settings = await getPaymentSettings(propertyId).catch(() => DEFAULT_PAYMENT_SETTINGS);
      const totalRooms = activeCategories.reduce((s, c) => s + c.rooms, 0);
      const roomDetails = formatQuickBookingRoomDetails(activeCategories, items);
      const depositAmt = Math.max(0, Number(securityDepositAmount) || 0);

      const booking: Omit<BookingInput, "customer_id"> = {
        property_id: propertyId,
        source_quote_id: null,
        guest_name: guestName.trim(),
        phone: normalizedPhone,
        email: email.trim() || null,
        check_in: masterDates.check_in,
        check_out: masterDates.check_out,
        expected_arrival_at: dayUse && arrivalTime ? stayTimeISO(masterDates.check_in, arrivalTime) : null,
        expected_departure_at: dayUse && departureTime ? stayTimeISO(masterDates.check_out, departureTime) : null,
        adults: effectiveAdults, children: effectiveKids,
        guests: effectiveAdults + effectiveKids,
        room_details: roomDetails,
        room_id: null,
        amount: pricing.total,
        subtotal: pricing.subtotal,
        taxes: pricing.taxes,
        tax_rate: pricing.taxRate,
        discount: pricing.discount,
        security_deposit_amount: depositAmt,
        security_deposit_status: depositAmt > 0 ? "held" : "none",
        security_deposit_notes: securityDepositNotes.trim() || null,
        notes: specialRequests.trim() || null,
        internal_notes: internalNotes.trim() || null,
        payment_status: "None",
        lead_source: leadSource || "Direct",
        source_channel: "PMS",
        total_override: overrideNum,
        taxes_included: taxesIncluded,
        allow_full_payment: paymentFlags?.allow_full_payment ?? settings.allow_full_payment,
        allow_part_payment: paymentFlags?.allow_part_payment ?? settings.allow_part_payment,
        allow_pay_at_hotel: paymentFlags?.allow_pay_at_hotel ?? settings.allow_pay_at_hotel,
        part_payment_type: "percent",
        part_payment_value: paymentFlags?.part_payment_value ?? settings.default_part_percent,
      };

      // Quick Booking treats mobile number as the unique customer key.
      // If we already detected an existing customer, link to it; otherwise
      // submitNewBooking + DB trigger will safely create / link by phone.
      const { booking: created, createdCustomerId: newCustId } = await submitNewBooking({
        linkedCustomerId: linkedCustomer?.id ?? null,
        forceNew: false,
        creator: {
          email: user?.email ?? null,
          username: (user?.user_metadata as any)?.username ?? null,
        },
        booking,
        items, // rooms only — Other Charges is NOT in booking_items
        advance: effectiveAdvance > 0
          ? { amount: effectiveAdvance, payment_mode: paymentMode, ...(opts?.attachment ?? {}) }
          : undefined,
      });

      // Persist Other Charges via the existing charge pipeline.
      if (otherCharges > 0) {
        const { createBookingCharge } = await import("@/lib/booking-charges-api");
        await createBookingCharge({
          booking_id: created.id,
          category: "Other",
          other_description: otherDescription.trim() || "Quick Booking — other charges",
          quantity: 1,
          unit_price: otherCharges,
          notes: "Captured via Quick Booking",
        });
      }

      if (newCustId) toast.success(`New customer created for ${created.guest_name}`);
      void totalRooms;
      return created;
    },
    onSuccess: (b) => {
      setSubmissionError(null);
      setAdvanceDialogOpen(false);
      qc.invalidateQueries({ queryKey: ["bookings"] });
      setCreatedBookingId(b.id);
      setCreatedCustomerId(b.customer_id);
      savedSnapshotRef.current = currentSnapshot();
      toast.success(`Booking ${b.booking_reference} created`);
    },
    onError: (e: any) => {
      const msg = formatBookingSaveError(e);
      setSubmissionError(msg);
      toast.error(msg);
    },
  });

  // ----------------------------------------------------------------------
  // EDIT MODE — once a booking has been created (via inline Add Charges /
  // Add Payment or Create Booking), any subsequent change to a booking-
  // affecting field flips the form into Edit Mode and the action button
  // becomes "Save Changes". This reuses the existing edit pipeline:
  //   • dates / room → updateBookingStay   (activity log + conflict checks)
  //   • everything else → updateBooking
  //   • items → replaceBookingItems
  // There is NO separate save path for Quick Booking; it's just another
  // consumer of the unified Booking Update pipeline.
  // ----------------------------------------------------------------------
  function currentSnapshot() {
    return JSON.stringify({
      propertyId, guestName, phone, email, checkIn, checkOut, arrivalTime, departureTime, effectiveAdults, effectiveKids,
      categorySelections, securityDepositAmount, securityDepositNotes,
      otherCharges, otherDescription, discount,
      totalOverride: overrideNum, taxesIncluded,
      leadSource, specialRequests, internalNotes,
      paymentFlags,
      items: items.map((i) => ({ ...i })),
    });
  }
  const savedSnapshotRef = useRef<string>("");
  const isDirty = !!createdBookingId && savedSnapshotRef.current !== "" && savedSnapshotRef.current !== currentSnapshot();

  const updateExisting = useMutation({
    mutationFn: async () => {
      if (!createdBookingId) throw new Error("Booking has not been created yet");
      if (errors.length > 0) throw new Error(errors[0]);
      const settings = await getPaymentSettings(propertyId).catch(() => DEFAULT_PAYMENT_SETTINGS);
      const roomDetails = formatQuickBookingRoomDetails(activeCategories, items);
      const depositAmt = Math.max(0, Number(securityDepositAmount) || 0);

      // 1. Dates (single source of truth — activity log + availability checks).
      await updateBookingStay({
        booking_id: createdBookingId,
        new_check_in: masterDates.check_in,
        new_check_out: masterDates.check_out,
        source: "manual",
        page: "Quick Booking",
        items,
      });

      // 2. Scalar booking fields (guests, pricing, override, deposit, payment flags).
      await updateBooking(createdBookingId, {
        guest_name: guestName.trim(),
        phone: normalizedPhone,
        email: email.trim() || null,
        expected_arrival_at: dayUse && arrivalTime ? stayTimeISO(masterDates.check_in, arrivalTime) : null,
        expected_departure_at: dayUse && departureTime ? stayTimeISO(masterDates.check_out, departureTime) : null,
        adults: effectiveAdults, children: effectiveKids, guests: effectiveAdults + effectiveKids,
        room_details: roomDetails,
        amount: pricing.total,
        subtotal: pricing.subtotal,
        taxes: pricing.taxes,
        tax_rate: pricing.taxRate,
        discount: pricing.discount,
        security_deposit_amount: depositAmt,
        security_deposit_status: depositAmt > 0 ? "held" : "none",
        security_deposit_notes: securityDepositNotes.trim() || null,
        notes: specialRequests.trim() || null,
        internal_notes: internalNotes.trim() || null,
        lead_source: leadSource || "Direct",
        source_channel: "PMS",
        total_override: overrideNum,
        taxes_included: taxesIncluded,
        allow_full_payment: paymentFlags?.allow_full_payment ?? settings.allow_full_payment,
        allow_part_payment: paymentFlags?.allow_part_payment ?? settings.allow_part_payment,
        allow_pay_at_hotel: paymentFlags?.allow_pay_at_hotel ?? settings.allow_pay_at_hotel,
        part_payment_type: "percent",
        part_payment_value: paymentFlags?.part_payment_value ?? settings.default_part_percent,
      });

      // 3. Rooms — replace booking_items (same path used by Detailed Edit).
      await replaceBookingItems(createdBookingId, items);

      // 4. Other Charges — keep a single "Quick Booking — other charges" row.
      const { listBookingCharges, createBookingCharge, deleteBookingCharge, updateBookingCharge } =
        await import("@/lib/booking-charges-api");
      const existingCharges = await listBookingCharges(createdBookingId);
      const ours = existingCharges.find((c) =>
        c.category === "Other" && (c.notes ?? "").includes("Quick Booking"),
      );
      if (otherCharges > 0) {
        if (ours) {
          await updateBookingCharge(ours.id, {
            other_description: otherDescription.trim() || "Quick Booking — other charges",
            quantity: 1,
            unit_price: otherCharges,
          });
        } else {
          await createBookingCharge({
            booking_id: createdBookingId,
            category: "Other",
            other_description: otherDescription.trim() || "Quick Booking — other charges",
            quantity: 1,
            unit_price: otherCharges,
            notes: "Captured via Quick Booking",
          });
        }
      } else if (ours) {
        await deleteBookingCharge(ours.id);
      }
    },
    onSuccess: () => {
      setSubmissionError(null);
      qc.invalidateQueries({ queryKey: ["bookings"] });
      qc.invalidateQueries({ queryKey: ["booking", createdBookingId] });
      qc.invalidateQueries({ queryKey: ["booking-items", createdBookingId] });
      savedSnapshotRef.current = currentSnapshot();
      toast.success("Booking updated");
    },
    onError: (e: any) => {
      const msg = formatBookingSaveError(e);
      setSubmissionError(msg);
      toast.error(msg);
    },
  });

  // After creation, allow Reception to keep adding charges/payments OR jump to detail.
  const [chargeOpen, setChargeOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);

  // Single source of truth: Charge Catalog (Operations → Charge Catalog).
  const { values: chargeCategories } = useChargeCategories();

  async function ensureBookingThen(open: (id: string) => void) {
    setSubmissionError(null);
    if (createdBookingId) {
      // If the user changed something after creation, persist before opening
      // the charge / payment dialog — guarantees pricing & balance are current.
      if (isDirty) {
        await updateExisting.mutateAsync().catch(() => null);
      }
      open(createdBookingId);
      return;
    }
    if (errors.length > 0) { toast.error(errors[0]); return; }
    await runBookingCreateAttempt({
      confirmNotDuplicate,
      onError: (msg) => {
        setSubmissionError(msg);
        toast.error(msg);
      },
      onProceed: async () => {
        const b = await save.mutateAsync({}).catch(() => null);
        if (b?.id) open(b.id);
      },
    });
  }

  async function handleCreateBookingClick() {
    setSubmissionError(null);
    await runBookingCreateAttempt({
      confirmNotDuplicate,
      onError: (msg) => {
        setSubmissionError(msg);
        toast.error(msg);
      },
      onProceed: () => {
        if (advanceAmount > 0 && paymentMode && paymentMode.trim().toLowerCase() !== "cash") {
          setAdvanceDialogOpen(true);
          return;
        }
        save.mutate({});
      },
    });
  }

  // (Stepper class removed — Adults / Kids / Rooms use the shared NumField.)

  return (
    <div className="min-h-screen bg-background">
      {dupGuard.dialog}
      <Topbar title="Quick Booking" subtitle="Fast Reception flow · shared pricing & inventory" />
      {isAllPropertiesMode && (
        <div className="mx-4 md:mx-8 mt-4 rounded-xl border border-gold/40 bg-gold-soft/15 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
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
      <div className="md:hidden sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-border bg-card/95 backdrop-blur px-3 py-2">
        <span className="font-display text-sm">Quick Booking</span>
        <button type="button" onClick={() => openCopilot()} className="rounded-full border border-gold/40 px-3 py-1 text-xs text-gold">Back to Copilot</button>
      </div>
      <div className="mx-auto max-w-2xl px-3 py-4 space-y-4 pb-32">

        {/* GROUP 1 — Stay dates (most-changed field, kept at top) */}
        <section className="luxe-card rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-gold">
            <Sparkles className="h-3.5 w-3.5" /> Stay
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Check-in">
              <input type="date" value={checkIn} onChange={(e) => updateDates(e.target.value, checkOut)} className="qb-input" />
            </Field>
            <Field label="Check-out">
              <input type="date" value={checkOut} min={checkIn} onChange={(e) => updateDates(checkIn, e.target.value)} className="qb-input" />
            </Field>
          </div>
          <div className="text-xs text-muted-foreground">
            {dayUse ? <span className="inline-flex rounded-md border border-gold/40 bg-gold-soft px-2 py-1 font-medium text-gold">Day-Use / Transit</span> : <>{nights} night{nights === 1 ? "" : "s"}</>}
          </div>
          {dayUse && <div className="grid grid-cols-2 gap-3">
            <Field label="Expected Arrival Time"><input type="time" value={arrivalTime} onChange={(e) => setArrivalTime(e.target.value)} className="qb-input" /></Field>
            <Field label="Expected Departure Time"><input type="time" value={departureTime} onChange={(e) => setDepartureTime(e.target.value)} className="qb-input" /></Field>
          </div>}
        </section>

        {/* GROUP 2 — Guest details (Mobile → Name → Email; phone is the unique key) */}
        <section className="luxe-card rounded-xl p-4 space-y-3">
          <div className="text-xs uppercase tracking-wider text-gold">Guest</div>
          <Field label="Mobile *">
            <PhoneField value={phone} onChange={setPhone} placeholder="98765 43210" showError />

          </Field>
          <Field label="Guest name *">
            <input value={guestName} onChange={(e) => setGuestName(e.target.value)} placeholder="Full name" className="qb-input" />
          </Field>
          <Field label="Email (optional)">
            <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="guest@example.com" inputMode="email" className="qb-input" />
          </Field>
          {linkedCustomer && (
            <div className="rounded-lg border border-gold/40 bg-gold-soft p-3">
              <div className="flex items-start gap-2">
                <UserCheck className="h-4 w-4 text-gold mt-0.5 shrink-0" />
                <div className="flex-1 min-w-0 text-sm">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] uppercase tracking-wider text-gold font-semibold">Existing Customer</span>
                    {linkedCustomer.total_bookings > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-gold/20 px-1.5 py-0.5 text-[10px] text-gold">
                        <Star className="h-2.5 w-2.5 fill-gold" /> Repeat
                      </span>
                    )}
                  </div>
                  <Link to="/customers/$id" params={{ id: linkedCustomer.id }} className="font-medium hover:text-gold">
                    {linkedCustomer.guest_name}
                  </Link>
                  <span className="text-muted-foreground"> · {linkedCustomer.phone}</span>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    {linkedCustomer.total_bookings} booking{linkedCustomer.total_bookings === 1 ? "" : "s"} · auto-linked by mobile
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* GROUP 3 — Occupancy + Rooms (kept side-by-side to reduce scroll)
            Adults / Kids: free numeric input, no artificial max, numeric
            keyboard on mobile. Same shared NumField as the Detailed Booking
            Form (identical validation surface). */}
        <section className="luxe-card rounded-xl p-4 space-y-3">
          <div className="text-xs uppercase tracking-wider text-gold">Occupancy & Rooms</div>
          <div className="grid grid-cols-2 gap-3">
            <NumField label="Adults" value={adults} min={1} onChange={setAdults} />
            <NumField label="Kids" value={kids} min={0} onChange={setKids} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            {roomCategories.map((cat) => {
              const sel = categorySelections[cat.name] ?? { rooms: 0, extraPerRoom: 0 };
              const inv = categoryInventories[cat.name] ?? { available: 0, max: 0, label: "Loading…" };
              const rate = resolvedRatesByType[cat.name] ?? cat.rate;
              return (
                <div key={cat.name} className="rounded-lg border border-border/50 p-2.5">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[11px] uppercase tracking-wider text-muted-foreground">{cat.name}</span>
                    <span className="text-[11px] font-medium text-gold">₹{rate.toLocaleString("en-IN")}/n</span>
                  </div>
                  <RoomStepper value={sel.rooms} min={0} max={Math.max(0, inv.max)} onChange={(n) => setRooms(cat.name, n)} />
                  <div className={cn("text-[11px] mt-1", inv.available <= 0 ? "text-destructive" : "text-muted-foreground")}>{inv.label}</div>
                  {sel.rooms > 0 && (
                    <div className="mt-2">
                      <NumField
                        label={`Extra Adults / ${cat.name.replace(/ Room$/i, "")} (₹500/n)`}
                        value={sel.extraPerRoom}
                        min={0}
                        max={3}
                        onChange={(n) => setExtraPerRoom(cat.name, n)}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="pt-2 border-t border-border/60">
            <button
              type="button"
              onClick={() => setScheduleOpen((v) => !v)}
              className="w-full inline-flex items-center justify-between text-xs text-gold hover:underline"
            >
              <span>+ Add Extra Room / Different Date Segment ({extraLines.length} added)</span>
              {scheduleOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            {scheduleOpen && (
              <div className="mt-3">
                <LineItemsEditor
                  items={extraLines}
                  onChange={setExtraLines}
                  minItems={0}
                  startIndex={2}
                  hideHeader
                  addButtonLabel="Add Room / Date Segment"
                />
              </div>
            )}
          </div>
        </section>

        {/* GROUP 4 — Other Charges + discount + deposit + override */}
        <section className="luxe-card rounded-xl p-4 space-y-3">
          <div className="text-xs uppercase tracking-wider text-gold">Adjustments &amp; Refundable Deposit</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Field label="Other charges (₹)">
              <NumField value={otherCharges} onChange={(n) => setOtherCharges(Math.max(0, Number(n) || 0))} min={0} />
            </Field>
            <Field label="Discount (₹)">
              <NumField value={discount} onChange={(n) => setDiscount(Math.max(0, Number(n) || 0))} min={0} />
            </Field>
            <Field label="Security Deposit (₹ · 0% GST)">
              <NumField value={securityDepositAmount} onChange={(n) => setSecurityDepositAmount(Math.max(0, Number(n) || 0))} min={0} />
            </Field>
          </div>
          {securityDepositAmount > 0 && (
            <Field label="Deposit notes (optional)">
              <input value={securityDepositNotes} onChange={(e) => setSecurityDepositNotes(e.target.value)} placeholder="e.g. Refundable damage hold" className="qb-input" />
            </Field>
          )}
          {otherCharges > 0 && (
            <Field label="Other charges description">
              <input value={otherDescription} onChange={(e) => setOtherDescription(e.target.value)} placeholder="e.g. Airport pickup" className="qb-input" />
            </Field>
          )}
          <div className="text-[11px] text-muted-foreground leading-snug">
            Override the Final Amount inline on the Pricing Summary below.
            Lower override → Discount auto-derived · Higher override → Room Charges auto-increase.
            Identical logic to the Detailed Booking Form.
          </div>
        </section>

        {/* GROUP 5 — Pricing breakdown (shared component, editable override — parity with Detailed) */}
        <PricingBreakdownCard
          pricing={pricing}
          editable={true}
          overrideValue={totalOverride}
          onOverrideChange={setTotalOverride}
          onTaxesIncludedChange={setTaxesIncluded}
          nights={masterDates.nights}
          party={{ adults: effectiveAdults, children: effectiveKids }}
        />

        {/* GROUP 5b — More Options (parity: lead source, requests, notes, per-booking payment flags) */}
        <section className="luxe-card rounded-xl">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            className="w-full flex items-center justify-between p-4 text-left"
          >
            <span className="text-xs uppercase tracking-wider text-gold">More Options</span>
            {moreOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
          </button>
          {moreOpen && (
            <div className="px-4 pb-4 space-y-3">
              <Field label="Lead Source">
                <select value={leadSource} onChange={(e) => { leadSourceTouchedRef.current = true; setLeadSource(e.target.value); }} className="qb-input">
                  {leadSources.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
              <Field label="Special Requests (guest-facing)">
                <textarea rows={2} value={specialRequests} onChange={(e) => setSpecialRequests(e.target.value)} placeholder="Early check-in, high floor, etc." className="qb-input resize-none" />
              </Field>
              <Field label="Internal Notes (never shared)">
                <textarea rows={2} value={internalNotes} onChange={(e) => setInternalNotes(e.target.value)} placeholder="Internal remarks" className="qb-input resize-none" />
              </Field>
              {paymentFlags && (
                <PaymentSettingsSection
                  value={paymentFlags}
                  onChange={setPaymentFlags}
                  hint="Override global payment settings for this booking only."
                />
              )}
            </div>
          )}
        </section>


        {/* GROUP 6 — Inline advance + actions */}
        <section className="luxe-card rounded-xl p-4 space-y-3">
          <div className="text-xs uppercase tracking-wider text-gold">Initial Advance (optional)</div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount (₹)">
              <NumField value={advanceAmount} onChange={(n) => setAdvanceAmount(Math.max(0, Math.min(pricing.grandTotal, Number(n) || 0)))} min={0} />
            </Field>
            <Field label="Mode">
              <select value={paymentMode} disabled={paymentModesLoading} onChange={(e) => setPaymentMode(e.target.value)} className="qb-input">
                {paymentModesLoading && <option value="">Loading…</option>}
                {paymentModes.map((m) => <option key={m}>{m}</option>)}
              </select>
            </Field>
          </div>
          {advanceAmount > 0 && paymentMode && paymentMode.trim().toLowerCase() !== "cash" && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
              <span>
                {isSuperAdminPaymentEmail(user?.email, role)
                  ? "You will be prompted to attach a payment screenshot or proceed without attachment when saving."
                  : "Non-cash advances require a screenshot. You will be prompted to attach it when saving."}
              </span>
              {!isSuperAdminPaymentEmail(user?.email, role) && (
                <button
                  type="button"
                  onClick={() => setAdvanceAmount(0)}
                  className="rounded-md border border-amber-400/50 bg-background/60 px-2.5 py-1 font-medium text-foreground hover:border-gold"
                >
                  Continue without Payment (₹0 Advance)
                </button>
              )}
            </div>
          )}
        </section>

        {errors.length > 0 && (
          <div className="text-xs text-destructive bg-destructive/10 rounded-md px-3 py-2">
            {errors[0]}
          </div>
        )}

        {createdBookingId && (
          <div className="rounded-md border border-gold/40 bg-gold-soft/50 px-3 py-2 text-sm">
            Booking saved.{" "}
            <button onClick={() => navigate({ to: "/bookings/$id", params: { id: createdBookingId } })} className="underline text-gold font-medium">
              Open detail →
            </button>
          </div>
        )}
      </div>

      {/* Sticky action bar */}
      <div className="fixed bottom-0 left-0 right-0 z-30 bg-card/95 backdrop-blur border-t border-border" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        {submissionError && (
          <div className="mx-auto max-w-2xl px-3 pt-2">
            <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {submissionError}
            </div>
          </div>
        )}
        <div className="mx-auto max-w-2xl px-3 py-2.5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => ensureBookingThen(() => setChargeOpen(true))}
            disabled={save.isPending}
            className="flex-1 inline-flex items-center justify-center rounded-md border border-border bg-card text-sm py-2.5 font-medium hover:bg-secondary disabled:opacity-50"
          >
            Add Charges
          </button>
          <button
            type="button"
            onClick={() => ensureBookingThen(() => setPaymentOpen(true))}
            disabled={save.isPending}
            className="flex-1 inline-flex items-center justify-center rounded-md border border-border bg-card text-sm py-2.5 font-medium hover:bg-secondary disabled:opacity-50"
          >
            Add Payment
          </button>
          {!createdBookingId ? (
            <button
              type="button"
              onClick={handleCreateBookingClick}
              disabled={save.isPending || errors.length > 0}
              className="flex-[1.2] inline-flex items-center justify-center gap-1.5 rounded-md gold-gradient text-charcoal text-sm py-2.5 font-medium disabled:opacity-50"
            >
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Create Booking
            </button>
          ) : isDirty ? (
            <button
              type="button"
              onClick={() => updateExisting.mutate()}
              disabled={updateExisting.isPending || errors.length > 0}
              className="flex-[1.2] inline-flex items-center justify-center gap-1.5 rounded-md gold-gradient text-charcoal text-sm py-2.5 font-medium disabled:opacity-50"
            >
              {updateExisting.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Save Changes
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigate({ to: "/bookings/$id", params: { id: createdBookingId } })}
              className="flex-[1.2] inline-flex items-center justify-center rounded-md gold-gradient text-charcoal text-sm py-2.5 font-medium"
            >
              View Booking
            </button>
          )}
        </div>
      </div>

      {/* Reused dialogs — identical to the ones the booking detail screen uses */}
      {chargeOpen && createdBookingId && (
        <ChargeFormDialog
          open={chargeOpen}
          onOpenChange={setChargeOpen}
          bookingId={createdBookingId}
          categories={chargeCategories}
          editing={null}
        />
      )}
      {paymentOpen && createdBookingId && (
        <AddBookingPaymentModal
          bookingId={createdBookingId}
          customerId={createdCustomerId ?? null}
          maxAmount={Math.max(0, pricing.grandTotal - advanceAmount)}
          payment={null}
          onClose={() => setPaymentOpen(false)}
          onSaved={() => setPaymentOpen(false)}
        />
      )}
      <AdvanceAttachmentDialog
        open={advanceDialogOpen}
        onOpenChange={setAdvanceDialogOpen}
        amount={advanceAmount}
        paymentMode={paymentMode}
        isSuperAdmin={isSuperAdminPaymentEmail(user?.email, role)}
        isSubmitting={save.isPending}
        onSaveWithAttachment={(attachment) => save.mutate({ attachment })}
        onProceedWithoutAttachment={() => save.mutate({})}
        onContinueWithoutPayment={() => {
          setAdvanceAmount(0);
          save.mutate({ skipAdvance: true });
        }}
      />
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

// Stepper removed — Adults / Kids / Rooms now use the shared <NumField />
// for free numeric input with paste-safe inventory clamping. Kept
// intentionally empty to preserve the file's export surface stability.

