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
import { useActivePropertyId } from "@/context/property-context";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { Loader2, Sparkles, Star, UserCheck, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";

import { type CustomerRow } from "@/lib/customers-api";
import { useExistingCustomerByPhone } from "@/lib/customer-resolution";
import { computeBookingDatesFromItems, computePricing } from "@/lib/pricing";
import { summarizeActiveBookingRoomDetails } from "@/lib/booking-pricing-sync";
import { PricingBreakdownCard } from "@/components/pricing-breakdown";
import { LineItemsEditor, type LineItem, nightsOf } from "@/components/line-items-editor";
import { useResolvedRate } from "@/hooks/use-resolved-rate";
import { useRoomTypeAvailability, maxSelectableRooms } from "@/lib/room-inventory";
import { submitNewBooking } from "@/lib/booking-create";
import { useDuplicateBookingGuard } from "@/components/duplicate-booking-warning-dialog";
import { updateBooking, type BookingInput } from "@/lib/bookings-api";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import { updateBookingStay } from "@/lib/booking-stay";
import { replaceBookingItems } from "@/lib/booking-items-api";
import { allocateGuestsToLines, applyPerRoomGuests } from "@/lib/guest-allocation";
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
    { title: "Quick Booking — Hotel Excella Operations" },
    { name: "description", content: "Create Hotel Excella reception bookings with inventory rates and guest parties." },
    { property: "og:title", content: "Quick Booking — Hotel Excella Operations" },
    { property: "og:description", content: "Create Hotel Excella reception bookings with inventory rates and guest parties." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: QuickBookingGate,
});

// PAYMENT_MODES legacy fallback kept only for zero-import initial paint;
// the actual dropdown reads `usePaymentModes()` (Master Data → Finance).
const PAYMENT_MODES = ["Cash", "UPI", "Card", "Bank Transfer", "Other"];

function makeRoomLine(room_type: string, rooms: number, adults: number, children: number, check_in: string, check_out: string, rate: number): LineItem {
  return {
    room_type, rooms, adults, children, check_in, check_out,
    breakfast_included: false, extra_bed: 0, rate,
    early_check_in: false, early_check_in_slot: null,
    late_check_out: false, late_check_out_slot: null,
    pet_size: "none", extra_adults: 0, drivers: 0,
  };
}

function QuickBookingGate() {
  const propertyId = useActivePropertyId();
  // Quick Booking's steppers are the original hotel's categories; other hotels use the full form.
  if (propertyId !== "hotel-excella") {
    return (
      <div className="mx-auto max-w-lg p-6">
        <div className="luxe-card rounded-xl border border-gold/30 p-6 text-center space-y-3">
          <h1 className="font-display text-xl">Quick Booking is for Hotel Excella</h1>
          <p className="text-sm text-muted-foreground">Use New Booking to book rooms at this hotel with its own room categories and tariffs.</p>
          <Link to="/bookings/new" className="inline-flex rounded-md bg-gold px-4 py-2 text-sm font-medium text-black">Open New Booking</Link>
        </div>
      </div>
    );
  }
  return <QuickBookingPage />;
}

