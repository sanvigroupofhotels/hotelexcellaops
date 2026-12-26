import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { motion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { assertZeroBookingAllowed, getBooking, updateBooking } from "@/lib/bookings-api";
import { useAuth } from "@/lib/auth";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";
import { updateBookingStay } from "@/lib/booking-stay";
import { syncExpectedTimes } from "@/lib/expected-time-charges";

/** Local HH:mm from a stored timestamp (empty when unset). */
const hhmmLocal = (iso: string | null | undefined) =>
  iso ? new Date(iso).toTimeString().slice(0, 5) : "";
import { listBookingItems, replaceBookingItems, rowToLineItem } from "@/lib/booking-items-api";
import { type LineItem, lineSubtotal, nightsOf } from "@/components/line-items-editor";
import { aggregateGuests, computeBookingDatesFromItems, computePricing, DEFAULT_TAX_RATE } from "@/lib/pricing";
import { summarizeActiveBookingRoomDetails } from "@/lib/booking-pricing-sync";
import { PricingBreakdownCard, StickyPricingFooter } from "@/components/pricing-breakdown";
import { useResolvedRate } from "@/hooks/use-resolved-rate";
import { NumField } from "@/components/num-field";
import {
  StayFormSections, emptyStayValue, primaryToLineItem, lineItemToPrimary,
  type SharedStayValue,
} from "@/components/shared/stay-form-sections";

import { useUserRole } from "@/hooks/use-role";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { BookingPropertyGuard, resolveBookingPropertyAccess } from "@/components/booking-property-guard";
import { ArrowLeft, Loader2, Save } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { PaymentSettingsSection, type BookingPaymentFlags } from "@/components/payment-settings-section";
import { AdvanceAttachmentDialog, type AdvanceAttachmentPayload } from "@/components/advance-attachment-dialog";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import { createBookingPayment } from "@/lib/booking-payments-api";

export const Route = createFileRoute("/_authenticated/bookings_/$id_/edit")({
  head: () => ({ meta: [
    { title: "Edit Booking — Hotel Excella Operations" },
    { name: "description", content: "Update Hotel Excella booking details, rooms and guest parties." },
    { property: "og:title", content: "Edit Booking — Hotel Excella Operations" },
    { property: "og:description", content: "Update Hotel Excella booking details, rooms and guest parties." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: EditBooking,
});

const inputCls =
  "w-full bg-input/60 border border-border rounded-md px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40 focus:border-gold/50 transition";

function EditBooking() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const activePropertyId = useActivePropertyId();
  const { properties, setActivePropertyId, isLoading: propertyLoading } = useProperty();
  const { data: b, isLoading } = useQuery({ queryKey: ["booking", id], queryFn: () => getBooking(id) });
  const propertyMismatch = Boolean(b?.property_id && activePropertyId !== "all" && b.property_id !== activePropertyId);
  const { data: existingItems = [] } = useQuery({
    queryKey: ["booking-items", id], queryFn: () => listBookingItems(id), enabled: !!b && !propertyMismatch,
  });

  const [stay, setStay] = useState<SharedStayValue>(() => emptyStayValue());
  const [extras, setExtras] = useState<LineItem[]>([]);
  const [advancePaid, setAdvancePaid] = useState<number>(0);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [totalOverride, setTotalOverride] = useState<number | null>(null);
  const [taxesIncluded, setTaxesIncluded] = useState<boolean>(false);
  const [securityDepositAmount, setSecurityDepositAmount] = useState<number>(0);
  const [securityDepositStatus, setSecurityDepositStatus] = useState<"none" | "held" | "refunded" | "forfeited">("none");
  const [securityDepositNotes, setSecurityDepositNotes] = useState<string>("");
  // P0 — Override-rate preservation: capture the original per-night rate stamped on
  // the primary booking_item at load time. When reception extends the stay (or makes
  // any edit), this rate is reapplied to every night — including the newly added
  // ones — so a custom/overridden rate never silently reverts to the default tariff.
  // null means "no original rate captured yet" → fall back to useResolvedRate().
  const [originalPrimaryRate, setOriginalPrimaryRate] = useState<number | null>(null);
  // P0 — Pro-rata override extension: when reception extends/changes nights on
  // a booking that already has an overridden Total Amount, scale the override
  // by (newNights / originalNights) so the per-night agreed price holds.
  // The original snapshot is captured at load time once; subsequent date
  // changes recompute the visible override automatically (effect below).
  const [originalOverride, setOriginalOverride] = useState<number | null>(null);
  const [originalNights, setOriginalNights] = useState<number | null>(null);
  const [paymentFlags, setPaymentFlags] = useState<BookingPaymentFlags>({
    allow_full_payment: true, allow_part_payment: true, allow_pay_at_hotel: true, part_payment_value: 25,
  });
  const [loaded, setLoaded] = useState(false);
  const { isAdmin, canManage, isLoading: roleLoading } = useUserRole();


  useEffect(() => {
    if (!b || loaded) return;
    setStay((s) => ({
      ...s,
      guest_name: b.guest_name ?? "",
      phone: b.phone ?? "", email: b.email ?? "",
      lead_source: (b as any).lead_source ?? "Direct",
      adults: b.adults, children: b.children, guests: b.guests,
      check_in: b.check_in, check_out: b.check_out,
      discount: Number((b as any).discount ?? 0),
      special_requests: b.notes ?? "",
      expected_arrival_time: hhmmLocal((b as any).expected_arrival_at),
      expected_departure_time: hhmmLocal((b as any).expected_departure_at),
      internal_notes: b.internal_notes ?? "",
    }));
    setAdvancePaid(Number(b.advance_paid ?? 0));
    setRoomId((b as any).room_id ?? null);
    setTotalOverride((b as any).total_override == null ? null : Number((b as any).total_override));
    setTaxesIncluded(!!(b as any).taxes_included);
    setSecurityDepositAmount(Number((b as any).security_deposit_amount ?? 0) || 0);
    setSecurityDepositStatus(((b as any).security_deposit_status ?? "none") as any);
    setSecurityDepositNotes((b as any).security_deposit_notes ?? "");
    if ((b as any).total_override != null) {
      const nights = Math.max(1, Math.round((new Date(b.check_out + "T00:00:00").getTime() - new Date(b.check_in + "T00:00:00").getTime()) / 86400000));
      setOriginalOverride(Number((b as any).total_override));
      setOriginalNights(nights);
    }
    setPaymentFlags({
      allow_full_payment: (b as any).allow_full_payment !== false,
      allow_part_payment: (b as any).allow_part_payment !== false,
      allow_pay_at_hotel: (b as any).allow_pay_at_hotel !== false,
      part_payment_value: Number((b as any).part_payment_value) || 25,
    });
  }, [b, loaded]);

  useEffect(() => {
    if (!b || existingItems.length === 0 || loaded) return;
    const activeRows = existingItems.filter((it) => it.item_status !== "Removed" && it.item_status !== "Cancelled");
    if (activeRows.length === 0) return;
    const items = activeRows.map(rowToLineItem);
    setStay((s) => ({ ...s, ...lineItemToPrimary(items[0]) } as SharedStayValue));
    setExtras(items.slice(1));
    // Preserve the rate that was already agreed with the guest. Newly added
    // nights (stay extensions) inherit this same rate via primaryToLineItem.
    const primaryRate = Number(items[0]?.rate);
    if (Number.isFinite(primaryRate) && primaryRate > 0) setOriginalPrimaryRate(primaryRate);
    setLoaded(true);
  }, [b, existingItems, loaded]);

  // Pro-rata override extension: keep visible Total Amount in sync with nights.
  // Runs only when an override existed at load time; if the user later edits
  // the Total Amount field manually, that becomes the new baseline (originals
  // are updated below in the NumField onChange).
  useEffect(() => {
    if (!loaded || originalOverride == null || !originalNights || originalNights <= 0) return;
    if (!stay.check_in || !stay.check_out || stay.check_out < stay.check_in) return;
    const nights = Math.max(1, Math.round((new Date(stay.check_out + "T00:00:00").getTime() - new Date(stay.check_in + "T00:00:00").getTime()) / 86400000));
    if (nights === originalNights) return;
    const next = Math.round((originalOverride / originalNights) * nights);
    setTotalOverride((cur) => (cur === next ? cur : next));
  }, [loaded, originalOverride, originalNights, stay.check_in, stay.check_out]);

  const resolvedRate = useResolvedRate(stay.room_type, stay.check_in, stay.check_out, stay.breakfast_included, b?.property_id);
  // If the booking already had an overridden rate, keep using it; otherwise fall
  // back to the standard rates engine. Switching room type clears the override.
  const effectivePrimaryRate =
    originalPrimaryRate != null && stay.room_type === (existingItems[0]?.room_type ?? stay.room_type)
      ? originalPrimaryRate
      : resolvedRate;
  const activeHeldDeposit = securityDepositStatus === "held" || (securityDepositStatus === "none" && securityDepositAmount > 0)
    ? Math.max(0, securityDepositAmount)
    : 0;
  const { pricing, roomCharges, extraCharges, nights } = useMemo(() => {
    const primary = primaryToLineItem(stay, effectivePrimaryRate);
    const all = [primary, ...extras];
    const p = computePricing(all, Number(stay.discount) || 0, DEFAULT_TAX_RATE, {
      totalOverride,
      taxesIncluded,
      securityDeposit: activeHeldDeposit,
    });
    const d = computeBookingDatesFromItems(all, { check_in: stay.check_in, check_out: stay.check_out });
    return {
      pricing: p,
      roomCharges: lineSubtotal(primary),
      extraCharges: extras.reduce((s, i) => s + lineSubtotal(i), 0),
      nights: d.nights,
    };
  }, [stay, extras, effectivePrimaryRate, totalOverride, taxesIncluded, activeHeldDeposit]);

  const amount = pricing.total;
  const balance = Math.max(0, pricing.grandTotal - Number(advancePaid));

  const { user } = useAuth();
  const { role } = useUserRole();
  const isSuperAdminBooking = isSuperAdminPaymentEmail(user?.email, role);
  const { modes: paymentModes = [], isLoading: paymentModesLoading } = usePaymentModes({ purpose: "collection" });
  const [advancePaymentMode, setAdvancePaymentMode] = useState<string>("");
  const [advanceDialogOpen, setAdvanceDialogOpen] = useState(false);

  useEffect(() => {
    if (paymentModes.length > 0 && (!advancePaymentMode || !paymentModes.includes(advancePaymentMode))) {
      setAdvancePaymentMode(paymentModes[0]);
    }
  }, [paymentModes, advancePaymentMode]);

  const existingAdvancePaid = Number(b?.advance_paid ?? 0);
  const addedAdvance = Math.max(0, Number(advancePaid) - existingAdvancePaid);

  const save = useMutation({
    mutationFn: async (opts?: { skipNewAdvance?: boolean; attachment?: AdvanceAttachmentPayload }) => {
      assertZeroBookingAllowed(pricing.total, Number(stay.discount) || 0, pricing.itemsTotal, user?.email);
      const primary = primaryToLineItem(stay, effectivePrimaryRate);
      const allLines = [primary, ...extras];
      const masterDates = computeBookingDatesFromItems(allLines, { check_in: stay.check_in, check_out: stay.check_out });
      const roomDetails = summarizeActiveBookingRoomDetails(allLines as any[]) ?? `${stay.room_type} × ${stay.rooms}`;
      // Stay mutations (dates/room) go through the single source of truth.
      // It enforces conflict/maintenance/in-the-past rules and writes activity_log.
      if (
        b &&
        (masterDates.check_in !== b.check_in ||
          masterDates.check_out !== b.check_out ||
          roomId !== ((b as any).room_id ?? null))
      ) {
        await updateBookingStay({
          booking_id: id,
          new_check_in: masterDates.check_in,
          new_check_out: masterDates.check_out,
          new_room_id: roomId ?? undefined,
          source: "manual",
          page: "Edit Booking",
          items: allLines,
        });
      }
      const nextExpectedArrivalIso = stay.expected_arrival_time
        ? new Date(`${stay.check_in}T${stay.expected_arrival_time}`).toISOString()
        : null;
      const nextExpectedDepartureIso = stay.expected_departure_time
        ? new Date(`${stay.check_out}T${stay.expected_departure_time}`).toISOString()
        : null;
      if (b) {
        const { normTimestampIso } = await import("@/lib/booking-items-api");
        const changes: Record<string, { from: any; to: any }> = {};
        const cmp: [string, any, any][] = [
          ["check_in", b.check_in, masterDates.check_in], ["check_out", b.check_out, masterDates.check_out],
          ["guest_name", b.guest_name, stay.guest_name], ["phone", b.phone, stay.phone], ["email", (b as any).email, stay.email],
          ["lead_source", (b as any).lead_source, stay.lead_source || "Direct"],
          ["guests", (b as any).guests, stay.guests], ["amount", Number(b.amount), amount],
          ["room_details", (b as any).room_details, roomDetails],
        ];
        for (const [k, f, t] of cmp) if ((f ?? "") !== (t ?? "")) changes[k] = { from: f ?? null, to: t ?? null };
        if (normTimestampIso((b as any).expected_arrival_at) !== normTimestampIso(nextExpectedArrivalIso)) {
          changes.expected_arrival_at = { from: (b as any).expected_arrival_at ?? null, to: nextExpectedArrivalIso };
        }
        if (normTimestampIso((b as any).expected_departure_at) !== normTimestampIso(nextExpectedDepartureIso)) {
          changes.expected_departure_at = { from: (b as any).expected_departure_at ?? null, to: nextExpectedDepartureIso };
        }
        if (Object.keys(changes).length) {
          const { logBookingActivity } = await import("@/lib/booking-activities-api");
          void logBookingActivity({
            booking_id: id, action: "booking_updated",
            notes: Object.entries(changes).map(([k, v]) => `${k}: ${v.from ?? "—"} → ${v.to ?? "—"}`).join(" · "),
            metadata: { changes },
          }).catch(() => {});
        }
      }
      const nextDepositAmount = Math.max(0, Number(securityDepositAmount) || 0);
      const nextDepositStatus = nextDepositAmount <= 0
        ? "none"
        : (securityDepositStatus === "none" ? "held" : securityDepositStatus);
      // Remaining fields (guest info, pricing, payment flags) — never dates/room.
      await updateBooking(id, {
        guest_name: stay.guest_name, phone: stay.phone, email: stay.email,
        lead_source: stay.lead_source || "Direct",
        ...aggregateGuests(allLines, stay),
        room_details: roomDetails,
        amount,
        subtotal: pricing.subtotal,
        taxes: pricing.taxes,
        tax_rate: pricing.taxRate,
        security_deposit_amount: nextDepositAmount,
        security_deposit_status: nextDepositStatus,
        security_deposit_notes: securityDepositNotes.trim() || null,
        discount: stay.discount,
        notes: stay.special_requests, internal_notes: stay.internal_notes,
        total_override: totalOverride,
        taxes_included: taxesIncluded,
        allow_full_payment: paymentFlags.allow_full_payment,
        allow_part_payment: paymentFlags.allow_part_payment,
        allow_pay_at_hotel: paymentFlags.allow_pay_at_hotel,
        part_payment_type: "percent",
        part_payment_value: paymentFlags.part_payment_value,
      });
      const { haveBookingItemsChanged } = await import("@/lib/booking-items-api");
      if (haveBookingItemsChanged(existingItems, allLines)) {
        await replaceBookingItems(id, allLines);
        const { syncBookingRoomDetails } = await import("@/lib/booking-pricing-sync");
        await syncBookingRoomDetails(id);
      }
      // Expected Arrival / Departure → Early Check-In / Late Check-Out
      // services, reconciled idempotently by the shared engine.
      await syncExpectedTimes(id, {
        expectedArrivalAt: nextExpectedArrivalIso,
        expectedDepartureAt: nextExpectedDepartureIso,
        syncEarly: true,
        syncLate: true,
      });
      if (!opts?.skipNewAdvance && addedAdvance > 0) {
        await createBookingPayment({
          booking_id: id,
          amount: addedAdvance,
          payment_mode: advancePaymentMode || paymentModes[0] || "UPI",
          collected_by: user?.email || "Front Desk",
          ...(opts?.attachment ?? {}),
        });
      }
    },
    onSuccess: () => {
      setAdvanceDialogOpen(false);
      qc.invalidateQueries({ queryKey: ["booking", id] });
      qc.invalidateQueries({ queryKey: ["booking-payments", id] });
      qc.invalidateQueries({ queryKey: ["booking-items", id] });
      qc.invalidateQueries({ queryKey: ["booking-charges", id] });
      qc.invalidateQueries({ queryKey: ["bookings"] });
      qc.invalidateQueries({ queryKey: ["house-view"] });
      qc.invalidateQueries({ queryKey: ["night-audit-pending"] });
      toast.success("Booking updated");
      navigate({ to: "/bookings/$id", params: { id } });
    },
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading || roleLoading || propertyLoading) {
    return <div className="p-20 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-gold" /></div>;
  }

  const propertyAccess = resolveBookingPropertyAccess({
    booking: b,
    activePropertyId,
    isAdminOrOwner: isAdmin || canManage,
  });
  if (!propertyAccess.allowed || !b) {
    const propertyNamesById = Object.fromEntries(properties.map((p) => [p.id, p.name]));
    return (
      <>
        <Topbar title="Edit Booking" subtitle={propertyAccess.allowed ? b?.booking_reference : undefined} />
        <BookingPropertyGuard
          access={propertyAccess.allowed ? { allowed: false, reason: "not_found" } : propertyAccess}
          activePropertyId={activePropertyId}
          propertyNamesById={propertyNamesById}
          onSwitchProperty={(nextPropertyId) => {
            setActivePropertyId(nextPropertyId);
            void qc.invalidateQueries({ queryKey: ["booking", id] });
          }}
          backLink={
            <Link to="/bookings" className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-4 py-2 text-sm hover:border-gold/40">
              <ArrowLeft className="h-4 w-4" /> All bookings
            </Link>
          }
        />
      </>
    );
  }

  return (
    <>
      <Topbar title="Edit Booking" subtitle={b.booking_reference} />
      <div className="px-4 md:px-8 py-6 md:py-8 max-w-[1400px] pb-56 lg:pb-8">
        <Link to="/bookings/$id" params={{ id }} className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-4">
          <ArrowLeft className="h-4 w-4" /> Back to booking
        </Link>

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6">
          <div className="space-y-6">
            <StayFormSections
              value={stay} onChange={setStay}
              extras={extras} onExtrasChange={setExtras}
              primaryRate={effectivePrimaryRate}
              mode="booking"
              hideAdditional
              excludeBookingId={id}
            />

            <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
              className="luxe-card rounded-xl p-5 md:p-6 space-y-4">
              <h4 className="font-display text-lg">Billing &amp; Payment</h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <NumField
                    label="Accommodation Total (₹)"
                    value={totalOverride != null ? totalOverride : amount}
                    min={isSuperAdminBooking ? 0 : 1}
                    onChange={(v) => {
                      const next = Number(v);
                      setTotalOverride(next);
                      // Re-baseline the pro-rata extension anchor to the staff-entered value.
                      const nights = Math.max(1, Math.round((new Date(stay.check_out + "T00:00:00").getTime() - new Date(stay.check_in + "T00:00:00").getTime()) / 86400000));
                      setOriginalOverride(next);
                      setOriginalNights(nights);
                    }}
                    prefix="₹"
                  />
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 accent-gold"
                        checked={taxesIncluded}
                        onChange={(e) => setTaxesIncluded(e.target.checked)}
                      />
                      <span>Taxes Included</span>
                    </label>
                    {(totalOverride != null || originalOverride != null) && (
                      <button
                        type="button"
                        onClick={() => {
                          setTotalOverride(null);
                          setOriginalOverride(null);
                          setOriginalNights(null);
                        }}
                        className="text-[11px] font-medium text-gold hover:underline"
                      >
                        Reset to Tariff
                      </button>
                    )}
                  </div>
                </div>
                <NumField label="Discount (₹)" value={stay.discount} min={0}
                  max={isSuperAdminBooking ? undefined : Math.max(0, pricing.itemsTotal - 1)}
                  onChange={(v) => setStay((s) => ({
                    ...s,
                    discount: isSuperAdminBooking ? v : Math.min(v, Math.max(0, pricing.itemsTotal - 1)),
                  }))} prefix="₹" />
                <NumField label="Advance Paid (₹)" value={advancePaid} min={0} onChange={setAdvancePaid} prefix="₹" />
                {addedAdvance > 0 && (
                  <label className="block">
                    <span className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">New Advance Mode</span>
                    <select
                      className={inputCls}
                      value={advancePaymentMode}
                      disabled={paymentModesLoading}
                      onChange={(e) => setAdvancePaymentMode(e.target.value)}
                    >
                      {paymentModesLoading && <option value="">Loading…</option>}
                      {paymentModes.map((m) => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </label>
                )}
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
                    Status: <span className="uppercase font-medium text-foreground">{securityDepositStatus}</span> · Excluded from room GST.
                  </p>
                </div>
                <label className="block">
                  <span className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">Deposit Notes</span>
                  <input
                    className={inputCls}
                    placeholder="e.g. Refundable damage hold"
                    value={securityDepositNotes}
                    onChange={(e) => setSecurityDepositNotes(e.target.value)}
                  />
                </label>
              </div>
              <p className="text-[10px] text-muted-foreground -mt-1">
                Status is auto-derived from amounts. Use Check-In / Check-Out buttons on the booking page for arrival &amp; departure. Room number is managed from Check-In or House View.
              </p>
              <div className="rounded-md bg-secondary/40 border border-border px-3 py-2.5 flex items-center justify-between">
                <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Balance Payable</span>
                <span className="font-display text-lg gold-text-gradient">₹{balance.toLocaleString("en-IN")}</span>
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
            <PaymentSettingsSection
              value={paymentFlags}
              onChange={setPaymentFlags}
              hint="Override global payment settings for this booking only."
            />



            {/* Inline breakdown hidden on mobile — sticky footer renders editable version. */}
          </div>

          <div className="hidden lg:block lg:sticky lg:top-24 self-start space-y-4">
            <PricingBreakdownCard
              roomCharges={roomCharges}
              extraCharges={extraCharges}
              pricing={pricing}
              nights={nights}
              party={aggregateGuests([primaryToLineItem(stay, effectivePrimaryRate), ...extras], stay)}
              editable={true}
              overrideValue={totalOverride}
              onOverrideChange={setTotalOverride}
              onTaxesIncludedChange={setTaxesIncluded}
            />
            {advancePaid > 0 && (
              <div className="luxe-card rounded-xl p-5">
                <SummaryRow label="Advance Paid" value={-Number(advancePaid)} />
                <div className="luxe-divider my-2" />
                <div className="flex items-baseline justify-between">
                  <span className="text-sm text-muted-foreground">Balance</span>
                  <span className="font-display text-2xl gold-text-gradient">₹{balance.toLocaleString("en-IN")}</span>
                </div>
              </div>
            )}
            <button onClick={() => {
              if (addedAdvance > 0 && (advancePaymentMode || "UPI").trim().toLowerCase() !== "cash") {
                setAdvanceDialogOpen(true);
                return;
              }
              save.mutate({});
            }} disabled={save.isPending}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-3 text-sm font-medium text-charcoal disabled:opacity-60">
              {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save Changes
            </button>
          </div>
        </div>

        {/* Sticky footer: editable pricing breakdown + Save Changes — mobile only */}
        <StickyPricingFooter
          pricing={pricing}
          editable={true}
          overrideValue={totalOverride}
          onOverrideChange={setTotalOverride}
          onTaxesIncludedChange={setTaxesIncluded}
          actions={
            <button onClick={() => {
              if (addedAdvance > 0 && (advancePaymentMode || "UPI").trim().toLowerCase() !== "cash") {
                setAdvanceDialogOpen(true);
                return;
              }
              save.mutate({});
            }} disabled={save.isPending}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal disabled:opacity-60">
              {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save Changes
            </button>
          }
        />
      </div>
      <AdvanceAttachmentDialog
        open={advanceDialogOpen}
        onOpenChange={setAdvanceDialogOpen}
        amount={addedAdvance}
        paymentMode={advancePaymentMode || paymentModes[0] || "UPI"}
        bookingId={id}
        isSuperAdmin={isSuperAdminBooking}
        isSubmitting={save.isPending}
        onSaveWithAttachment={(attachment) => save.mutate({ attachment })}
        onProceedWithoutAttachment={() => save.mutate({})}
        onContinueWithoutPayment={() => {
          setAdvancePaid(existingAdvancePaid);
          save.mutate({ skipNewAdvance: true });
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