function QuickBookingPage() {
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
    setDepartureTime((current) => departureAfterDateChange(nextIn, nextOut, current));
  };
  const nights = Math.max(1, nightsOf({ check_in: checkIn, check_out: checkOut }));

  // ---- Guest ----
  const [guestName, setGuestName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [linkedCustomer, setLinkedCustomer] = useState<CustomerRow | null>(null);

  // ---- Occupancy & rooms ----
  const [adults, setAdults] = useState(2);
  const [kids, setKids] = useState(0);
  const [oakRooms, setOakRooms] = useState(1);
  const [mappleRooms, setMappleRooms] = useState(0);
  const [oakExtraPerRoom, setOakExtraPerRoom] = useState(0);
  const [mappleExtraPerRoom, setMappleExtraPerRoom] = useState(0);
  const [extraLines, setExtraLines] = useState<LineItem[]>([]);
  const [scheduleOpen, setScheduleOpen] = useState(false);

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
    queryKey: ["app-settings", "payment_settings"],
    queryFn: getPaymentSettings,
    staleTime: 5 * 60 * 1000,
  });
  const { data: opsSettings } = useQuery({ queryKey: ["ops-settings"], queryFn: getOpsSettings, staleTime: 5 * 60 * 1000 });
  const propertyTaxRate = (opsSettings?.tax_rate_percent ?? 5) / 100;
  const [paymentFlags, setPaymentFlags] = useState<BookingPaymentFlags | null>(null);
  useEffect(() => {
    if (!paymentDefaultsLoaded || !paymentDefaults) return;
    if (paymentFlags) return;
    setPaymentFlags({
      allow_full_payment: paymentDefaults.allow_full_payment,
      allow_part_payment: paymentDefaults.allow_part_payment,
      allow_pay_at_hotel: paymentDefaults.allow_pay_at_hotel,
      part_payment_value: paymentDefaults.default_part_percent,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentDefaultsLoaded, paymentDefaults]);

  // ---- More Options (lead source / requests / internal notes) ----
  const [leadSource, setLeadSource] = useState<string>("Direct");
  const [specialRequests, setSpecialRequests] = useState<string>("");
  const [internalNotes, setInternalNotes] = useState<string>("");
  const { values: leadSources } = useMasterData("lead_source", [...LEAD_SOURCES]);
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

  // ---- Rate resolution (same hook as Detailed form) ----
  const oakRate = useResolvedRate("Oak Room", checkIn, checkOut, false);
  const mappleRate = useResolvedRate("Mapple Room", checkIn, checkOut, false);

  // ---- Inventory (same hook + helper as Detailed form) ----
  const { data: availability } = useRoomTypeAvailability(checkIn, checkOut);
  const oakInv = maxSelectableRooms(availability, "Oak Room", oakRooms);
  const mappleInv = maxSelectableRooms(availability, "Mapple Room", mappleRooms);

  // Clamp room counts to inventory (single guard rail — UI prevents in the steppers too).
  useEffect(() => {
    if (oakRooms > oakInv.max) setOakRooms(Math.max(0, oakInv.max));
  }, [oakInv.max]); // eslint-disable-line
  useEffect(() => {
    if (mappleRooms > mappleInv.max) setMappleRooms(Math.max(0, mappleInv.max));
  }, [mappleInv.max]); // eslint-disable-line

  // ---- Line items (rooms only — Other Charges is persisted via booking_charges) ----
  // Guest distribution + Extra Adult derivation is delegated to the shared
  // Guest Allocation Engine so Quick Booking behaves exactly like every other
  // booking creation path.
  const items = useMemo(() => {
    const base: LineItem[] = [];
    const usesPerRoomMultiplier = oakExtraPerRoom > 0 || mappleExtraPerRoom > 0;
    if (oakRooms > 0) {
      const line = makeRoomLine("Oak Room", oakRooms, 0, 0, checkIn, checkOut, oakRate);
      base.push(usesPerRoomMultiplier
        ? applyPerRoomGuests(line, { rooms: oakRooms, adultsPerRoom: 2 + oakExtraPerRoom, extraAdultsPerRoom: oakExtraPerRoom })
        : line);
    }
    if (mappleRooms > 0) {
      const line = makeRoomLine("Mapple Room", mappleRooms, 0, 0, checkIn, checkOut, mappleRate);
      base.push(usesPerRoomMultiplier
        ? applyPerRoomGuests(line, { rooms: mappleRooms, adultsPerRoom: 2 + mappleExtraPerRoom, extraAdultsPerRoom: mappleExtraPerRoom })
        : line);
    }
    const primaryAllocated = base.length === 0
      ? []
      : usesPerRoomMultiplier
        ? base.map((l, idx) => (idx === 0 ? { ...l, children: kids } : l))
        : allocateGuestsToLines(base, { adults, children: kids });
    return [...primaryAllocated, ...extraLines];
  }, [oakRooms, mappleRooms, oakExtraPerRoom, mappleExtraPerRoom, adults, kids, checkIn, checkOut, oakRate, mappleRate, extraLines]);

  const masterDates = useMemo(
    () => computeBookingDatesFromItems(items, { check_in: checkIn, check_out: checkOut }),
    [items, checkIn, checkOut],
  );
  const effectiveAdults = useMemo(
    () => (oakExtraPerRoom > 0 || mappleExtraPerRoom > 0 || extraLines.length > 0)
      ? items.reduce((s, i) => s + (i.adults || 0), 0)
      : adults,
    [items, oakExtraPerRoom, mappleExtraPerRoom, extraLines.length, adults],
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
  const { modes: paymentModes } = usePaymentModes();
  const [paymentMode, setPaymentMode] = useState("Cash");

  // ---- Validation guard rails ----
  const errors = useMemo(() => {
    const e: string[] = [];
    if (!guestName.trim()) e.push("Guest name is required");
    if (!phoneValid) e.push("Enter a valid phone number for the selected country");
    if (!checkIn || !checkOut || checkOut < checkIn) e.push("Check-out cannot be before Check-in");
    if (dayUse && arrivalTime && departureTime && departureTime <= arrivalTime) e.push("Day-use departure must be after arrival");
    if (oakRooms + mappleRooms + extraLines.reduce((s, l) => s + Math.max(1, l.rooms || 1), 0) < 1) e.push("Select at least one room");
    if (oakRooms > oakInv.max || mappleRooms > mappleInv.max) e.push("Room count exceeds available inventory");
    if (effectiveAdults < 1) e.push("At least one adult required");
    return e;
  }, [guestName, phoneValid, checkIn, checkOut, oakRooms, mappleRooms, extraLines, oakInv.max, mappleInv.max, effectiveAdults, dayUse, arrivalTime, departureTime]);

  // ---- Booking creation (shared submitNewBooking helper) ----
  const [createdBookingId, setCreatedBookingId] = useState<string | null>(null);
  const [createdCustomerId, setCreatedCustomerId] = useState<string | null>(null);

  const dupGuard = useDuplicateBookingGuard();
  const confirmNotDuplicate = () => dupGuard.confirm({
    phone: normalizedPhone, customerId: linkedCustomer?.id ?? null, checkIn, checkOut,
  });

  const save = useMutation({
    mutationFn: async () => {
      if (errors.length > 0) throw new Error(errors[0]);
      const settings = await getPaymentSettings().catch(() => DEFAULT_PAYMENT_SETTINGS);
      const totalRooms = oakRooms + mappleRooms;
      const roomDetails = summarizeActiveBookingRoomDetails(items as any[]) || [
        oakRooms > 0 ? `Oak × ${oakRooms}` : null,
        mappleRooms > 0 ? `Mapple × ${mappleRooms}` : null,
      ].filter(Boolean).join(", ");
      const depositAmt = Math.max(0, Number(securityDepositAmount) || 0);

      const booking: Omit<BookingInput, "customer_id"> = {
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
        booking,
        items, // rooms only — Other Charges is NOT in booking_items
        advance: advanceAmount > 0 ? { amount: advanceAmount, payment_mode: paymentMode } : undefined,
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
      qc.invalidateQueries({ queryKey: ["bookings"] });
      setCreatedBookingId(b.id);
      setCreatedCustomerId(b.customer_id);
      savedSnapshotRef.current = currentSnapshot();
      toast.success(`Booking ${b.booking_reference} created`);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not create booking"),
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
      checkIn, checkOut, arrivalTime, departureTime, effectiveAdults, effectiveKids, oakRooms, mappleRooms,
      oakExtraPerRoom, mappleExtraPerRoom, securityDepositAmount, securityDepositNotes,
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
      const settings = await getPaymentSettings().catch(() => DEFAULT_PAYMENT_SETTINGS);
      const roomDetails = summarizeActiveBookingRoomDetails(items as any[]) || [
        oakRooms > 0 ? `Oak × ${oakRooms}` : null,
        mappleRooms > 0 ? `Mapple × ${mappleRooms}` : null,
      ].filter(Boolean).join(", ");
      const depositAmt = Math.max(0, Number(securityDepositAmount) || 0);

      // 1. Dates (single source of truth — activity log + availability checks).
      await updateBookingStay({
        booking_id: createdBookingId,
        new_check_in: masterDates.check_in,
        new_check_out: masterDates.check_out,
        source: "manual",
        page: "Quick Booking",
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
      qc.invalidateQueries({ queryKey: ["bookings"] });
      qc.invalidateQueries({ queryKey: ["booking", createdBookingId] });
      qc.invalidateQueries({ queryKey: ["booking-items", createdBookingId] });
      savedSnapshotRef.current = currentSnapshot();
      toast.success("Booking updated");
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not update booking"),
  });

  // After creation, allow Reception to keep adding charges/payments OR jump to detail.
  const [chargeOpen, setChargeOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);

  // Single source of truth: Charge Catalog (Operations → Charge Catalog).
  const { values: chargeCategories } = useChargeCategories();

  async function ensureBookingThen(open: (id: string) => void) {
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
    if (!(await confirmNotDuplicate())) return;
    const b = await save.mutateAsync().catch(() => null);
    if (b?.id) open(b.id);
  }

  // (Stepper class removed — Adults / Kids / Rooms use the shared NumField.)

  return (
    <div className="min-h-screen bg-background">
      {dupGuard.dialog}
      <Topbar title="Quick Booking" subtitle="Fast Reception flow · shared pricing & inventory" />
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
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div>
              <span className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1">Oak Rooms</span>
              <RoomStepper value={oakRooms} min={0} max={Math.max(0, oakInv.max)} onChange={setOakRooms} />
              <div className={cn("text-[11px] mt-1", oakInv.available <= 0 ? "text-destructive" : "text-muted-foreground")}>{oakInv.label}</div>
              {oakRooms > 0 && (
                <div className="mt-2">
                  <NumField label="Extra Adults / Oak Room (₹500/n)" value={oakExtraPerRoom} min={0} max={3} onChange={setOakExtraPerRoom} />
                </div>
              )}
            </div>
            <div>
              <span className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1">Mapple Rooms</span>
              <RoomStepper value={mappleRooms} min={0} max={Math.max(0, mappleInv.max)} onChange={setMappleRooms} />
              <div className={cn("text-[11px] mt-1", mappleInv.available <= 0 ? "text-destructive" : "text-muted-foreground")}>{mappleInv.label}</div>
              {mappleRooms > 0 && (
                <div className="mt-2">
                  <NumField label="Extra Adults / Mapple Room (₹500/n)" value={mappleExtraPerRoom} min={0} max={3} onChange={setMappleExtraPerRoom} />
                </div>
              )}
            </div>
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
                <select value={leadSource} onChange={(e) => setLeadSource(e.target.value)} className="qb-input">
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
              <select value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)} className="qb-input">
                {paymentModes.map((m) => <option key={m}>{m}</option>)}
              </select>
            </Field>
          </div>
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
              onClick={async () => { if (await confirmNotDuplicate()) save.mutate(); }}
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

