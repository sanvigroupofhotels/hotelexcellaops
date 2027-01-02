import { openCopilot } from "@/components/copilot/copilot-drawer";
import { bookingLabel } from "@/lib/copilot-update";
import { BotMessageSquare, Building2 } from "lucide-react";
import { buildWhatsAppReviewRequestUrl, resolveFeedbackRouting } from "@/components/portal/guest-stay-feedback";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { confirmEarlyCheckout, nightsRemaining } from "@/lib/early-checkout";
import { reactivateCancelledBooking } from "@/lib/booking-status";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { checkBookingRazorpayOrders, hasUnrecordedRazorpayOrder } from "@/lib/razorpay-reconcile.functions";
import { Topbar } from "@/components/topbar";
import {
  getBooking,
  setBookingStatus,
  softDeleteBooking,
  restoreBooking,
  SOFT_DELETE_REASONS,
  SOFT_DELETE_RETENTION_DAYS,
  getDaysRemainingBeforePurge,
} from "@/lib/bookings-api";
import { getRecycleBinRetention } from "@/lib/app-settings-api";
import { listBookingPayments, deleteBookingPayment, signedAttachmentUrl, type BookingPaymentRow } from "@/lib/booking-payments-api";
import { listBookingPaymentActivities } from "@/lib/booking-payment-activities-api";
import { listBookingActivities, logBookingActivity } from "@/lib/booking-activities-api";
import { AddBookingPaymentModal } from "@/components/add-booking-payment-modal";
import { extractOverpaymentAmount } from "@/components/overpayment-refund-dialog";
import { InvoiceDialog, CompanyBillingDialog } from "@/components/invoice-dialog";
import { InHouseChargesSection } from "@/components/in-house-charges-section";
import { SecurityDepositCard } from "@/components/security-deposit-card";
import { FoodOrderCheckoutBlockerDialog } from "@/components/kitchen/food-order-checkout-blocker-dialog";
import type { ActiveFoodOrderBlockerItem } from "@/lib/checkout-validation";
import { type WhatsAppTemplate } from "@/components/whatsapp-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";

import { Checkbox } from "@/components/ui/checkbox";
import { bulkAssignRooms, bulkCheckIn, bulkCheckOut, bulkMoveRooms } from "@/lib/booking-item-bulk";
import { buildRoomingList, printRoomingList, exportRoomAllocation } from "@/lib/rooming-list";
import { Money } from "@/components/money";
import { listBookingItems, computeNights } from "@/lib/booking-items-api";
import { getCustomer } from "@/lib/customers-api";
import { shareQuoteImage } from "@/lib/share-quote";
import { bookingStatusStyles, EARLY_CHECK_IN_SLOTS, LATE_CHECK_OUT_SLOTS, type BookingStatus } from "@/lib/mock-data";
import { useCheckInController } from "@/lib/check-in-flow";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { useUserRole } from "@/hooks/use-role";
import { useAuth } from "@/lib/auth";
import { isAuditSuperAdminEmail } from "@/lib/audit-admin-policy";
import { softDeleteAuditEntryFn } from "@/lib/audit-admin.functions";
import { isPaymentAuditFlagged } from "@/lib/payment-ocr-validation";
import { clearPaymentAuditFlag } from "@/lib/payment-audit.functions";
import { AlertTriangle as AuditAlertIcon, Mail as EmailActionIcon, ShieldCheck as AuditShieldCheck, X as AuditModalClose } from "lucide-react";
import { sendBookingConfirmationEmailFn } from "@/lib/email.functions";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { usePropertyBranding } from "@/hooks/use-property-branding";
import { BookingPropertyGuard, resolveBookingPropertyAccess } from "@/components/booking-property-guard";
import {
  confirmationMessage, checkInWelcomeMessage,
  checkOutThankYouMessage, bookingWhatsAppLink,
} from "@/lib/booking-messages";
import { waLink } from "@/lib/quote-messages";
import { supabase } from "@/integrations/supabase/client";
import { useServerFn } from "@tanstack/react-start";
import { issueBookingToken } from "@/lib/portal.functions";
import {
  ArrowLeft, Loader2, Trash2, Phone, Mail, User, Copy,
  Wallet, Share2, Printer, Pencil, CalendarDays, Star, LogIn, LogOut, DoorOpen,
  CopyPlus, FileText, History, RotateCcw, AlertTriangle, MoreVertical, MessageCircle, Link2,
  Paperclip, Zap, CheckCircle2,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { cn, toLocalYMD } from "@/lib/utils";
import { StayItemsList } from "@/components/shared/stay-items-list";
import { lineSubtotal } from "@/components/line-items-editor";
import { computePricing, discountPercentage, aggregateGuests, formatGuestParty } from "@/lib/pricing";
import { listRooms } from "@/lib/rooms-api";
import { listBookingCharges, chargesTotal as sumCharges } from "@/lib/booking-charges-api";
import {
  listAssignments, removeAssignment, requiredRoomCount, resolveItemRoomDisplay,
} from "@/lib/booking-room-assignments-api";
import {
  addBookingItemDuringStay,
  checkInBookingItem,
  checkOutBookingItem,
  listBookingItemActivities,
  removeBookingItem,
  removeRoomFromBookingItem,
  revertItemCheckIn,
  revertItemCheckOut,
  updateBookingItemOccupant,
  updateBookingItemOperationalNotes,
} from "@/lib/booking-item-operations-api";
import { BookingItemTimeline } from "@/components/booking-item-timeline";
import { RoomAssignmentDialog } from "@/components/room-assignment-dialog";
import { BulkCheckInDialog } from "@/components/bulk-check-in-dialog";
import { GuestDocumentsDialog } from "@/components/guest-documents-dialog";
import { ManualCheckinRequestDialog } from "@/components/bookings/manual-checkin-request-dialog";
import { FabHotelsMobileRequestDialog } from "@/components/bookings/mobile-request-dialog";
import {
  FabHotelsPriceAdjustmentDialog,
  FabHotelsResolveDiscrepancyDialog,
} from "@/components/bookings/fabhotels-price-adjustment-dialog";
import { canRequestFabHotelsMobileNumber, isFabHotelsBooking } from "@/lib/fabhotels-manual-checkin";
import { computeFabHotelsRateDiscrepancy } from "@/lib/fabhotels-rates";
import { usePermissions } from "@/hooks/use-permissions";
import { useCurrentStaff } from "@/hooks/use-current-staff";
import { listGuestDocuments } from "@/lib/guest-documents-api";
import { getDocumentsRetention, getFabHotelsRates } from "@/lib/app-settings-api";
import { toast } from "sonner";
import { useOpsTimeLabels } from "@/lib/check-times";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { PhoneField } from "@/components/phone-field";
import { assertBookingCancellationAllowed, BOOKING_CANCELLATION_DENIED } from "@/lib/booking-cancellation-access";
import { Button } from "@/components/ui/button";
import { dayUseTimeLabel, isDayUse } from "@/lib/day-use";

export const Route = createFileRoute("/_authenticated/bookings_/$id")({
  head: () => ({ meta: [
    { title: "Booking Details | HEOS" },
    { name: "description", content: "HEOS booking details, stay history and payments." },
    { property: "og:title", content: "Booking Details | HEOS" },
    { property: "og:description", content: "HEOS booking details, stay history and payments." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: BookingDetail,
});


function BookingDetail() {
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { isAdmin, canManage, isLoading: roleLoading } = useUserRole();
  const { user: authUser } = useAuth();
  const isAuditSuperAdmin = isAuditSuperAdminEmail(authUser?.email);
  const hideBookingActivity = useServerFn(softDeleteAuditEntryFn);
  const [hidingActivityId, setHidingActivityId] = useState<string | null>(null);
  const [foodCheckoutBlocker, setFoodCheckoutBlocker] = useState<{
    order: ActiveFoodOrderBlockerItem;
    retry: () => void;
  } | null>(null);
  const [emailPromptOpen, setEmailPromptOpen] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreReason, setRestoreReason] = useState("");
  const reactivateMutation = useMutation({
    mutationFn: (reason: string) =>
      reactivateCancelledBooking({
        bookingId: id,
        reason,
        staffName: (authUser?.user_metadata as any)?.display_name || authUser?.email || "Staff",
      }),
    onSuccess: async (res) => {
      await invalidateAll();
      setRestoreOpen(false);
      setRestoreReason("");
      toast.success(`Booking restored to ${res.targetStatus} (Unassigned)`);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not restore booking"),
  });
  const sendConfirmEmail = useServerFn(sendBookingConfirmationEmailFn);
  const emailConfirmMut = useMutation({
    mutationFn: (toEmail?: string) => sendConfirmEmail({ data: { booking_id: id, ...(toEmail ? { to_email: toEmail } : {}) } }),
    onSuccess: (res: any) => {
      toast.success(`Confirmation emailed to ${res.to}${res.simulated ? " (simulated)" : ""}`);
      setEmailPromptOpen(false);
      qc.invalidateQueries({ queryKey: ["booking", id] });
      qc.invalidateQueries({ queryKey: ["booking-activities", id] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not send confirmation email"),
  });
  const handleEmailConfirmation = () => {
    const existing = String((b as any)?.email ?? "").trim();
    if (existing) {
      emailConfirmMut.mutate(existing);
    } else {
      setEmailInput("");
      setEmailPromptOpen(true);
    }
  };
  const activePropertyId = useActivePropertyId();
  const { properties, setActivePropertyId, isLoading: propertyLoading } = useProperty();
  const currentStaff = useCurrentStaff();
  // UAT-028: Payment Mode dropdowns everywhere read from the same shared
  // hook (Master Data → Finance → Payment Modes).
  const { modes: paymentModes } = usePaymentModes({ purpose: "collection" });
  useRealtimeInvalidate(
    ["bookings", "food_orders"],
    [
      ["booking", id],
      ["booking-charges", id],
      ["booking-activities", id],
      "bookings",
      "all-charge-totals",
    ],
    `booking-${id}`,
    activePropertyId,
  );

  const { data: b, isLoading } = useQuery({ queryKey: ["booking", id], queryFn: () => getBooking(id) });
  const propertyMismatch = Boolean(b?.property_id && activePropertyId !== "all" && b.property_id !== activePropertyId);
  const bookingBranding = usePropertyBranding(b?.property_id);
  const { data: items = [] } = useQuery({
    queryKey: ["booking-items", id], queryFn: () => listBookingItems(id), enabled: !!b && !propertyMismatch,
  });
  const { data: c } = useQuery({
    queryKey: ["customer", b?.customer_id], queryFn: () => getCustomer(b!.customer_id), enabled: !!b?.customer_id && !propertyMismatch,
  });
  const { data: rooms = [] } = useQuery({
    queryKey: ["rooms", "active", b?.property_id ?? "all"],
    queryFn: () => listRooms(true, b?.property_id),
    enabled: !!b && !propertyMismatch,
  });
  const businessDatePropId = (b?.property_id as string | undefined) || (activePropertyId !== "all" ? activePropertyId : undefined);
  const { data: businessDate } = useQuery({
    queryKey: ["business-date", businessDatePropId ?? "default"],
    queryFn: async () => (await import("@/lib/night-audit-api")).getBusinessDate(undefined, businessDatePropId),
    staleTime: 30_000,
  });

  // UAT-034: every financial mutation flows through the shared booking
  // totals engine. `invalidateAll` awaits recomputeBookingAmount and fans
  // out invalidations to Payments / Charges / House View / Dues so the
  // Booking Summary and Payment History can never drift.
  const invalidateAll = async () => {
    const { refreshAfterBookingMutation } = await import("@/lib/booking-pricing-sync");
    await refreshAfterBookingMutation(qc, id);
    qc.invalidateQueries({ queryKey: ["booking-activities", id] });
  };

  const status = useMutation({
    mutationFn: async (s: BookingStatus) => {
      const from = b?.status as string | undefined;
      await setBookingStatus(id, s);
      await logBookingActivity({
        booking_id: id,
        action: s === "Checked-In" ? "check_in" : s === "Checked-Out" ? "check_out" : s === "Cancelled" ? "cancelled" : s === "No-Show" ? "no_show" : "reactivated",
        from_status: from ?? null,
        to_status: s,
      });
      // Housekeeping checkout fanout is now centralized inside setBookingStatus,
      // so every code path (this page, Night Audit bulk, Critical Tasks) fires
      // the hook exactly once per real transition into Checked-Out.
      return s;
    },
    onSuccess: (s) => {
      invalidateAll();
      if (s === "Checked-In") {
        const nums = assignments
          .map((a) => rooms.find((r: any) => r.id === a.room_id)?.room_number)
          .filter(Boolean)
          .join(", ");
        toast.success(`Checked In Successfully${nums ? ` · Assigned Rooms: ${nums}` : ""}`);
      } else {
        toast.success("Status updated");
      }
    },
    onError: (e: any) => {
      if (e?.code === "ACTIVE_FOOD_ORDER_BLOCKER" && e?.foodOrder) {
        setFoodCheckoutBlocker({ order: e.foodOrder, retry: () => status.mutate("Checked-Out" as any) });
        return;
      }
      toast.error(e.message);
    },
  });

  const overrideCheckout = useMutation({
    mutationFn: async ({ reason, balance }: { reason: string | null; balance: number }) => {
      const from = b?.status as string | undefined;
      const { data: { user } } = await supabase.auth.getUser();
      await supabase.from("bookings" as any).update({
        status: "Checked-Out" as any,
        checkout_override_at: new Date().toISOString(),
        checkout_override_by: user?.id ?? null,
        checkout_override_balance: balance,
        checkout_override_reason: reason,
      } as any).eq("id", id);
      await logBookingActivity({
        booking_id: id,
        action: "checkout_override",
        from_status: from ?? null,
        to_status: "Checked-Out",
        notes: reason,
        metadata: { outstanding_balance: balance },
      });
      // UAT-054: override-checkout wrote only bookings.status, so room items
      // stayed 'Checked-In' and occupancy segments stayed open — House View
      // then painted the departed rooms green. Route through the SAME shared
      // lifecycle + segment engines as a clean checkout.
      try {
        const { fanOutBookingStatusToItems } = await import("@/lib/booking-item-lifecycle");
        await fanOutBookingStatusToItems(id, "Checked-Out");
      } catch { /* non-blocking */ }
      try {
        const { closeOpenSegmentsForBooking } = await import("@/lib/booking-item-operations-api");
        await closeOpenSegmentsForBooking(id);
      } catch { /* non-blocking */ }
      // Housekeeping side-effect on override-checkout (same as clean checkout).
      try {
        const { onBookingCheckedOut } = await import("@/lib/hk-checkout-hook");
        await onBookingCheckedOut(id);
      } catch { /* non-blocking */ }

    },
    onSuccess: () => { invalidateAll(); toast.warning("Checked-out with outstanding balance (override recorded)"); },
    onError: (e: any) => {
      if (e?.code === "ACTIVE_FOOD_ORDER_BLOCKER" && e?.foodOrder) {
        setFoodCheckoutBlocker({ order: e.foodOrder, retry: () => status.mutate("Checked-Out" as any) });
        return;
      }
      toast.error(e.message);
    },
  });

  const revertCheckIn = useMutation({
    mutationFn: async () => {
      // If any payment exists → Advance Paid; else Pending. Triggers re-derive on save.
      const { data: pays } = await supabase.from("booking_payments" as any).select("id").eq("booking_id", id).limit(1);
      const newStatus: BookingStatus = (pays && pays.length > 0) ? "Advance Paid" : "Pending";
      // Revert every checked-in room first so the room-level sync can't
      // force the booking back to Checked-In.
      await supabase
        .from("booking_items" as any)
        .update({ item_status: "Confirmed", checked_in_at: null } as any)
        .eq("booking_id", id)
        .eq("item_status", "Checked-In");
      await setBookingStatus(id, newStatus);
      await logBookingActivity({
        booking_id: id, action: "revert_check_in",
        from_status: "Checked-In", to_status: newStatus,
      });
    },
    onSuccess: () => { invalidateAll(); toast.success("Check-in reverted. Room is available again."); },
    onError: (e: any) => toast.error(e.message),
  });

  const revertCheckOut = useMutation({
    mutationFn: async (reason: string | null) => {
      // Clear the override warning fields so the "Outstanding Balance" banner
      // disappears immediately — the warning is derived from current state.
      // Restore every checked-out room first (re-opens its room segment and
      // re-attaches the room number) so the room sync can't flip the booking
      // back to Checked-Out.
      const { data: outItems } = await supabase
        .from("booking_items" as any)
        .select("id")
        .eq("booking_id", id)
        .eq("item_status", "Checked-Out");
      for (const it of (outItems ?? []) as any[]) {
        await revertItemCheckOut(it.id);
      }
      await supabase.from("bookings" as any).update({
        status: "Checked-In" as any,
        checkout_override_at: null,
        checkout_override_by: null,
        checkout_override_balance: null,
        checkout_override_reason: null,
      } as any).eq("id", id);
      await logBookingActivity({
        booking_id: id, action: "revert_check_out",
        from_status: "Checked-Out", to_status: "Checked-In",
        notes: reason,
      });
    },
    onSuccess: () => { invalidateAll(); toast.success("Check-out reverted to Checked-In"); },
    onError: (e: any) => toast.error(e.message),
  });

  const cancelBooking = useMutation({
    mutationFn: async (input: { reason: string; refundAmount: number; refundMode: string; refundCollectedBy: string }) => {
      await assertBookingCancellationAllowed();
      const { reason, refundAmount, refundMode, refundCollectedBy } = input;
      const from = b?.status as string | undefined;
      // 1) If refund > 0, write a booking_payment with is_refund=true (trigger handles cashbook for Cash)
      if (refundAmount > 0) {
        const { createBookingPayment } = await import("@/lib/booking-payments-api");
        await createBookingPayment({
          booking_id: id,
          customer_id: b?.customer_id ?? null,
          amount: refundAmount,
          payment_mode: refundMode,
          collected_by: refundCollectedBy || currentStaff.name || "—",
          is_refund: true,
          refund_reason: reason,
          notes: `Refund on cancellation · ${reason}`,
        });
        // 2) Stamp summary on bookings
        await supabase.from("bookings" as any).update({
          cancel_refund_amount: refundAmount,
          cancel_refund_mode: refundMode,
          cancel_refund_at: new Date().toISOString(),
          cancel_reason: reason,
        } as any).eq("id", id);
      } else {
        await supabase.from("bookings" as any).update({ cancel_reason: reason } as any).eq("id", id);
      }
      // 3) Status -> Cancelled
      await setBookingStatus(id, "Cancelled" as any);
      // 4) Activity log
      await logBookingActivity({
        booking_id: id, action: "cancelled",
        from_status: from ?? null, to_status: "Cancelled",
        notes: refundAmount > 0
          ? `Reason: ${reason} · Refunded ₹${refundAmount.toLocaleString("en-IN")} via ${refundMode} · by ${refundCollectedBy || "—"}`
          : `Reason: ${reason}`,
      });
    },
    onSuccess: (_, vars) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["booking-payments", id] });
      qc.invalidateQueries({ queryKey: ["all-booking-payments"] });
      qc.invalidateQueries({ queryKey: ["cash"] });
      qc.invalidateQueries({ queryKey: ["cash-tx-home"] });
      toast.success(vars.refundAmount > 0 ? `Booking cancelled · Refund ₹${vars.refundAmount.toLocaleString("en-IN")} recorded` : "Booking cancelled");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const { data: retentionSetting } = useQuery({
    queryKey: ["app-settings", "recycle-bin-retention"],
    queryFn: getRecycleBinRetention,
    enabled: Boolean((b as any)?.deleted_at),
  });
  const retentionDays = Math.max(1, Math.round(Number(retentionSetting?.retention_days) || SOFT_DELETE_RETENTION_DAYS));

  const [deleteReason, setDeleteReason] = useState<string>("");
  const [deleteNotes, setDeleteNotes] = useState<string>("");

  const del = useMutation({
    mutationFn: () => softDeleteBooking({ id, reason: deleteReason, notes: deleteNotes }),
    onSuccess: () => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["bookings-recycle-bin"] });
      qc.invalidateQueries({ queryKey: ["room-type-availability"] });
      qc.invalidateQueries({ queryKey: ["operational-window"] });
      setDeleteOpen(false);
      setDeleteReason("");
      setDeleteNotes("");
      toast.success("Booking moved to Recycle Bin (retained for 45 days)");
      navigate({ to: "/bookings" });
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not move booking to Recycle Bin"),
  });

  const restoreMut = useMutation({
    mutationFn: () => restoreBooking(id),
    onSuccess: () => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["bookings-recycle-bin"] });
      qc.invalidateQueries({ queryKey: ["room-type-availability"] });
      qc.invalidateQueries({ queryKey: ["operational-window"] });
      toast.success("Booking restored from Recycle Bin");
    },
    onError: (e: any) => toast.error(e?.message ?? "Restore failed"),
  });

  const cardRef = useRef<HTMLDivElement>(null);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [billingOpen, setBillingOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [revertInOpen, setRevertInOpen] = useState(false);
  const [revertOutOpen, setRevertOutOpen] = useState(false);
  const [revertOutReason, setRevertOutReason] = useState("");
  const [addPaymentForCheckoutOpen, setAddPaymentForCheckoutOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [guestDocsOpen, setGuestDocsOpen] = useState(false);
  const [manualCheckinOpen, setManualCheckinOpen] = useState(false);
  const [mobileRequestOpen, setMobileRequestOpen] = useState(false);
  const [priceAdjOpen, setPriceAdjOpen] = useState(false);
  const [resolveDiscrepancyOpen, setResolveDiscrepancyOpen] = useState(false);
  const { has: hasPerm } = usePermissions();
  const canEditBookings = hasPerm("bookings.edit");
  // Manage-mode only — Check-In flow's documents gate lives in useCheckInController.
  const [assignRoomOpen, setAssignRoomOpen] = useState(false);
  const [bulkCheckInOpen, setBulkCheckInOpen] = useState(false);
  const checkIn = useCheckInController();
  // When set, the Assign dialog acts as a "Change" — confirming swaps the named assignment.
  const [changingAssignmentId, setChangingAssignmentId] = useState<string | null>(null);
  const [targetItemId, setTargetItemId] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelRefundAmount, setCancelRefundAmount] = useState<number>(0);
  const [cancelRefundMode, setCancelRefundMode] = useState<string>("");
  const [cancelRefundBy, setCancelRefundBy] = useState<string>("");
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundAmount, setRefundAmount] = useState<number>(0);
  const [refundMode, setRefundMode] = useState<string>("");
  useEffect(() => {
    if (paymentModes.length === 0) return;
    if (!paymentModes.includes(cancelRefundMode)) {
      setCancelRefundMode(paymentModes[0]);
    }
    if (!paymentModes.includes(refundMode)) {
      setRefundMode(paymentModes[0]);
    }
  }, [paymentModes, cancelRefundMode, refundMode]);
  const [refundRef, setRefundRef] = useState<string>("");
  const [refundBy, setRefundBy] = useState<string>("");
  const [refundReason, setRefundReason] = useState<string>("Overpayment refund");
  const [refundAfterAction, setRefundAfterAction] = useState<"checkout" | { type: "item-checkout"; itemId: string } | null>(null);

  const refundMut = useMutation({
    mutationFn: async () => {
      const { createBookingPayment } = await import("@/lib/booking-payments-api");
      await createBookingPayment({
        booking_id: id,
        customer_id: b?.customer_id ?? null,
        amount: refundAmount,
        payment_mode: refundMode,
        collected_by: refundBy || currentStaff.name || "—",
        is_refund: true,
        refund_reason: refundReason || "Refund",
        notes: `Refund · ${refundReason || "Refund"} · ${refundMode}${refundRef ? ` · Ref ${refundRef}` : ""}`,
      });
    },
    onSuccess: async () => {
      // UAT-034: shared recalc engine — Balance Due / Advance Paid reconcile
      // immediately after a refund so Payment History never drifts from the
      // Booking Summary.
      await invalidateAll();
      qc.invalidateQueries({ queryKey: ["booking-payments", id] });
      qc.invalidateQueries({ queryKey: ["all-booking-payments"] });
      qc.invalidateQueries({ queryKey: ["cash"] });
      qc.invalidateQueries({ queryKey: ["cash-tx-home"] });
      toast.success(`Refund ₹${refundAmount.toLocaleString("en-IN")} recorded`);
      const after = refundAfterAction;
      setRefundOpen(false);
      setRefundAfterAction(null);
      if (after === "checkout") {
        setTimeout(() => status.mutate("Checked-Out" as any), 300);
      } else if (after && typeof after === "object" && after.type === "item-checkout") {
        setTimeout(() => itemCheckOut.mutate(after.itemId), 300);
      }
    },
    onError: (e: any) => toast.error(e?.message ?? "Refund failed"),
  });

  const { data: assignments = [], refetch: refetchAssignments } = useQuery({
    queryKey: ["booking-room-assignments", id],
    queryFn: () => listAssignments(id),
    enabled: !!b && !propertyMismatch,
  });
  const { data: itemActivities = [] } = useQuery({
    queryKey: ["booking-item-activities", id],
    queryFn: () => listBookingItemActivities(id),
    enabled: !!b && !propertyMismatch,
  });

  const unassignRoom = useMutation({
    mutationFn: async (assignmentId: string) => {
      await removeAssignment(id, assignmentId);
      await logBookingActivity({ booking_id: id, action: "room_unassigned", from_status: b?.status ?? null, to_status: b?.status ?? null, notes: `Room unassigned` });
    },
    onSuccess: () => { invalidateAll(); refetchAssignments(); toast.success("Room unassigned"); },
    onError: (e: any) => toast.error(e?.message ?? "Could not unassign room"),
  });
  const itemCheckIn = useMutation({
    mutationFn: (itemId: string) => checkInBookingItem(itemId),
    onSuccess: () => { invalidateAll(); qc.invalidateQueries({ queryKey: ["booking-item-activities", id] }); toast.success("Room item checked in"); },
    onError: (e: any) => toast.error(e?.message ?? "Could not check in room item"),
  });
  const itemCheckOut = useMutation({
    // Staff always uses the shared balance gate. Owner/Admin may use the same
    // audited override capability as the booking-level checkout action.
    mutationFn: async (itemId: string) => {
      const { runCheckoutWithOverride } = await import("@/lib/checkout-validation");
      await runCheckoutWithOverride(id, canManage, (o) => checkOutBookingItem(itemId, o));
    },
    onSuccess: () => { invalidateAll(); qc.invalidateQueries({ queryKey: ["booking-item-activities", id] }); toast.success("Room item checked out"); },
    onError: (e: any, itemId: string) => {
      if (e?.code === "ACTIVE_FOOD_ORDER_BLOCKER" && e?.foodOrder) {
        setFoodCheckoutBlocker({ order: e.foodOrder, retry: () => void invalidateAll() });
        return;
      }
      const overpaid = extractOverpaymentAmount(e);
      if (overpaid && overpaid > 0) {
        setRefundAmount(overpaid);
        setRefundMode("Cash");
        setRefundRef("");
        setRefundBy("");
        setRefundReason("Overpayment refund");
        setRefundAfterAction({ type: "item-checkout", itemId });
        setRefundOpen(true);
        return;
      }
      toast.error(e?.message ?? "Could not check out room item");
    },
  });
  const itemRemoveRoom = useMutation({
    mutationFn: (input: { itemId: string; assignmentId: string }) => removeRoomFromBookingItem(input),
    onSuccess: () => { invalidateAll(); refetchAssignments(); qc.invalidateQueries({ queryKey: ["booking-item-activities", id] }); toast.success("Room unassigned from item"); },
    onError: (e: any) => toast.error(e?.message ?? "Could not unassign room"),
  });
  // Slice B: retire an operational room (item) — closes segment + marks Removed.
  const itemRemove = useMutation({
    mutationFn: (input: { itemId: string; reason?: string | null }) => removeBookingItem(input),
    onSuccess: () => { invalidateAll(); refetchAssignments(); qc.invalidateQueries({ queryKey: ["booking-item-activities", id] }); toast.success("Room removed from booking"); },
    onError: (e: any) => toast.error(e?.message ?? "Could not remove room"),
  });
  const itemAdd = useMutation({
    mutationFn: (input: Parameters<typeof addBookingItemDuringStay>[0]) => addBookingItemDuringStay(input),
    onSuccess: () => { invalidateAll(); refetchAssignments(); qc.invalidateQueries({ queryKey: ["booking-item-activities", id] }); toast.success("Room added to booking"); },
    onError: (e: any) => toast.error(e?.message ?? "Could not add room"),
  });
  const itemRevertCheckIn = useMutation({
    mutationFn: (itemId: string) => revertItemCheckIn(itemId),
    onSuccess: () => { invalidateAll(); qc.invalidateQueries({ queryKey: ["booking-item-activities", id] }); toast.success("Item check-in reverted"); },
    onError: (e: any) => toast.error(e?.message ?? "Could not revert check-in"),
  });
  const itemRevertCheckOut = useMutation({
    mutationFn: (itemId: string) => revertItemCheckOut(itemId),
    onSuccess: () => { invalidateAll(); refetchAssignments(); qc.invalidateQueries({ queryKey: ["booking-item-activities", id] }); toast.success("Item check-out reverted"); },
    onError: (e: any) => toast.error(e?.message ?? "Could not revert check-out"),
  });

  const { data: payments = [] } = useQuery({
    queryKey: ["booking-payments", id],
    queryFn: () => listBookingPayments(id),
    enabled: !!b && !propertyMismatch,
  });
  const { data: bookingActivities = [] } = useQuery({
    queryKey: ["booking-activities", id],
    queryFn: () => listBookingActivities(id),
    enabled: !!b && !propertyMismatch,
  });
  const fabPropertyId = b?.property_id ?? (activePropertyId !== "all" ? activePropertyId : undefined);
  const { data: fabHotelRates = [] } = useQuery({
    queryKey: ["fabhotels-rates", fabPropertyId ?? "default"],
    queryFn: () => getFabHotelsRates(fabPropertyId),
    enabled: !!b && !propertyMismatch && isFabHotelsBooking(b),
  });
  const fabDiscrepancy = useMemo(() => {
    if (!b || !isFabHotelsBooking(b)) return null;
    return computeFabHotelsRateDiscrepancy(b as any, items as any, fabHotelRates, bookingActivities as any);
  }, [b, items, fabHotelRates, bookingActivities]);
  const { data: charges = [] } = useQuery({
    queryKey: ["booking-charges", id],
    queryFn: () => listBookingCharges(id),
    enabled: !!b && !propertyMismatch,
  });
  const { data: guestDocs = [] } = useQuery({
    queryKey: ["guest-documents", id],
    queryFn: () => listGuestDocuments(id),
    enabled: !!b && !propertyMismatch,
  });

  // IMPORTANT: every hook must be called BEFORE any early return.
  // Previously `useServerFn(issueBookingToken)` lived below the early return,
  // which intermittently triggered React error #310 (hook count mismatch)
  // when `b` flipped from undefined → defined after create/save.
  const issueToken = useServerFn(issueBookingToken);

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
        <Topbar title="Booking" subtitle={propertyAccess.allowed ? b?.booking_reference : undefined} />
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

  const chargesTotal = sumCharges(charges);
  const heldDeposit = (b as any).security_deposit_status === "held"
    ? Math.max(0, Number((b as any).security_deposit_amount || 0))
    : 0;
  const payable = Number(b.amount) + chargesTotal + heldDeposit;
  const advance = Number(b.advance_paid || 0);
  // Signed balance: negative = overpaid (Guest Credit). Cancelled/No-Show forced to 0.
  // UAT-044: preserve negative sign so UI can render "Guest Credit". Downstream
  // consumers that need a non-negative amount (Add-Payment maxAmount, checkout
  // override gating) must clamp locally with Math.max(0, balance).
  const isClosedOrDeleted =
    b.status === "Cancelled" || b.status === "No-Show" || Boolean((b as any).deleted_at);
  const balance = isClosedOrDeleted ? 0 : (payable - advance);
  const overpaid = isClosedOrDeleted ? 0 : Math.max(0, advance - payable);
  const isCheckedOut = b.status === "Checked-Out";
  const operationalStart = b.status === "Checked-In" && businessDate && businessDate > b.check_in ? businessDate : b.check_in;
  const isDayUse = b.check_in === b.check_out;
  const activeAssignments = assignments.filter((a) => {
    if (a.ended_reason) return false;
    if (isDayUse) return a.start_date === b.check_in;
    return a.start_date < b.check_out && operationalStart < a.end_date;
  });

  const sendWa = (template: WhatsAppTemplate) => {
    if (!b.phone) { toast.error("Customer has no phone number"); return; }
    if (template === "empty") { window.open(waLink(b.phone), "_blank"); return; }
    const assignedRoomNumbers = (activeAssignments.length > 0 ? activeAssignments : assignments)
      .map((a) => rooms.find((r: any) => r.id === a.room_id)?.room_number)
      .filter((num): num is string => Boolean(num && String(num).trim()));
    const checkoutRoomNumber = assignedRoomNumbers[0] ?? null;
    const text =
      template === "confirmation" ? confirmationMessage(b, items) :
      template === "checkin" ? checkInWelcomeMessage(b) :
      checkOutThankYouMessage(b, { id: b.property_id, roomNumber: checkoutRoomNumber });
    window.open(bookingWhatsAppLink(b, text), "_blank");
  };

  const sharePaymentLink = async () => {
    try {
      // v1.1 UAT-030 — Guest-facing URL uses the booking reference (e.g.
      // /portal/HEXB-FA5AE5). We still issue a token so razorpay_orders and
      // legacy /portal/<token> links keep working; the server-side resolver
      // accepts either form.
      await issueToken({ data: { booking_id: b.id } });
      const { getGuestPortalUrl } = await import("@/lib/property-domain");
      const url = getGuestPortalUrl(b.property_id, b.booking_reference);
      const { paymentLinkMessage } = await import("@/lib/booking-messages");
      const text = paymentLinkMessage(b, url);
      try { await navigator.clipboard.writeText(url); toast.success("Payment link copied to clipboard"); } catch { /* noop */ }
      if (b.phone) window.open(bookingWhatsAppLink(b, text), "_blank");
    } catch (e: any) {
      toast.error(e?.message || "Could not generate payment link");
    }
  };

  const isFinalInvoice = isCheckedOut || b.status === "Stay Completed";
  const moreActionsMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-card p-1.5 text-sm hover:border-gold/40 print:hidden"
          aria-label="More actions"
        >
          <MoreVertical className="h-4 w-4 text-gold" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[240px]">
        <DropdownMenuLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">WhatsApp</DropdownMenuLabel>
        <DropdownMenuItem disabled={!b.phone} onClick={() => sendWa("confirmation")} className="cursor-pointer">
          <MessageCircle className="h-3.5 w-3.5 mr-2" /> Booking Confirmation
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!b.phone} onClick={() => sendWa("checkin")} className="cursor-pointer">
          <MessageCircle className="h-3.5 w-3.5 mr-2" /> Check-In Welcome
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!b.phone} onClick={() => sendWa("checkout")} className="cursor-pointer">
          <MessageCircle className="h-3.5 w-3.5 mr-2" /> Check-Out Thank You
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!b.phone} onClick={() => sendWa("empty")} className="cursor-pointer">
          <MessageCircle className="h-3.5 w-3.5 mr-2" /> Custom Message
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">Email</DropdownMenuLabel>
        <DropdownMenuItem disabled={emailConfirmMut.isPending} onClick={handleEmailConfirmation} className="cursor-pointer">
          <EmailActionIcon className="h-3.5 w-3.5 mr-2" /> Email Confirmation
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">Booking Operations</DropdownMenuLabel>
        <DropdownMenuItem onClick={() => setInvoiceOpen(true)} className="cursor-pointer">
          <FileText className="h-3.5 w-3.5 mr-2" /> {isCheckedOut ? "Generate Invoice" : "Generate Proforma Invoice"}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!b.customer_id} onClick={() => setBillingOpen(true)} className="cursor-pointer">
          <Building2 className="h-3.5 w-3.5 mr-2" /> Add Company Details (GST)
        </DropdownMenuItem>
        <DropdownMenuItem onClick={sharePaymentLink} className="cursor-pointer">
          <Link2 className="h-3.5 w-3.5 mr-2" /> Share Guest Portal
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => navigate({ to: "/bookings/new", search: { fromBookingId: id } as any })}
          className="cursor-pointer"
        >
          <CopyPlus className="h-3.5 w-3.5 mr-2" /> Clone Booking
        </DropdownMenuItem>
        {b.status === "Checked-In" && (
          <DropdownMenuItem onClick={() => setRevertInOpen(true)} className="cursor-pointer">
            <RotateCcw className="h-3.5 w-3.5 mr-2" /> Revert Check-In
          </DropdownMenuItem>
        )}
        {b.status === "Checked-Out" && isAdmin && (
          <DropdownMenuItem onClick={() => setRevertOutOpen(true)} className="cursor-pointer">
            <RotateCcw className="h-3.5 w-3.5 mr-2" /> Revert Check-Out (Admin)
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
      <Dialog open={emailPromptOpen} onOpenChange={setEmailPromptOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="font-display">Email Booking Confirmation</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (emailInput.trim()) emailConfirmMut.mutate(emailInput.trim());
            }}
            className="space-y-3"
          >
            <input
              type="email"
              required
              placeholder="guest@example.com"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
            <DialogFooter>
              <button type="button" onClick={() => setEmailPromptOpen(false)} className="rounded-md border border-border px-3 py-1.5 text-xs">
                Cancel
              </button>
              <button type="submit" disabled={emailConfirmMut.isPending} className="gold-gradient text-charcoal rounded-md px-4 py-1.5 text-xs font-medium disabled:opacity-50">
                {emailConfirmMut.isPending ? "Sending…" : "Send Email"}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={restoreOpen} onOpenChange={setRestoreOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-display">
              {b.status === "Cancelled" ? "Revert Cancellation?" : "Revert No-Show?"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="rounded-md border border-border bg-secondary/30 px-3 py-2">
              <div className="font-medium text-foreground">{b.guest_name} · {b.booking_reference}</div>
              <div className="text-muted-foreground mt-0.5">Current status: {b.status}</div>
            </div>
            <p className="text-muted-foreground leading-relaxed">
              The booking will be reactivated as <strong className="text-foreground">Unassigned</strong> to prevent room clashes. You will be able to assign an available room from the Room Management section.
            </p>
            <div className="space-y-1">
              <label className="text-[11px] uppercase tracking-wider text-muted-foreground">Restoration Reason *</label>
              <textarea
                rows={3}
                value={restoreReason}
                onChange={(e) => setRestoreReason(e.target.value)}
                placeholder="e.g. Guest re-confirmed arrival, cancelled in error"
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs"
              />
            </div>
          </div>
          <DialogFooter>
            <button type="button" onClick={() => setRestoreOpen(false)} className="rounded-md border border-border px-3 py-1.5 text-xs">
              Cancel
            </button>
            <button
              type="button"
              disabled={!restoreReason.trim() || reactivateMutation.isPending}
              onClick={() => reactivateMutation.mutate(restoreReason.trim())}
              className="gold-gradient text-charcoal rounded-md px-4 py-1.5 text-xs font-medium disabled:opacity-50"
            >
              {reactivateMutation.isPending ? "Restoring…" : "Restore Booking"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DropdownMenu>
  );

  return (
    <>
      <Topbar title="Booking" hideOnMobile subtitle={b.booking_reference} />
      <div className="md:hidden sticky top-[61px] z-20 flex items-center gap-2 bg-background/90 backdrop-blur border-b border-border px-3 py-2 print:hidden">
        <div className="min-w-0 flex-1">
          <div className="font-display text-sm truncate">{b.guest_name}</div>
          <div className="text-[11px] text-muted-foreground truncate">{b.booking_reference} · {b.status}</div>
        </div>
        <button onClick={() => openCopilot({ id: b.id, label: bookingLabel(b as any) })}
          className="shrink-0 inline-flex items-center gap-1 rounded-full border border-gold/50 text-gold px-3 py-1.5 text-xs">
          <BotMessageSquare className="h-3.5 w-3.5" /> Back to Copilot
        </button>
      </div>
      <div className="px-3 md:px-8 py-4 md:py-8 max-w-[1400px] space-y-4 md:space-y-6 overflow-x-hidden print:p-0">
        {b.deleted_at && (
          <div className="luxe-card rounded-xl border border-destructive/40 bg-destructive/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
            <div className="space-y-1 text-xs">
              <div className="font-medium text-destructive flex items-center gap-1.5">
                <Trash2 className="h-4 w-4" />
                This is in the Recycle Bin ({getDaysRemainingBeforePurge(b.deleted_at, Date.now(), retentionDays)} days until permanent purge)
              </div>
              {b.deletion_reason && (
                <div className="text-muted-foreground">
                  Deletion reason: <span className="text-foreground font-medium">{b.deletion_reason}</span>
                </div>
              )}
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={() => restoreMut.mutate()}
                disabled={restoreMut.isPending}
                className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-3.5 py-2 text-xs font-medium text-charcoal disabled:opacity-60 shrink-0"
              >
                {restoreMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                Restore Booking
              </button>
            )}
          </div>
        )}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
          <Link to="/bookings" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" /> All bookings
          </Link>
          <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto pb-1.5 sm:pb-0 sm:flex-wrap whitespace-nowrap">
            {isFinalInvoice && (
              <button onClick={() => setInvoiceOpen(true)}
                className="shrink-0 inline-flex items-center gap-2 rounded-md border border-gold/50 bg-card px-3 sm:px-4 py-2 text-xs sm:text-sm hover:border-gold">
                <FileText className="h-4 w-4 text-gold" /> Invoice
              </button>
            )}
            <Link to="/bookings/$id/edit" params={{ id }}
              className="shrink-0 inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 sm:px-4 py-2 text-xs sm:text-sm hover:border-gold/40">
              <Pencil className="h-4 w-4 text-gold" /> Edit
            </Link>
            {isFabHotelsBooking(b) && b.status === "Checked-In" && (
              <button
                type="button"
                onClick={() => setManualCheckinOpen(true)}
                className="shrink-0 inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 sm:px-4 py-2 text-xs sm:text-sm hover:border-gold/40"
                title="Send FabHotels manual check-in email"
              >
                <Mail className="h-4 w-4 text-gold" /> Fab Checkin
              </button>
            )}
            {(canRequestFabHotelsMobileNumber(b) || (isFabHotelsBooking(b) && b.status === "Checked-In")) && (
              <button
                type="button"
                disabled={!canRequestFabHotelsMobileNumber(b)}
                onClick={() => setMobileRequestOpen(true)}
                className={cn(
                  "shrink-0 inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 sm:px-4 py-2 text-xs sm:text-sm",
                  canRequestFabHotelsMobileNumber(b)
                    ? "hover:border-gold/40"
                    : "opacity-50 cursor-not-allowed",
                )}
                title={
                  canRequestFabHotelsMobileNumber(b)
                    ? "Send FabHotels email requesting guest mobile number"
                    : "Available only prior to check-in"
                }
              >
                <Phone className="h-4 w-4 text-gold" /> Request Mobile Number
              </button>
            )}
            <button
              onClick={() => {
                navigator.clipboard.writeText(confirmationMessage(b, items)).then(
                  () => toast.success("Booking confirmation copied"),
                  () => toast.error("Copy failed"),
                );
              }}
              className="shrink-0 inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 sm:px-4 py-2 text-xs sm:text-sm hover:border-gold/40">
              <Copy className="h-4 w-4 text-gold" /> Copy
            </button>
            <button onClick={() => cardRef.current && shareQuoteImage(cardRef.current, b as any, bookingBranding.name)}
              className="shrink-0 inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 sm:px-4 py-2 text-xs sm:text-sm hover:border-gold/40">
              <Share2 className="h-4 w-4 text-gold" /> Share Image
            </button>
            {!isFinalInvoice && (
              <button onClick={() => setInvoiceOpen(true)}
                className="shrink-0 inline-flex items-center gap-2 rounded-md border border-gold/50 bg-card px-3 sm:px-4 py-2 text-xs sm:text-sm hover:border-gold">
                <FileText className="h-4 w-4 text-gold" /> Proforma Invoice
              </button>
            )}
          </div>
        </div>

        {fabDiscrepancy &&
          fabDiscrepancy.hasDiscrepancy &&
          !fabDiscrepancy.isResolved &&
          b.status !== "Cancelled" &&
          b.status !== "No-Show" && (
            <div className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <AlertTriangle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs">
                  <div className="font-semibold text-amber-200 flex items-center gap-2">
                    <span>FabHotels Rate Discrepancy Detected</span>
                    <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-mono text-amber-300">
                      {fabDiscrepancy.occupancyLabel} Occupancy
                    </span>
                  </div>
                  <div className="text-foreground/90">
                    Booked at <strong>₹{fabDiscrepancy.bookedRateInclGst.toLocaleString("en-IN")}/night</strong> vs Agreed{" "}
                    <strong>₹{fabDiscrepancy.agreedRateInclGst.toLocaleString("en-IN")}/night</strong>{" "}
                    <span className="text-amber-300 font-medium">
                      (Shortfall: ₹{fabDiscrepancy.shortfallPerNight.toLocaleString("en-IN")}/night × {fabDiscrepancy.nights} night(s) = ₹
                      {fabDiscrepancy.totalShortfallInclGst.toLocaleString("en-IN")} Total Incl. GST)
                    </span>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setPriceAdjOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md gold-gradient text-charcoal px-3 py-1.5 text-xs font-semibold hover:opacity-95"
                >
                  <Mail className="h-3.5 w-3.5" /> Request Price Adjustment
                </button>
                <button
                  type="button"
                  onClick={() => setResolveDiscrepancyOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-background/80 px-3 py-1.5 text-xs font-medium text-foreground hover:border-amber-400"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> Mark Discrepancy Resolved
                </button>
              </div>
            </div>
          )}

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6 print:block">
          <div ref={cardRef}>
            <BookingCard b={b} items={items} balance={balance} chargesTotal={chargesTotal} charges={charges} headerActions={moreActionsMenu} />
          </div>


          <div className="space-y-4 print:hidden">
            {c && (
              <div className="luxe-card rounded-xl p-4">
                <div className="text-xs uppercase tracking-wider text-muted-foreground mb-2">Customer</div>
                <Link to="/customers/$id" params={{ id: c.id }} className="text-sm font-medium hover:text-gold">{c.guest_name} →</Link>
                <div className="text-xs text-muted-foreground">{c.customer_reference}</div>
                {c.phone && <div className="text-[11px] text-muted-foreground mt-1">{c.phone}</div>}
              </div>
            )}

            <RoomManagementGrid
              booking={b}
              items={items as any[]}
              rooms={rooms as any[]}
              assignments={assignments as any[]}
              activeAssignments={activeAssignments as any[]}
              activities={itemActivities as any[]}
              businessDate={businessDate ?? null}
              bookingBalance={balance}
              allowCheckoutOverride={canManage}
              busy={unassignRoom.isPending || itemRemoveRoom.isPending || itemRemove.isPending || itemAdd.isPending || itemCheckIn.isPending || itemCheckOut.isPending || itemRevertCheckIn.isPending || itemRevertCheckOut.isPending}
              onAssign={(itemId) => {
                setTargetItemId(itemId);
                setChangingAssignmentId(null);
                setAssignRoomOpen(true);
              }}
              onOpenBulkCheckIn={() => setBulkCheckInOpen(true)}
              onMove={(itemId, assignmentId) => {
                setTargetItemId(itemId);
                setChangingAssignmentId(assignmentId);
                setAssignRoomOpen(true);
              }}
              onUnassign={(itemId, assignmentId) => itemRemoveRoom.mutate({ itemId, assignmentId })}
              onRemoveItem={(itemId, reason) => itemRemove.mutate({ itemId, reason })}
              onAddRoom={(payload) => itemAdd.mutate({ bookingId: id, ...payload })}
              onItemCheckIn={(itemId) => itemCheckIn.mutate(itemId)}
              onItemCheckOut={(itemId) => {
                const it = (items as any[]).find((x) => x.id === itemId);
                const rn = (rooms as any[]).find((r) => r.id === it?.assigned_room_id)?.room_number;
                if (!confirmEarlyCheckout(rn ? `Room ${rn}` : "This room", it?.check_out ?? b.check_out, businessDate)) return;
                itemCheckOut.mutate(itemId);
              }}
              onRevertItemCheckIn={(itemId) => itemRevertCheckIn.mutate(itemId)}
              onRevertItemCheckOut={(itemId) => itemRevertCheckOut.mutate(itemId)}
              onRevertAllCheckIns={() => {
                // Iterate items via the shared per-item API — one code path.
                const targets = (items as any[]).filter((it) => (it.item_status ?? "") === "Checked-In");
                if (targets.length === 0) { toast.info("No checked-in rooms to revert."); return; }
                if (!confirm(`Revert Check-In for ${targets.length} room(s)?`)) return;
                targets.forEach((it) => itemRevertCheckIn.mutate(it.id));
              }}
              onRevertAllCheckOuts={() => {
                const targets = (items as any[]).filter((it) => (it.item_status ?? "") === "Checked-Out");
                if (targets.length === 0) { toast.info("No checked-out rooms to revert."); return; }
                if (!confirm(`Revert Check-Out for ${targets.length} room(s)?`)) return;
                targets.forEach((it) => itemRevertCheckOut.mutate(it.id));
              }}
              onSaveOccupant={async (itemId, name, phone) => {
                await updateBookingItemOccupant({ itemId, name, phone });
                await qc.invalidateQueries({ queryKey: ["booking-items", id] });
                await qc.invalidateQueries({ queryKey: ["booking-item-activities", id] });
                toast.success("Occupant updated");
              }}
              onSaveNotes={async (itemId, notes) => {
                await updateBookingItemOperationalNotes({ itemId, notes });
                await qc.invalidateQueries({ queryKey: ["booking-items", id] });
                await qc.invalidateQueries({ queryKey: ["booking-item-activities", id] });
                toast.success("Notes updated");
              }}
              onBulkDone={() => {
                qc.invalidateQueries();
              }}
            />



            <BookingItemTimeline
              bookingId={id}
              items={items as any[]}
              rooms={rooms as any[]}
              assignments={assignments as any[]}
            />


            <div className="luxe-card rounded-xl p-5">
              <h4 className="font-display text-lg mb-3">Status</h4>
              <div className="mb-3">
                <span className={cn("inline-flex items-center rounded-full border px-3 py-1 text-xs", bookingStatusStyles[b.status])}>{b.status}</span>
              </div>
              {/* Operational transitions — staff cannot check out with balance due; admin can override */}
              {(() => {
                const isDeleted = Boolean((b as any).deleted_at);
                const hasUncheckedInRooms = items.some(
                  (it: any) =>
                    (it.item_status ?? "Confirmed") === "Confirmed" &&
                    !["Removed", "Cancelled"].includes(it.item_status ?? ""),
                );
                const isPartialCheckIn = b.status === "Checked-In" && hasUncheckedInRooms;
                const canCheckIn =
                  !isDeleted &&
                  toLocalYMD() >= b.check_in &&
                  (["Pending", "Confirmed", "Advance Paid", "Full Paid"].includes(b.status as any) ||
                    isPartialCheckIn);
                const canMarkNoShow = !isDeleted && ["Pending", "Confirmed", "Advance Paid", "Full Paid"].includes(b.status as any)
                  && !!businessDate && b.check_out < businessDate;
                const canCheckOut = !isDeleted && b.status === "Checked-In";
                const canCancel = !isDeleted && !["Checked-In", "Checked-Out", "Cancelled", "No-Show"].includes(b.status as any);
                const handleCheckOutClick = async () => {
                  if (!confirmEarlyCheckout(`Booking ${b.booking_reference} (${b.guest_name})`, b.check_out, businessDate)) return;
                  try {
                    const { validateCheckout } = await import("@/lib/checkout-validation");
                    const check = await validateCheckout(id);
                    const foodBlocker = check.blockers.find((bl) => bl.code === "ACTIVE_FOOD_ORDER_BLOCKER");
                    if (foodBlocker?.foodOrder) {
                      setFoodCheckoutBlocker({
                        order: foodBlocker.foodOrder,
                        retry: () => void handleCheckOutClick(),
                      });
                      return;
                    }
                  } catch {
                    // Fall through to standard flow
                  }
                  // Block overpayment — but offer to process refund inline.
                  if (overpaid > 0) {
                    setRefundAmount(overpaid);
                    setRefundMode("Cash");
                    setRefundRef("");
                    setRefundBy("");
                    setRefundReason("Overpayment refund");
                    setRefundAfterAction("checkout");
                    setRefundOpen(true);
                    return;
                  }
                  if (balance <= 0) { status.mutate("Checked-Out" as any); return; }
                  if (canManage) { setOverrideOpen(true); return; }
                  toast.error("Balance due — collect payment before check-out");
                };
                // Shared Check-In controller — single source of truth for the
                // gate sequence (OTA phone → docs → rooms → commit). Same flow
                // used by Dashboard, House View, and Night Audit.
                const handleCheckInClick = () => checkIn.start(id);
                return (
                  <div className="space-y-2">
                    {canCheckIn && (
                      <button onClick={handleCheckInClick}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-3 py-2.5 text-xs font-medium text-charcoal">
                        <LogIn className="h-3.5 w-3.5" /> {isPartialCheckIn ? "Check-In Remaining Room(s)" : "Check-In"}
                      </button>
                    )}
                    {canMarkNoShow && (
                      <Button variant="outline"
                        onClick={() => {
                          if (!canManage) { toast.error(BOOKING_CANCELLATION_DENIED); return; }
                          if (!confirm("Mark this booking as No-Show? The guest will be recorded as never arrived.")) return;
                          status.mutate("No-Show" as any);
                        }}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] text-destructive hover:bg-destructive/20">
                        Mark No-Show
                      </Button>
                    )}
                    {!canCheckIn && ["Pending", "Confirmed", "Advance Paid", "Full Paid"].includes(b.status as any) && (
                      <div className="text-[11px] text-muted-foreground italic">
                        Check-In available from {new Date(b.check_in).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}
                      </div>
                    )}
                    {isFabHotelsBooking(b) && fabDiscrepancy?.hasDiscrepancy && !fabDiscrepancy.isResolved && b.status !== "Checked-Out" && b.status !== "Cancelled" && b.status !== "No-Show" && (
                      <button
                        type="button"
                        onClick={() => setPriceAdjOpen(true)}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs font-medium text-amber-200 hover:border-amber-400 hover:bg-amber-500/20"
                      >
                        <Mail className="h-3.5 w-3.5 text-amber-400" /> Request Price Adjustment
                      </button>
                    )}
                    {(canRequestFabHotelsMobileNumber(b) || (isFabHotelsBooking(b) && b.status === "Checked-In")) && (
                      <button
                        type="button"
                        disabled={!canRequestFabHotelsMobileNumber(b)}
                        onClick={() => setMobileRequestOpen(true)}
                        title={
                          canRequestFabHotelsMobileNumber(b)
                            ? "Send FabHotels email requesting guest mobile number"
                            : "Available only prior to check-in"
                        }
                        className={cn(
                          "w-full inline-flex items-center justify-center gap-2 rounded-md border border-gold/40 bg-card px-3 py-2.5 text-xs font-medium text-foreground",
                          canRequestFabHotelsMobileNumber(b)
                            ? "hover:border-gold hover:bg-gold/5"
                            : "opacity-50 cursor-not-allowed",
                        )}
                      >
                        <Phone className="h-3.5 w-3.5 text-gold" /> Request Mobile Number
                      </button>
                    )}
                    {isFabHotelsBooking(b) && b.status === "Checked-In" && (
                      <button
                        type="button"
                        onClick={() => setManualCheckinOpen(true)}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-gold/40 bg-card px-3 py-2.5 text-xs font-medium text-foreground hover:border-gold hover:bg-gold/5"
                      >
                        <Mail className="h-3.5 w-3.5 text-gold" /> Request Fab check-in
                      </button>
                    )}
                    {canCheckOut && (
                      <>
                        <button
                          type="button"
                          disabled={balance > 0 && !canManage}
                          title={balance > 0 && !canManage ? "Balance due must be settled prior to check-out. Manager override required." : undefined}
                          onClick={handleCheckOutClick}
                          className={cn(
                            "w-full inline-flex items-center justify-center gap-2 rounded-md border border-border bg-card px-3 py-2.5 text-xs hover:border-gold/40",
                            balance > 0 && !canManage && "opacity-60 cursor-not-allowed",
                          )}
                        >
                          <LogOut className="h-3.5 w-3.5" /> Check-Out
                        </button>
                        {balance > 0 && !canManage && (
                          <p className="text-[10px] text-warning">Balance due ₹{balance.toLocaleString("en-IN")} — collect payment to enable check-out.</p>
                        )}
                        {overpaid > 0 && (
                          <div className="rounded-md border border-warning/40 bg-warning/10 p-2 space-y-1.5">
                            <p className="text-[10px] text-warning">Overpayment ₹{overpaid.toLocaleString("en-IN")} — refund the excess before check-out.</p>
                            <button onClick={() => {
                              setRefundAmount(overpaid); setRefundMode("Cash"); setRefundRef(""); setRefundBy("");
                              setRefundReason("Overpayment refund");
                              setRefundAfterAction("checkout"); setRefundOpen(true);
                            }} className="w-full rounded-md gold-gradient text-charcoal px-2 py-1 text-[11px] font-medium">
                              Process Refund
                            </button>
                          </div>
                        )}
                      </>
                    )}
                    {canCancel && (
                      <Button variant="outline" onClick={() => { if (!canManage) { toast.error(BOOKING_CANCELLATION_DENIED); return; } setCancelReason(""); setCancelOpen(true); }}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] text-destructive hover:bg-destructive/20">
                        Cancel Booking
                      </Button>
                    )}
                    {(b.status === "Cancelled" || b.status === "No-Show") && (
                      canManage ? (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => { setRestoreReason(""); setRestoreOpen(true); }}
                          className="w-full inline-flex items-center justify-center gap-2 rounded-md border-amber-500/40 bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 dark:text-amber-400 text-xs"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {b.status === "Cancelled" ? "Revert Cancellation" : "Revert No-Show"}
                        </Button>
                      ) : (
                        <div className="rounded-md border border-border bg-secondary/30 p-2 text-[11px] text-muted-foreground">
                          This booking is {b.status}. Only an Owner or Administrator can restore it.
                        </div>
                      )
                    )}
                    {(b as any).checkout_override_at && (
                      <div className="rounded-md border border-warning/30 bg-warning/5 p-2 text-[10px] text-warning">
                        ⚠ Checked-out with outstanding ₹{Number((b as any).checkout_override_balance || 0).toLocaleString("en-IN")}
                        {(b as any).checkout_override_reason ? ` — ${(b as any).checkout_override_reason}` : ""}
                      </div>
                    )}
                    {b.status === "Checked-Out" && balance <= 0 && !Boolean((b as any).deleted_at) && (() => {
                      const routing = resolveFeedbackRouting(5, { propertyId: b.property_id });
                      if (routing.mode !== "google_review" || !routing.googleReviewUrl) return null;
                      const waReviewUrl = buildWhatsAppReviewRequestUrl({
                        phone: b.phone,
                        guestName: b.guest_name,
                        propertyName: getPropertyDisplayName(b.property_id),
                        reviewUrl: routing.googleReviewUrl,
                      });
                      if (!waReviewUrl) return null;
                      return (
                        <a
                          href={waReviewUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-gold/40 bg-gold-soft/20 px-3 py-1.5 text-[11px] font-medium text-gold hover:bg-gold-soft/35 transition"
                        >
                          <Star className="h-3.5 w-3.5 fill-gold text-gold" />
                          Send Google Review Request (WhatsApp)
                        </a>
                      );
                    })()}
                    <p className="text-[10px] text-muted-foreground pt-1">
                      Payment status (Pending / Advance Paid / Full Paid) is set automatically from collected payments.
                    </p>
                  </div>
                );
              })()}
            </div>

            {!Boolean((b as any).deleted_at) && <InHouseChargesSection bookingId={id} propertyId={b.property_id} />}

            <SecurityDepositCard booking={b} onMutated={invalidateAll} />

            <PaymentsLedger
              bookingId={id} bookingAmount={Number(b.amount)} chargesTotal={chargesTotal}
              heldDeposit={heldDeposit}
              advance={Number(b.advance_paid || 0)} balance={balance} customerId={b.customer_id}
              isDeleted={Boolean((b as any).deleted_at)}
              onRequestRefund={(suggested) => {
                setRefundAmount(suggested);
                setRefundMode("Cash");
                setRefundRef("");
                setRefundBy("");
                setRefundReason("");
                setRefundAfterAction(null);
                setRefundOpen(true);
              }}
            />

            <GuestDocumentsSummary bookingId={id} onOpen={() => { setGuestDocsOpen(true); }} />


            {/* Source-quote link removed in Shipment 3B (Quotes UI retired). */}
          </div>
        </div>

        {/* Activity History — full width, at the very bottom (after Details, Pricing, Payments) */}
        <div className="luxe-card rounded-xl p-5 print:hidden">
          <button onClick={() => setActivityOpen(o => !o)}
            className="w-full text-left flex items-center justify-between">
            <h4 className="font-display text-lg flex items-center gap-2"><History className="h-4 w-4 text-gold" /> Activity History ({bookingActivities.length})</h4>
            <span className="text-xs text-muted-foreground">{activityOpen ? "▴" : "▾"}</span>
          </button>
          {activityOpen && (
            bookingActivities.length === 0 ? (
              <div className="mt-3 text-xs text-muted-foreground italic">No activity recorded yet.</div>
            ) : (
              <div className="mt-3 space-y-1.5 max-h-96 overflow-auto">
                {bookingActivities.map((a: any) => (
                  <div key={a.id} className="text-[11px] rounded-md bg-secondary/30 px-2.5 py-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className={cn(
                        "font-medium",
                        a.action === "check_in" && "text-success",
                        a.action === "check_out" && "text-info",
                        a.action.startsWith("revert") && "text-gold",
                        a.action === "checkout_override" && "text-warning",
                        a.action === "cancelled" && "text-destructive",
                        a.action === "payment_added" && "text-success",
                        a.action === "payment_refunded" && "text-warning",
                        (a.action === "booking_created" || a.action === "booking_updated") && "text-gold",
                      )}>{formatActivity(a)}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[10px] text-muted-foreground tabular-nums">
                          {new Date(a.created_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
                        </span>
                        {isAuditSuperAdmin && (
                          <button
                            type="button"
                            disabled={hidingActivityId === a.id}
                            title="Hide activity entry"
                            onClick={async () => {
                              if (!confirm("Hide this activity entry?")) return;
                              setHidingActivityId(a.id);
                              try {
                                await hideBookingActivity({ data: { target: "booking_activities", id: a.id } });
                                toast.success("Activity entry hidden");
                                qc.invalidateQueries({ queryKey: ["booking-activities", id] });
                              } catch (err: any) {
                                toast.error(err?.message || "Could not hide activity entry");
                              } finally {
                                setHidingActivityId(null);
                              }
                            }}
                            className="rounded p-1 text-muted-foreground hover:text-destructive hover:bg-destructive/10 disabled:opacity-40"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                    {a.notes && <div className="text-[10px] text-muted-foreground mt-0.5">"{a.notes}"</div>}
                    <div className="text-[10px] text-muted-foreground mt-0.5">
                      By {a.actor_name ?? "system"}{a.actor_role ? ` (${a.actor_role})` : ""}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}
        </div>

        {isAdmin && !b.deleted_at && (
          <div className="print:hidden mt-12 pt-6 border-t border-destructive/20">
            <h4 className="text-[10px] uppercase tracking-[0.25em] text-destructive/70 mb-2">Danger Zone</h4>
            <p className="text-xs text-muted-foreground mb-3">
              Move this booking to the Recycle Bin. Soft-deleted bookings are retained for 45 days before permanent purge and immediately release any active room holds.
            </p>
            <button
              onClick={() => {
                setDeleteReason("");
                setDeleteNotes("");
                setDeleteOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 text-destructive px-4 py-2.5 text-sm hover:bg-destructive/20">
              <Trash2 className="h-4 w-4" /> Delete Booking
            </button>
          </div>
        )}
      </div>

      {billingOpen && <CompanyBillingDialog bookingId={id} customerId={b.customer_id ?? null} onClose={() => setBillingOpen(false)} />}
      {invoiceOpen && (
        <InvoiceDialog
          booking={b}
          items={items as any}
          payments={payments}
          charges={charges}
          onClose={() => setInvoiceOpen(false)}
        />
      )}

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(next) => {
          setDeleteOpen(next);
          if (!next) {
            setDeleteReason("");
            setDeleteNotes("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Move booking to Recycle Bin?</AlertDialogTitle>
            <AlertDialogDescription>
              This booking (<span className="font-medium text-foreground">{b.booking_reference}</span> for {b.guest_name}) will be moved to the Recycle Bin and can be restored anytime within 45 days. Active room holds are immediately released.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Deletion Reason <span className="text-destructive">*</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SOFT_DELETE_REASONS.map((reason) => {
                  const selected = deleteReason === reason;
                  return (
                    <button
                      key={reason}
                      type="button"
                      onClick={() => setDeleteReason(reason)}
                      className={cn(
                        "px-3 py-1.5 rounded-full text-xs border transition",
                        selected
                          ? "border-destructive bg-destructive/15 text-destructive font-medium"
                          : "border-border bg-card text-muted-foreground hover:border-destructive/40 hover:text-foreground",
                      )}
                    >
                      {reason}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] uppercase tracking-wider text-muted-foreground block">
                Additional Details <span className="font-normal">(Optional)</span>
              </label>
              <textarea
                rows={2}
                value={deleteNotes}
                onChange={(e) => setDeleteNotes(e.target.value)}
                placeholder="Optional details for the audit log…"
                className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-gold/40"
              />
            </div>
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel disabled={del.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!deleteReason || del.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (!deleteReason || del.isPending) return;
                del.mutate();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
            >
              {del.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              Move to Recycle Bin
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Checkout override (admin only) — confirm checkout despite outstanding balance */}
      <AlertDialog open={overrideOpen} onOpenChange={setOverrideOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-warning" /> Outstanding Balance Detected</AlertDialogTitle>
            <AlertDialogDescription>
              This booking has an outstanding balance of <span className="text-foreground font-medium">₹{balance.toLocaleString("en-IN")}</span>.
              You can collect payment now, or proceed with check-out as an admin override. The override will be recorded in the audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <CheckoutOverrideForm
            balance={balance}
            onCancel={() => setOverrideOpen(false)}
            onAddPayment={() => { setOverrideOpen(false); setAddPaymentForCheckoutOpen(true); }}
            onProceed={(reason) => { setOverrideOpen(false); overrideCheckout.mutate({ reason, balance }); }}
          />
        </AlertDialogContent>
      </AlertDialog>

      <FoodOrderCheckoutBlockerDialog
        blocker={foodCheckoutBlocker?.order ?? null}
        bookingId={id}
        onClose={() => setFoodCheckoutBlocker(null)}
        onResolved={() => {
          const retryFn = foodCheckoutBlocker?.retry;
          setFoodCheckoutBlocker(null);
          void invalidateAll();
          retryFn?.();
        }}
      />

      {/* Revert Check-In */}
      <AlertDialog open={revertInOpen} onOpenChange={setRevertInOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revert Check-In?</AlertDialogTitle>
            <AlertDialogDescription>
              The booking will be moved back to {(payments.length > 0) ? "Advance Paid" : "Pending"} and the room will be available again. This action is recorded in the audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setRevertInOpen(false); revertCheckIn.mutate(); }}>
              Revert Check-In
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Revert Check-Out (Admin only) */}
      <AlertDialog open={revertOutOpen} onOpenChange={setRevertOutOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revert Check-Out (Admin)?</AlertDialogTitle>
            <AlertDialogDescription>
              The booking will be restored to <span className="font-medium text-foreground">Checked-In</span>. This action is recorded in the audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-1">
            <label className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1">Reason (optional)</label>
            <textarea value={revertOutReason} onChange={(e) => setRevertOutReason(e.target.value)} rows={2}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" placeholder="e.g. Guest extending stay" />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setRevertOutReason("")}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const r = revertOutReason.trim() || null; setRevertOutOpen(false); setRevertOutReason(""); revertCheckOut.mutate(r); }}>
              Revert Check-Out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Process Refund — opens from Check-Out overpayment validation or
          standalone from the Payments ledger. */}
      {refundOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={() => setRefundOpen(false)}>
          <div className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-display text-lg">Process Refund</h3>
            <p className="text-xs text-muted-foreground">
              {refundAfterAction
                ? "Refund the overpaid balance, then continue with check-out."
                : "Issue a refund against this booking. It will reflect in Payments, CashBook (if Cash) and Payment Reports."}
            </p>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Refund Amount</div>
                <input type="number" min={0} value={refundAmount}
                  onChange={(e) => setRefundAmount(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5 tabular-nums" />
              </label>
              <label className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Refund Mode</div>
                <select value={refundMode} onChange={(e) => setRefundMode(e.target.value)}
                  className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5">
                  {paymentModes.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </label>
              <label className="col-span-2 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Reason</div>
                <input type="text" value={refundReason} onChange={(e) => setRefundReason(e.target.value)}
                  placeholder="e.g. Overpayment refund, Service issue, Early checkout"
                  className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5" />
              </label>
              <label className="col-span-2 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Reference (UTR / Txn ID / Notes)</div>
                <input type="text" value={refundRef} onChange={(e) => setRefundRef(e.target.value)}
                  className="w-full bg-input/60 border border-border rounded-md px-2 py-1.5" />
              </label>
              <label className="col-span-2 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Refunded By (Staff)</div>
                <div className="w-full bg-muted/40 border border-border rounded-md px-2 py-1.5 text-sm">
                  {currentStaff.name || "—"}
                </div>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setRefundOpen(false)} className="rounded-md border border-border bg-card px-3 py-2 text-xs">Cancel</button>
              <button
                onClick={() => {
                  if (refundAmount <= 0) { toast.error("Enter refund amount"); return; }
                  if (!refundReason.trim()) { toast.error("Enter refund reason"); return; }
                  if (!(refundBy.trim() || currentStaff.name)) { toast.error("Signed-in staff not detected"); return; }
                  refundMut.mutate();
                }}
                disabled={refundMut.isPending}
                className="rounded-md gold-gradient text-charcoal px-3 py-2 text-xs font-medium disabled:opacity-50">
                {refundMut.isPending ? "Working…" : (refundAfterAction ? "Refund & Check-Out" : "Process Refund")}
              </button>
            </div>
          </div>
        </div>
      )}



      {/* Cancel Booking with mandatory reason + optional refund */}
      <AlertDialog open={cancelOpen} onOpenChange={(o) => { setCancelOpen(o); if (!o) { setCancelReason(""); setCancelRefundAmount(0); } }}>
        <AlertDialogContent className="max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel Booking?</AlertDialogTitle>
            <AlertDialogDescription>
              The booking will be marked <span className="font-medium text-foreground">Cancelled</span>, assigned rooms become vacant and Due is set to ₹0.
              {Number(b.advance_paid || 0) > 0 && (
                <> Total paid so far: <span className="stat-num text-foreground">₹{Number(b.advance_paid || 0).toLocaleString("en-IN")}</span>. Record a refund below if applicable.</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-1 space-y-3">
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1">Reason for cancellation <span className="text-destructive">*</span></label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {["Guest cancelled", "Duplicate booking", "Guest no-show", "Wrong dates booked", "OTA cancelled", "Other"].map((r) => (
                  <button key={r} type="button" onClick={() => setCancelReason(r)}
                    className={cn("rounded-full border px-2.5 py-1 text-[11px]",
                      cancelReason === r ? "border-gold bg-gold-soft/40" : "border-border bg-card hover:border-gold/40")}>
                    {r}
                  </button>
                ))}
              </div>
              <textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} rows={2}
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
                placeholder="Add details (required)" />
            </div>

            {Number(b.advance_paid || 0) > 0 && (
              <div className="rounded-md border border-border bg-card/40 p-3 space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Refund (optional)</div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block text-xs">
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Refund Amount (₹)</span>
                    <input type="number" min={0} max={Number(b.advance_paid || 0)} step="0.01"
                      value={cancelRefundAmount || ""}
                      onChange={(e) => setCancelRefundAmount(Math.max(0, Math.min(Number(b.advance_paid || 0), Number(e.target.value) || 0)))}
                      className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm stat-num"
                      placeholder="0" />
                  </label>
                  <label className="block text-xs">
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Refund Mode</span>
                    <select value={cancelRefundMode} onChange={(e) => setCancelRefundMode(e.target.value)}
                      className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm">
                      {paymentModes.map((m) => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </label>
                  <label className="col-span-2 block text-xs">
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Refunded By</span>
                    <div className="w-full bg-muted/40 border border-border rounded-md px-3 py-2 text-sm">
                      {currentStaff.name || "—"}
                    </div>
                  </label>
                </div>
                <div className="flex gap-1.5 flex-wrap">
                  <button type="button" onClick={() => setCancelRefundAmount(Number(b.advance_paid || 0))}
                    className="rounded-full border border-border bg-card px-2.5 py-1 text-[10px] hover:border-gold/40">Full ₹{Number(b.advance_paid || 0).toLocaleString("en-IN")}</button>
                  <button type="button" onClick={() => setCancelRefundAmount(Math.round(Number(b.advance_paid || 0) / 2))}
                    className="rounded-full border border-border bg-card px-2.5 py-1 text-[10px] hover:border-gold/40">Half</button>
                  <button type="button" onClick={() => setCancelRefundAmount(0)}
                    className="rounded-full border border-border bg-card px-2.5 py-1 text-[10px] hover:border-gold/40">No refund</button>
                </div>
                {cancelRefundMode === "Cash" && cancelRefundAmount > 0 && (
                  <p className="text-[10px] text-warning">A matching <b>cashbook expense</b> of ₹{cancelRefundAmount.toLocaleString("en-IN")} will be created automatically.</p>
                )}
              </div>
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Close</AlertDialogCancel>
            <AlertDialogAction
              disabled={!cancelReason.trim() || cancelBooking.isPending || (cancelRefundAmount > 0 && !currentStaff.name)}
              onClick={(e) => {
                const r = cancelReason.trim();
                if (!r) { e.preventDefault(); toast.error("Please enter a reason"); return; }
                if (cancelRefundAmount > 0 && !currentStaff.name) { e.preventDefault(); toast.error("Signed-in staff not detected"); return; }
                setCancelOpen(false);
                cancelBooking.mutate({
                  reason: r,
                  refundAmount: cancelRefundAmount,
                  refundMode: cancelRefundMode,
                  refundCollectedBy: currentStaff.name || "—",
                });
                setCancelReason("");
                setCancelRefundAmount(0);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {cancelRefundAmount > 0 ? `Cancel & Refund ₹${cancelRefundAmount.toLocaleString("en-IN")}` : "Cancel Booking"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>



      {addPaymentForCheckoutOpen && (
        <AddBookingPaymentModal
          bookingId={id} customerId={b.customer_id} maxAmount={Math.max(0, balance)}
          onClose={() => setAddPaymentForCheckoutOpen(false)}
          onSaved={() => { setAddPaymentForCheckoutOpen(false); toast.success("Payment recorded. You can now check-out."); }}
        />
      )}

      <RoomAssignmentDialog
        bookingId={id}
        open={assignRoomOpen}
        onClose={() => { setAssignRoomOpen(false); setChangingAssignmentId(null); setTargetItemId(null); }}
        mode={changingAssignmentId ? "change" : "assign-one"}
        changingAssignmentId={changingAssignmentId}
        targetItemId={targetItemId}
      />

      <BulkCheckInDialog
        bookingId={id}
        open={bulkCheckInOpen}
        onClose={() => setBulkCheckInOpen(false)}
        allowDocsOverride={false}
        onSwitchToSingleMode={() => {
          setBulkCheckInOpen(false);
          setChangingAssignmentId(null);
          setTargetItemId(null);
          setAssignRoomOpen(true);
        }}
      />

      {/* Manage-mode documents (Check-In flow uses useCheckInController) */}
      <GuestDocumentsDialog
        bookingId={id}
        open={guestDocsOpen}
        onClose={() => setGuestDocsOpen(false)}
        mode="manage"
      />
      <ManualCheckinRequestDialog
        open={manualCheckinOpen}
        onClose={() => setManualCheckinOpen(false)}
        onOpenManageDocuments={() => setGuestDocsOpen(true)}
        booking={b}
        guestDocs={guestDocs}
        activities={bookingActivities}
      />
      <FabHotelsMobileRequestDialog
        open={mobileRequestOpen}
        onClose={() => setMobileRequestOpen(false)}
        booking={b}
        activities={bookingActivities}
      />
      {fabDiscrepancy && (
        <>
          <FabHotelsPriceAdjustmentDialog
            open={priceAdjOpen}
            onClose={() => setPriceAdjOpen(false)}
            booking={b}
            discrepancy={fabDiscrepancy}
            activities={bookingActivities}
          />
          <FabHotelsResolveDiscrepancyDialog
            open={resolveDiscrepancyOpen}
            onClose={() => setResolveDiscrepancyOpen(false)}
            bookingId={b.id}
          />
        </>
      )}

      {/* Shared Check-In flow — OTA phone, documents, room assignment, commit. */}
      {checkIn.dialogs}
    </>
  );
}

function formatActivity(a: any): string {
  switch (a.action) {
    case "check_in": return "Checked-In";
    case "check_out": return "Checked-Out";
    case "revert_check_in": return `Check-In reverted → ${a.to_status}`;
    case "revert_check_out": return "Check-Out reverted → Checked-In";
    case "checkout_override":
      return `Check-Out Override · Outstanding ₹${Number(a.metadata?.outstanding_balance || 0).toLocaleString("en-IN")}`;
    case "cancelled": return "Cancelled";
    case "no_show": return "Marked No-Show";
    case "reactivated": return `Status → ${a.to_status}`;
    case "booking_created": {
      const ch = String(a.metadata?.source_channel ?? a.metadata?.source ?? "").trim();
      if (ch === "Copilot" || a.actor_name === "Copilot" || String(a.notes ?? "").includes("Booking created by Copilot")) {
        return "Booking created by Copilot";
      }
      return `Booking Created${a.metadata?.source === "ota_import" ? " · OTA Sync" : ""}`;
    }
    case "booking_updated": return "Booking Updated";
    case "room_assigned": return "Room Assigned";
    case "room_changed": return "Room Changed";
    case "room_unassigned": return "Room Unassigned";
    case "payment_added": return `Payment Added · ₹${Number(a.metadata?.amount || 0).toLocaleString("en-IN")}`;
    case "payment_refunded": return `Refund · ₹${Number(a.metadata?.amount || 0).toLocaleString("en-IN")}`;
    case "document_uploaded": return "Document Uploaded";
    case "fabhotels_manual_checkin_email": {
      const st = String(a.metadata?.status ?? "").toLowerCase();
      const ref = a.metadata?.external_ref ? ` (${a.metadata.external_ref})` : "";
      if (st === "sent") return `FabHotels Manual Check-in Requested${ref}`;
      if (st === "failed") return `FabHotels Manual Check-in Email Failed${ref}`;
      return `FabHotels Manual Check-in Request${ref}`;
    }
    case "fabhotels_mobile_request_email": {
      const st = String(a.metadata?.status ?? "").toLowerCase();
      const ref = a.metadata?.external_ref ? ` (${a.metadata.external_ref})` : "";
      if (st === "sent") return `FabHotels Mobile Number Requested${ref}`;
      if (st === "failed") return `FabHotels Mobile Number Email Failed${ref}`;
      return `FabHotels Mobile Number Request${ref}`;
    }
    case "fabhotels_price_adjustment_email": {
      const st = String(a.metadata?.status ?? "").toLowerCase();
      const ref = a.metadata?.external_ref ? ` (${a.metadata.external_ref})` : "";
      if (st === "sent") return `FabHotels Price Adjustment Requested${ref}`;
      if (st === "failed") return `FabHotels Price Adjustment Email Failed${ref}`;
      return `FabHotels Price Adjustment Request${ref}`;
    }
    case "fabhotels_price_adjustment_resolved":
      return `FabHotels Rate Discrepancy Resolved${a.metadata?.note ? ` — ${a.metadata.note}` : ""}`;
    case "status_changed": return a.summary ?? `Status → ${a.to_status ?? ""}`;
    default: return String(a.action).replace(/_/g, " ");
  }
}

/**
 * Reception-facing name for an operational room (Booking Item).
 * NEVER exposes the internal "Room Item N" concept — falls back to
 * "Guest {n}" (with " — not assigned" suffix when no room is linked).
 */
function displayNameForItem(item: any, index: number, hasRoom: boolean): string {
  const name = (item?.primary_occupant_name ?? "").trim();
  if (name) return name;
  return hasRoom ? `Guest ${index + 1}` : `Guest ${index + 1} — not assigned`;
}

function RoomManagementGrid({
  booking,
  items,
  rooms,
  assignments,
  activeAssignments,
  activities,
  businessDate,
  busy,
  onAssign,
  onOpenBulkCheckIn,
  onMove,
  onUnassign,
  onRemoveItem,
  onAddRoom,
  onItemCheckIn,
  onItemCheckOut,
  bookingBalance,
  allowCheckoutOverride,
  onRevertItemCheckIn,
  onRevertItemCheckOut,
  onRevertAllCheckIns,
  onRevertAllCheckOuts,
  onSaveOccupant,
  onSaveNotes,
  onBulkDone,
}: {
  booking: any;
  items: any[];
  rooms: any[];
  assignments: any[];
  activeAssignments: any[];
  activities: any[];
  businessDate: string | null;
  bookingBalance: number;
  busy: boolean;
  onAssign: (itemId: string) => void;
  onOpenBulkCheckIn?: () => void;
  onMove: (itemId: string, assignmentId: string) => void;
  onUnassign: (itemId: string, assignmentId: string) => void;
  onRemoveItem: (itemId: string, reason: string | null) => void;
  onAddRoom: (payload: {
    room_type: string;
    roomId?: string | null;
    effectiveDate: string;
    checkOutDate: string;

    nightlyRate: number;
    occupantName?: string | null;
    occupantPhone?: string | null;
  }) => void;
  onItemCheckIn: (itemId: string) => void;
  onItemCheckOut: (itemId: string) => void;
  allowCheckoutOverride: boolean;
  onRevertItemCheckIn: (itemId: string) => void;
  onRevertItemCheckOut: (itemId: string) => void;
  onRevertAllCheckIns: () => void;
  onRevertAllCheckOuts: () => void;
  onSaveOccupant: (itemId: string, name: string | null, phone: string | null) => Promise<void> | void;
  onSaveNotes: (itemId: string, notes: string | null) => Promise<void> | void;
  /** Refresh hook after a bulk operation touches multiple rooms. */
  onBulkDone: () => void;
}) {
  // Slice B: Removed items are retained for audit but excluded from
  // operational counts, revert-all iterators, and the "Ready" tally.
  const activeItems = items.filter((it: any) => (it.item_status ?? "") !== "Removed");
  const removedItems = items.filter((it: any) => (it.item_status ?? "") === "Removed");
  const required = requiredRoomCount(activeItems as any);
  const assigned = activeAssignments.length;
  const ready = assigned >= required;
  const latestActivities = activities.slice(0, 4);
  const canEditRooms = booking.status !== "Checked-Out" && booking.status !== "Cancelled" && booking.status !== "No-Show";

  // Section-level expand/collapse governs the per-card "Occupancy History" block
  // (segment list). All row-level actions live inside the row ⋮ menu.
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  const toggleExpanded = (id: string) =>
    setExpandedItems((prev) => ({ ...prev, [id]: !prev[id] }));
  const expandAll = () =>
    setExpandedItems(Object.fromEntries(items.map((i: any) => [i.id, true])));
  const collapseAll = () => setExpandedItems({});

  // Occupant/Notes modal state — one editor at a time.
  const [editingItem, setEditingItem] = useState<any | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [removeTargetId, setRemoveTargetId] = useState<string | null>(null);
  const [removeReason, setRemoveReason] = useState("");

  // ---- Group Booking Productivity ------------------------------------------
  // Status grouping keeps large group bookings scannable, and selection drives
  // bulk operations. Every bulk action fans out through the shared per-item
  // services in `src/lib/booking-item-bulk.ts` — no direct DB writes here.
  const statusOfItem = (it: any) =>
    it.item_status ?? (booking.status === "Checked-In" ? "Checked-In" : "Confirmed");
  const STATUS_GROUPS = ["Checked-In", "Confirmed", "Checked-Out", "Cancelled", "No-Show"];
  const groupedItems = useMemo(() => {
    const seen = new Set<string>();
    const out: { item: any; group: string | null; groupCount: number }[] = [];
    const push = (label: string, list: any[]) => {
      list.forEach((item, i) => {
        seen.add(item.id);
        out.push({ item, group: i === 0 ? label : null, groupCount: list.length });
      });
    };
    for (const g of STATUS_GROUPS) push(g, activeItems.filter((it: any) => statusOfItem(it) === g));
    push("Other", activeItems.filter((it: any) => !seen.has(it.id)));
    return out;
  }, [activeItems, booking.status]);

  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const selectedItems = activeItems.filter((it: any) => selected[it.id]);
  const toggleSelected = (id: string) =>
    setSelected((prev) => ({ ...prev, [id]: !prev[id] }));
  const clearSelection = () => setSelected({});
  const selectGroup = (label: string) =>
    setSelected((prev) => {
      const next = { ...prev };
      for (const it of activeItems as any[]) {
        if (statusOfItem(it) === label || (label === "Other" && !STATUS_GROUPS.includes(statusOfItem(it)))) {
          next[it.id] = true;
        }
      }
      return next;
    });

  const [bulkBusy, setBulkBusy] = useState(false);
  const runBulk = async (action: "assign" | "move" | "checkin" | "checkout") => {
    if (selectedItems.length === 0) return;
    if (action === "checkout") {
      const early = (items as any[]).filter((it) => selected[it.id] && nightsRemaining(it.check_out ?? booking.check_out, businessDate) > 0);
      if (early.length > 0 && !confirmEarlyCheckout(`${early.length} selected room(s)`, early[0].check_out ?? booking.check_out, businessDate)) return;
    }
    setBulkBusy(true);
    try {
      const res =
        action === "checkin"
          ? await bulkCheckIn(selectedItems)
          : action === "checkout"
            ? await bulkCheckOut(selectedItems)
            : action === "assign"
              ? await bulkAssignRooms({
                  bookingId: booking.id,
                  items: selectedItems.filter(
                    (it: any) => !activeAssignments.some((a) => a.item_id === it.id),
                  ),
                  check_in: booking.check_in,
                  check_out: booking.check_out,
                })
              : await bulkMoveRooms({
                  bookingId: booking.id,
                  items: selectedItems.filter((it: any) =>
                    activeAssignments.some((a) => a.item_id === it.id),
                  ),
                  check_in: booking.check_in,
                  check_out: booking.check_out,
                  effectiveDate: businessDate,
                });
      if (res.succeeded.length > 0) toast.success(`${res.succeeded.length} room(s) updated`);
      for (const f of res.failed.slice(0, 4)) toast.error(`${f.label}: ${f.error}`);
      if (res.failed.length > 4) toast.error(`+${res.failed.length - 4} more room(s) failed`);
      clearSelection();
      onBulkDone();
    } catch (e: any) {
      toast.error(e?.message ?? "Bulk operation failed");
    } finally {
      setBulkBusy(false);
    }
  };

  // Rooming list / Room Allocation export — shared service, shared rows.
  const roomingRows = () =>
    buildRoomingList({ items, rooms, activeAssignments });
  const doPrintRooming = () => {
    try {
      printRoomingList(booking, roomingRows());
    } catch (e: any) {
      toast.error(e?.message ?? "Could not print rooming list");
    }
  };
  const doExportAllocation = () => {
    try {
      exportRoomAllocation(booking, roomingRows());
    } catch (e: any) {
      toast.error(e?.message ?? "Nothing to export");
    }
  };




  return (
    <div className="luxe-card rounded-xl p-5">
      <div className="flex items-center justify-between mb-2">
        <h4 className="font-display text-lg flex items-center gap-2">
          <DoorOpen className="h-4 w-4 text-gold" /> Room Management
        </h4>
        <div className="flex items-center gap-2">
          {onOpenBulkCheckIn &&
            items.filter((it: any) => !["Cancelled", "Removed"].includes(it.item_status ?? "")).length >= 2 &&
            items.some((it: any) => (it.item_status ?? "Confirmed") === "Confirmed") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenBulkCheckIn}
                className="h-8 text-xs border-amber-500/40 hover:bg-amber-500/10"
              >
                <Zap className="w-3.5 h-3.5 mr-1 text-amber-500" />
                Bulk Check-In
              </Button>
            )}
          <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="inline-flex items-center justify-center rounded-md border border-border bg-card p-1.5 hover:border-gold/40"
              aria-label="Room Management actions"
            >
              <MoreVertical className="h-4 w-4 text-gold" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[220px]">
            <DropdownMenuLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Room Management
            </DropdownMenuLabel>
            <DropdownMenuItem
              onClick={() => setAddOpen(true)}
              disabled={!canEditRooms}
              className="cursor-pointer"
            >
              <DoorOpen className="h-3.5 w-3.5 mr-2" /> Add Room
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onRevertAllCheckIns} className="cursor-pointer">
              <RotateCcw className="h-3.5 w-3.5 mr-2" /> Revert All Check-Ins
            </DropdownMenuItem>

            <DropdownMenuItem onClick={onRevertAllCheckOuts} className="cursor-pointer">
              <RotateCcw className="h-3.5 w-3.5 mr-2" /> Revert All Check-Outs
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={doPrintRooming} className="cursor-pointer">
              <Printer className="h-3.5 w-3.5 mr-2" /> Print Rooming List
            </DropdownMenuItem>
            <DropdownMenuItem onClick={doExportAllocation} className="cursor-pointer">
              <FileText className="h-3.5 w-3.5 mr-2" /> Export Room Allocation (CSV)
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={expandAll} className="cursor-pointer">Expand All</DropdownMenuItem>
            <DropdownMenuItem onClick={collapseAll} className="cursor-pointer">Collapse All</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        </div>
      </div>
      <div className={cn("text-xs font-medium mb-3", ready ? "text-emerald-500" : "text-warning")}>
        Assigned {assigned} / {required} {ready ? "✓ Ready for Check-In" : `· ${Math.max(0, required - assigned)} remaining`}
      </div>

      {/* Group Productivity: bulk action bar (appears only with a selection). */}
      {selectedItems.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-gold/30 bg-gold/5 px-3 py-2">
          <span className="text-xs font-medium">{selectedItems.length} selected</span>
          <button type="button" onClick={clearSelection} className="text-[11px] text-muted-foreground hover:underline">
            Clear
          </button>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulk("assign")}
              className="rounded-md border border-border bg-card px-2.5 py-1 text-[11px] hover:border-gold/40 disabled:opacity-50"
            >
              Assign Rooms
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulk("move")}
              className="rounded-md border border-border bg-card px-2.5 py-1 text-[11px] hover:border-gold/40 disabled:opacity-50"
            >
              Room Move
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulk("checkin")}
              className="rounded-md border border-border bg-card px-2.5 py-1 text-[11px] hover:border-gold/40 disabled:opacity-50"
            >
              Check-In
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulk("checkout")}
              className="rounded-md border border-border bg-card px-2.5 py-1 text-[11px] hover:border-gold/40 disabled:opacity-50"
            >
              Check-Out
            </button>
            {bulkBusy && <Loader2 className="h-3.5 w-3.5 animate-spin text-gold" />}
          </div>
        </div>
      )}

      <div className="space-y-2">
        {groupedItems.map(({ item, group, groupCount }, index) => {
          const active = activeAssignments.find((a) => a.item_id === item.id)
            ?? activeAssignments.find((a) => a.room_id === item.assigned_room_id);
          const status = statusOfItem(item);
          const {
            history,
            hasRoom,
            displayRoom,
            hasDisplayRoom,
            isStayedHistoryRoom,
            showUnassignedWarning,
          } = resolveItemRoomDisplay({
            item,
            activeAssignment: active,
            assignments,
            rooms,
          });

          const itemCanOperate = canEditRooms && status !== "Checked-Out" && status !== "Cancelled" && status !== "No-Show";
          const isExpanded = !!expandedItems[item.id];
          const guestTitle = displayNameForItem(item, index, hasDisplayRoom);
          const dateLine = `${new Date(item.check_in).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })} → ${new Date(item.check_out).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}`;

          return (
            <Fragment key={item.id}>
            {group && (
              <div className="flex items-center justify-between px-1 pt-2 first:pt-0">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  {group} · {groupCount}
                </div>
                <button
                  type="button"
                  onClick={() => selectGroup(group)}
                  className="text-[10px] text-gold hover:underline"
                >
                  Select all
                </button>
              </div>
            )}
            <div className="rounded-md border border-border bg-muted/20 px-3 py-2.5 space-y-1.5">

              {/* Header: selection + guest name (or fallback) + status pill + ⋮ menu */}
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox
                      checked={!!selected[item.id]}
                      onCheckedChange={() => toggleSelected(item.id)}
                      aria-label={`Select ${guestTitle}`}
                      className="shrink-0"
                    />
                    <span className="truncate">{guestTitle}</span>
                    <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground shrink-0">{status}</span>
                  </div>

                  {/* Room hierarchy: single canonical line. */}
                  <div className="text-[12px] text-muted-foreground">
                    {displayRoom ? (
                      <>
                        {isStayedHistoryRoom ? "Stayed in Room " : "Room "}
                        <span className="font-medium text-foreground">{displayRoom.room_number}</span>
                        {" · "}
                        {displayRoom.room_type}
                      </>
                    ) : (
                      <>{item.room_type}</>
                    )}
                  </div>
                  <div className="text-[11px] text-muted-foreground">{dateLine}</div>
                  {showUnassignedWarning && (
                    <div className="text-[11px] text-warning mt-0.5">Unassigned</div>
                  )}
                  {item.primary_phone && (
                    <div className="text-[11px] text-muted-foreground">📱 {item.primary_phone}</div>
                  )}
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      disabled={busy}
                      className="inline-flex items-center justify-center rounded-md border border-border bg-card p-1.5 hover:border-gold/40 disabled:opacity-50 shrink-0"
                      aria-label="Room actions"
                    >
                      <MoreVertical className="h-4 w-4 text-gold" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-[220px]">
                    <DropdownMenuLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">
                      {guestTitle}
                    </DropdownMenuLabel>
                    {itemCanOperate && !hasRoom && (
                      <DropdownMenuItem onClick={() => onAssign(item.id)} className="cursor-pointer">
                        <DoorOpen className="h-3.5 w-3.5 mr-2" /> Assign Room
                      </DropdownMenuItem>
                    )}
                    {itemCanOperate && hasRoom && (
                      <>
                        <DropdownMenuItem onClick={() => onMove(item.id, active!.id)} className="cursor-pointer">
                          <DoorOpen className="h-3.5 w-3.5 mr-2" /> Move Room
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => onUnassign(item.id, active!.id)} className="cursor-pointer">
                          <Trash2 className="h-3.5 w-3.5 mr-2" /> Unassign Room
                        </DropdownMenuItem>
                      </>
                    )}
                    {itemCanOperate && (
                      <DropdownMenuItem
                        onClick={() => {
                          setRemoveReason("");
                          setRemoveTargetId(item.id);
                        }}
                        className="cursor-pointer text-destructive focus:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5 mr-2" /> Remove Room from Booking
                      </DropdownMenuItem>
                    )}

                    {itemCanOperate && hasRoom && status !== "Checked-In" && (
                      <DropdownMenuItem onClick={() => onItemCheckIn(item.id)} className="cursor-pointer">
                        <LogIn className="h-3.5 w-3.5 mr-2" /> Check-In
                      </DropdownMenuItem>
                    )}
                    {itemCanOperate && hasRoom && status !== "Checked-Out" && status === "Checked-In" && (
                      <DropdownMenuItem
                        onClick={() => onItemCheckOut(item.id)}
                        disabled={bookingBalance > 0 && !allowCheckoutOverride}
                        className="cursor-pointer"
                      >
                        <LogOut className="h-3.5 w-3.5 mr-2" /> Check-Out
                      </DropdownMenuItem>
                    )}
                    {itemCanOperate && hasRoom && status === "Checked-In" && bookingBalance > 0 && !allowCheckoutOverride && (
                      <div className="px-2 py-1 text-[10px] text-warning">
                        Balance due — collect payment first
                      </div>
                    )}
                    {status === "Checked-In" && (
                      <DropdownMenuItem onClick={() => onRevertItemCheckIn(item.id)} className="cursor-pointer">
                        <RotateCcw className="h-3.5 w-3.5 mr-2" /> Revert Check-In
                      </DropdownMenuItem>
                    )}
                    {status === "Checked-Out" && (
                      <DropdownMenuItem onClick={() => onRevertItemCheckOut(item.id)} className="cursor-pointer">
                        <RotateCcw className="h-3.5 w-3.5 mr-2" /> Revert Check-Out
                      </DropdownMenuItem>
                    )}
                    {canEditRooms && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={() => setEditingItem(item)} className="cursor-pointer">
                          <Pencil className="h-3.5 w-3.5 mr-2" /> Edit Occupant &amp; Notes
                        </DropdownMenuItem>
                      </>
                    )}
                    {history.length > 1 && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={() => toggleExpanded(item.id)} className="cursor-pointer">
                          <History className="h-3.5 w-3.5 mr-2" /> {isExpanded ? "Hide" : "View"} Occupancy History
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {item.operational_notes && (
                <div className="text-[11px] text-muted-foreground italic border-l-2 border-gold/40 pl-2">
                  {item.operational_notes}
                </div>
              )}

              {isExpanded && history.length > 1 && (
                <div className="border-t border-border pt-1.5 text-[10.5px] text-muted-foreground space-y-0.5">
                  <div className="uppercase tracking-wider">Occupancy History</div>
                  {history.map((seg) => {
                    const segRoom = rooms.find((r) => r.id === seg.room_id);
                    return (
                      <div key={seg.id}>
                        Room {segRoom?.room_number ?? "—"}: {new Date(seg.start_date).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })} → {new Date(seg.end_date).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}{seg.ended_reason === "room_change" ? " · closed on room change" : ""}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            </Fragment>
          );

        })}
      </div>

      {removedItems.length > 0 && (
        <div className="mt-3 border-t border-border pt-2 space-y-1.5">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Removed Rooms</div>
          {removedItems.map((item: any, idx: number) => {
            const guestTitle = displayNameForItem(item, idx, false);
            const removedOn = item.removed_at ? new Date(item.removed_at).toLocaleDateString("en-IN") : null;
            return (
              <div key={item.id} className="rounded-md border border-dashed border-border/60 bg-muted/10 px-3 py-2 opacity-70">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">
                      {guestTitle}
                      <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">Removed</span>
                    </div>
                    <div className="text-[11px] text-muted-foreground">{item.room_type}</div>
                    {item.removed_reason && (
                      <div className="text-[11px] text-muted-foreground italic">Reason: {item.removed_reason}</div>
                    )}
                  </div>
                  {removedOn && <div className="text-[10.5px] text-muted-foreground shrink-0">{removedOn}</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {latestActivities.length > 0 && (
        <div className="mt-3 border-t border-border pt-2 space-y-1">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Room Operations Audit</div>
          {latestActivities.map((a) => (
            <div key={a.id} className="text-[10.5px] text-muted-foreground flex justify-between gap-2">
              <span>{a.summary ?? a.action}</span>
              <span className="tabular-nums shrink-0">{new Date(a.created_at).toLocaleDateString("en-IN")}</span>
            </div>
          ))}
        </div>
      )}

      <Dialog open={Boolean(removeTargetId)} onOpenChange={(o) => { if (!o) { setRemoveTargetId(null); setRemoveReason(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Remove Room from Booking?</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Historical occupancy is preserved and this room&apos;s remaining nights will be dropped from the booking total.
          </p>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Reason (optional)</span>
            <input
              value={removeReason}
              onChange={(e) => setRemoveReason(e.target.value)}
              placeholder="e.g. Guest reduced group size"
              className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => { setRemoveTargetId(null); setRemoveReason(""); }}
              className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!removeTargetId) return;
                onRemoveItem(removeTargetId, removeReason.trim() || null);
                setRemoveTargetId(null);
                setRemoveReason("");
              }}
              className="rounded-md bg-destructive px-3 py-1.5 text-xs font-semibold text-destructive-foreground disabled:opacity-50"
            >
              Remove Room
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <ItemOccupantNotesDialog
        item={editingItem}
        open={!!editingItem}
        onOpenChange={(v) => { if (!v) setEditingItem(null); }}
        onSaveOccupant={onSaveOccupant}
        onSaveNotes={onSaveNotes}
      />

      <AddRoomDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        booking={booking}
        businessDate={businessDate}
        onConfirm={(payload) => { onAddRoom(payload); setAddOpen(false); }}
      />
    </div>
  );
}

/**
 * Slice B — Add Room dialog. Creates an independent operational room on an
 * existing booking, effective from a business date through booking check_out.
 * Optionally accepts a specific physical room; otherwise the new item is
 * created as Unassigned and Reception can assign a room via the row menu.
 */
function AddRoomDialog({
  open,
  onOpenChange,
  booking,
  businessDate,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  booking: any;
  businessDate: string | null;
  onConfirm: (payload: {
    room_type: string;
    roomId?: string | null;
    effectiveDate: string;
    checkOutDate: string;
    nightlyRate: number;
    occupantName?: string | null;
    occupantPhone?: string | null;
  }) => void;
}) {
  const propertyRoomTypes = usePropertyRoomTypes(booking?.property_id);
  const defaultRoomType = propertyRoomTypes[0]?.name ?? "";
  const defaultDate = (() => {
    const bd = businessDate ?? toLocalYMD();
    // Clamp between check_in and (check_out - 1 day).
    if (bd < booking.check_in) return booking.check_in;
    if (bd >= booking.check_out) return booking.check_in;
    return bd;
  })();
  const [roomType, setRoomType] = useState<string>(defaultRoomType);
  const [effectiveDate, setEffectiveDate] = useState<string>(defaultDate);
  const [checkOutDate, setCheckOutDate] = useState<string>(booking.check_out);
  const [rate, setRate] = useState<string>("");
  const [occupantName, setOccupantName] = useState("");
  const [occupantPhone, setOccupantPhone] = useState("");
  useEffect(() => {
    if (!open) return;
    setRoomType(propertyRoomTypes[0]?.name ?? "");
    setEffectiveDate(defaultDate);
    setCheckOutDate(booking.check_out);
    setRate("");
    setOccupantName("");
    setOccupantPhone("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, booking.id]);

  // Preview only — the authoritative figure is computed by the shared pricing
  // engine (computeBookingItemSubtotal) inside addBookingItemDuringStay.
  const nights = checkOutDate > effectiveDate ? computeNights(effectiveDate, checkOutDate) : 0;
  const roomTotal = nights * (Number(rate) || 0);

  const submit = () => {
    const nightly = Number(rate);
    if (!Number.isFinite(nightly) || nightly <= 0) {
      toast.error("Enter a nightly rate.");
      return;
    }
    if (effectiveDate < booking.check_in) {
      toast.error("Check-in date is before the booking check-in.");
      return;
    }
    if (checkOutDate <= effectiveDate) {
      toast.error("Check-out must be after check-in.");
      return;
    }
    onConfirm({
      room_type: roomType,
      effectiveDate,
      checkOutDate,
      nightlyRate: nightly,
      occupantName: occupantName.trim() || null,
      occupantPhone: occupantPhone.trim() || null,
    });
  };


  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Add Room to Booking</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Room Type</span>
            <select
              value={roomType}
              onChange={(e) => setRoomType(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
            >
              {propertyRoomTypes.length === 0 && <option value="">No room types configured</option>}
              {propertyRoomTypes.map((rt) => (
                <option key={rt.name} value={rt.name}>{rt.name}</option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Check-In Date</span>
              <input
                type="date" value={effectiveDate}
                min={booking.check_in}
                onChange={(e) => setEffectiveDate(e.target.value)}
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
              />
            </label>
            <label className="block">
              <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Check-Out Date</span>
              <input
                type="date" value={checkOutDate}
                min={effectiveDate}
                onChange={(e) => setCheckOutDate(e.target.value)}
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
              />
            </label>
          </div>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Nightly Rate (₹)</span>
            <input
              type="number" inputMode="decimal" value={rate}
              onChange={(e) => setRate(e.target.value)}
              placeholder="0"
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
            />
          </label>
          <div className="flex items-center justify-between rounded-md border border-border bg-muted/30 px-3 py-2 text-sm">
            <span className="text-muted-foreground">
              Room Total · {nights} night{nights === 1 ? "" : "s"} × ₹{(Number(rate) || 0).toLocaleString("en-IN")}
            </span>
            <span className="font-medium tabular-nums">₹{roomTotal.toLocaleString("en-IN")}</span>
          </div>

          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Occupant Name (optional)</span>
            <input
              value={occupantName} onChange={(e) => setOccupantName(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Occupant Phone (optional)</span>
            <PhoneField value={occupantPhone} onChange={setOccupantPhone} showError />
          </label>
          <div className="text-[11px] text-muted-foreground">
            The room will be added as Unassigned. Assign a physical room from the row menu after saving.
          </div>
        </div>
        <DialogFooter>
          <button onClick={() => onOpenChange(false)} className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground">Cancel</button>
          <button
            onClick={submit}
            className="inline-flex items-center gap-2 rounded-md gold-gradient px-4 py-2 text-sm font-medium text-charcoal"
          >
            Add Room
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


/**
 * Modal editor for a Booking Item's Primary Occupant + Operational Notes.
 * Opened from the row ⋮ menu ("Edit Occupant & Notes"). Both save paths flow
 * through the shared `updateBookingItemOccupant` / `updateBookingItemOperationalNotes`
 * orchestration APIs so the activity timeline stays consistent.
 */
function ItemOccupantNotesDialog({
  item, open, onOpenChange, onSaveOccupant, onSaveNotes,
}: {
  item: any | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSaveOccupant: (itemId: string, name: string | null, phone: string | null) => Promise<void> | void;
  onSaveNotes: (itemId: string, notes: string | null) => Promise<void> | void;
}) {
  const [name, setName] = useState<string>("");
  const [phone, setPhone] = useState<string>("");
  const [notes, setNotes] = useState<string>("");
  const [saving, setSaving] = useState(false);
  // Reseed local state whenever a new item is opened.
  const openedItemId = item?.id ?? null;
  const seededRef = useRef<string | null>(null);
  if (open && openedItemId && seededRef.current !== openedItemId) {
    seededRef.current = openedItemId;
    setName(item.primary_occupant_name ?? "");
    setPhone(item.primary_phone ?? "");
    setNotes(item.operational_notes ?? "");
  }
  if (!open && seededRef.current !== null) seededRef.current = null;

  if (!item) return null;
  const save = async () => {
    setSaving(true);
    try {
      await onSaveOccupant(item.id, name.trim() || null, phone.trim() || null);
      await onSaveNotes(item.id, notes.trim() || null);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Edit Occupant &amp; Notes</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Primary Occupant</span>
            <input value={name} onChange={(e) => setName(e.target.value)}
              placeholder="Guest name" className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Primary Mobile</span>
            <PhoneField value={phone} onChange={setPhone} showError />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Operational Notes</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3}
              placeholder="e.g. no housekeeping before 11am"
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
          </label>
        </div>
        <DialogFooter>
          <button onClick={() => onOpenChange(false)} className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground">Cancel</button>
          <button
            disabled={saving}
            onClick={save}
            className="inline-flex items-center gap-2 rounded-md gold-gradient px-4 py-2 text-sm font-medium text-charcoal disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CheckoutOverrideForm({ balance, onCancel, onAddPayment, onProceed }: {
  balance: number;
  onCancel: () => void;
  onAddPayment: () => void;
  onProceed: (reason: string | null) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <>
      <div className="px-1">
        <label className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1">Override Reason (optional)</label>
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2}
          className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" placeholder="e.g. Guest will settle via bank transfer tomorrow" />
        <p className="text-[10px] text-muted-foreground mt-1">Outstanding: ₹{balance.toLocaleString("en-IN")}</p>
      </div>
      <AlertDialogFooter className="flex-wrap gap-2">
        <AlertDialogCancel onClick={onCancel}>Cancel</AlertDialogCancel>
        <button onClick={onAddPayment}
          className="inline-flex items-center justify-center rounded-md border border-border bg-card px-4 py-2 text-sm hover:border-gold/40">
          Add Payment
        </button>
        <AlertDialogAction onClick={() => onProceed(reason.trim() || null)}
          className="bg-warning text-charcoal hover:bg-warning/90">
          Proceed with Override
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}


function BookingCard({ b, items = [], balance, chargesTotal = 0, charges = [], headerActions }: { b: any; items?: any[]; balance: number; chargesTotal?: number; charges?: any[]; headerActions?: React.ReactNode }) {
  const branding = usePropertyBranding(b.property_id);
  const [logoFailed, setLogoFailed] = useState(false);
  const multi = items.length > 1;
  const party = aggregateGuests(items, b);
  const checkTimes = useOpsTimeLabels();
  const dayUse = isDayUse(b.check_in, b.check_out);
  const arrival = dayUse ? dayUseTimeLabel(b.expected_arrival_at) : checkTimes.checkIn;
  const departure = dayUse ? dayUseTimeLabel(b.expected_departure_at) : checkTimes.checkOut;
  const fmtDate = (s: string) => new Date(s).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  return (
    <div className="luxe-card rounded-2xl p-4 md:p-8 relative overflow-hidden print:border-0 print:shadow-none print:bg-white print:text-black">
      <div className="absolute -right-32 -top-32 h-80 w-80 rounded-full bg-gold/5 blur-3xl pointer-events-none print:hidden" />
      {headerActions && (
        <div className="absolute top-3 right-3 z-20 print:hidden">
          {headerActions}
        </div>
      )}

      <div className="relative flex flex-col md:flex-row md:items-center md:justify-between gap-2 pb-3 border-b border-border pr-10">
        <div className="flex items-center gap-3">
          <div className="h-11 min-w-11 max-w-[130px] px-1 shrink-0 rounded-md gold-gradient flex items-center justify-center overflow-hidden">
            {branding.logo_url && !logoFailed ? (
              <img
                src={branding.logo_url}
                alt={branding.name}
                className="h-full w-auto max-w-full object-contain p-0.5"
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <span className="font-display text-lg font-semibold text-charcoal">{branding.monogram}</span>
            )}
          </div>
          <div>
            <div className="font-display text-lg leading-tight uppercase">{branding.name}</div>
            <div className="text-[9px] tracking-[0.25em] text-gold/80 uppercase">
              {branding.legal_name || "Boutique · Luxury · Stay"}
            </div>
          </div>
        </div>
        <div className="text-left md:text-right text-sm leading-tight">
          <div><span className="text-muted-foreground">Booking ID:</span> <span className="font-medium">{b.booking_reference}</span></div>
          <div className="text-xs text-muted-foreground">Created: {new Date(b.created_at).toLocaleDateString("en-IN")}</div>
        </div>
      </div>

      <div className="relative py-3 border-b border-border">
        <h4 className="text-[10px] uppercase tracking-[0.25em] text-gold mb-1.5">Guest Details</h4>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 sm:gap-3 text-sm">
          <div className="flex items-center gap-2"><User className="h-3.5 w-3.5 text-muted-foreground" />{b.guest_name}</div>
          {b.phone && <div className="flex items-center gap-2"><Phone className="h-3.5 w-3.5 text-muted-foreground" />{b.phone}</div>}
          {b.email && <div className="flex items-center gap-2"><Mail className="h-3.5 w-3.5 text-muted-foreground" />{b.email}</div>}
        </div>
      </div>

      {(b.notes || b.special_requests) && (
        <div className="relative py-3 border-b border-border space-y-1.5">
          <h4 className="text-[10px] uppercase tracking-[0.25em] text-gold">Booking Notes</h4>
          {b.notes && (
            <div className="rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs text-foreground whitespace-pre-wrap">
              {b.notes}
            </div>
          )}
          {b.special_requests && (
            <div className="rounded-md border border-gold/40 bg-gold-soft/30 px-3 py-2 text-xs text-foreground whitespace-pre-wrap">
              <span className="text-[10px] uppercase tracking-wider text-gold mr-1.5">Special Request:</span>
              {b.special_requests}
            </div>
          )}
        </div>
      )}

      {multi ? (
        <div className="relative py-3 border-b border-border space-y-3">
          <StayItemsList items={items} expectedArrivalAt={b.expected_arrival_at} expectedDepartureAt={b.expected_departure_at} />
        </div>
      ) : items.length === 1 ? (
        <div className="relative py-3 border-b border-border">
          <h4 className="text-[10px] uppercase tracking-[0.25em] text-gold mb-1.5">Stay Details</h4>
          <ul className="text-sm space-y-0.5">
            <li>• <span className="text-muted-foreground">Room Type:</span> {items[0].room_type}{items[0].rooms > 1 ? ` × ${items[0].rooms}` : ""}</li>
            {dayUse && <li className="text-gold font-medium">Day-Use / Transit</li>}
            <li>• <span className="text-muted-foreground">Check-In:</span> {fmtDate(items[0].check_in)}, {arrival}</li>
            <li>• <span className="text-muted-foreground">Check-Out:</span> {fmtDate(items[0].check_out)}, {departure} {!dayUse && <>({items[0].nights}N)</>}</li>
            <li>• <span className="text-muted-foreground">Guests:</span> {formatGuestParty(party)}</li>
            {items[0].breakfast_included && <li>• <span className="text-muted-foreground">Breakfast:</span> Included</li>}
            {items[0].early_check_in && (() => {
              const slotVal = (items[0] as any).early_check_in_slot as string | null | undefined;
              const slotLabel = EARLY_CHECK_IN_SLOTS.find((s) => s.value === slotVal)?.label ?? slotVal ?? "Early Check-in";
              const slotFee = EARLY_CHECK_IN_SLOTS.find((s) => s.value === slotVal)?.fee ?? Number(items[0].rate || 0);
              const fee = (items[0] as any).early_check_in_override != null ? Number((items[0] as any).early_check_in_override) : slotFee;
              return (
                <li className="text-gold">
                  • <span className="text-muted-foreground">Early Check-in:</span> {slotLabel} (₹{Math.round(fee).toLocaleString("en-IN")})
                </li>
              );
            })()}
            {items[0].late_check_out && (() => {
              const slotVal = (items[0] as any).late_check_out_slot as string | null | undefined;
              const slotLabel = LATE_CHECK_OUT_SLOTS.find((s) => s.value === slotVal)?.label ?? slotVal ?? "Late Check-out";
              const slotFee = LATE_CHECK_OUT_SLOTS.find((s) => s.value === slotVal)?.fee ?? Number(items[0].rate || 0);
              const fee = (items[0] as any).late_check_out_override != null ? Number((items[0] as any).late_check_out_override) : slotFee;
              return (
                <li className="text-gold">
                  • <span className="text-muted-foreground">Late Check-out:</span> {slotLabel} (₹{Math.round(fee).toLocaleString("en-IN")})
                </li>
              );
            })()}
          </ul>
        </div>
      ) : (
        <div className="relative py-3 border-b border-border">
          <h4 className="text-[10px] uppercase tracking-[0.25em] text-gold mb-1.5">Stay Details</h4>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div><div className="text-[10px] uppercase tracking-wider text-muted-foreground">Check-In</div><div className="flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5 text-muted-foreground" />{fmtDate(b.check_in)}, {arrival}</div></div>
            <div><div className="text-[10px] uppercase tracking-wider text-muted-foreground">Check-Out</div><div className="flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5 text-muted-foreground" />{fmtDate(b.check_out)}, {departure}</div></div>
            <div className="col-span-2 text-xs text-muted-foreground">{formatGuestParty(party)} · {dayUse ? "Day-Use / Transit" : `${b.nights} Night${b.nights === 1 ? "" : "s"}`}{b.room_details ? ` · ${b.room_details}` : ""}</div>
            {((b as any).expected_arrival_at || (b as any).expected_departure_at) && (
              <div className="col-span-2 rounded-md border border-gold/30 bg-gold-soft/30 px-2.5 py-1.5 text-[11px]">
                <span className="uppercase tracking-wider text-gold text-[10px]">Expected</span>{" "}
                {(b as any).expected_arrival_at && (
                  <>Arrival {new Date((b as any).expected_arrival_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</>
                )}
                {(b as any).expected_arrival_at && (b as any).expected_departure_at ? " · " : ""}
                {(b as any).expected_departure_at && (
                  <>Departure {new Date((b as any).expected_departure_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="relative py-3 border-b border-border">
        <h4 className="text-[10px] uppercase tracking-[0.25em] text-gold mb-1.5">Pricing Summary</h4>
        {(() => {
          const discount = Number(b.discount || 0);
          const taxRate = Number(b.tax_rate ?? 0.05);
          const taxesIncluded = !!(b as any).taxes_included;
          const overrideTotal = (b as any).total_override ?? null;
          const pricing = computePricing(items as any, discount, taxRate, {
            totalOverride: overrideTotal,
            taxesIncluded,
          });
          const subtotal = b.subtotal != null ? Number(b.subtotal) : pricing.subtotal;
          const taxes = b.taxes != null ? Number(b.taxes) : pricing.taxes;
          const total = Number(b.amount);
          const finalPayable = total + chargesTotal;
          return (
            <ul className="text-sm space-y-0.5">
              <PriceRow label="Room Charges" value={pricing.mainStayCharges} />
              {pricing.additionalLineItems.length > 0 && (
                <>
                  <li className="pt-1 text-[10px] uppercase tracking-wider text-muted-foreground">Additional Stay Charges</li>
                  {pricing.additionalLineItems.map((li, idx) => (
                    <PriceRow
                      key={`${li.label}-${idx}`}
                      label={
                        li.discount && li.discount > 0 && li.standardValue
                          ? `${li.label} (Std ₹${li.standardValue.toLocaleString("en-IN")} − ₹${li.discount.toLocaleString("en-IN")})`
                          : li.label
                      }
                      value={li.value}
                    />
                  ))}
                </>
              )}
              {chargesTotal > 0 && (
                <>
                  <li className="pt-1 text-[10px] uppercase tracking-wider text-muted-foreground">In-House Charges <span className="normal-case text-muted-foreground/70">(tax incl.)</span></li>
                  {charges.map((c: any) => (
                    <PriceRow
                      key={c.id}
                      label={`${c.category}${c.category === "Other" && c.other_description ? ` · ${c.other_description}` : ""}${Number(c.quantity) !== 1 ? ` × ${Number(c.quantity)}` : ""}`}
                      value={Number(c.amount)}
                    />
                  ))}
                </>
              )}
              <PriceRow label="Subtotal" value={pricing.itemsTotal + chargesTotal} />
              {(pricing.discount > 0 || discount > 0) && <PriceRow label="Discount" value={-Math.max(pricing.discount, discount)} percent={discountPercentage(Math.max(pricing.discount, discount), pricing.itemsTotal)} />}
              <PriceRow label="Taxable Amount" value={subtotal} />
              <PriceRow label={`Tax (${Math.round(taxRate * 100)}%)`} value={taxes} />
              <li className="flex items-baseline justify-between pt-1.5 mt-1 border-t border-border">
                <span className="font-display text-lg">Final Booking Amount</span>
                <span className="font-display text-xl gold-text-gradient">₹{finalPayable.toLocaleString("en-IN")}</span>
              </li>
            </ul>
          );
        })()}
      </div>

      <div className="relative py-3 border-b border-border">
        <h4 className="text-[10px] uppercase tracking-[0.25em] text-gold mb-1.5">Payment Summary</h4>
        {(() => {
          const depAmt = Math.max(0, Number((b as any).security_deposit_amount || 0));
          const depStatus = (b as any).security_deposit_status || (depAmt > 0 ? "held" : "none");
          const heldAmt = depStatus === "held" ? depAmt : 0;
          return (
            <ul className="text-sm space-y-0.5">
              <PriceRow label="Room & Stay Total" value={Number(b.amount)} />
              {chargesTotal > 0 && <PriceRow label="In-House Charges" value={chargesTotal} />}
              {depAmt > 0 && (
                <PriceRow label={`Refundable Security Deposit (${depStatus}, 0% GST)`} value={depAmt} />
              )}
              <PriceRow label={heldAmt > 0 ? "Grand Total Payable" : "Total Payable"} value={Number(b.amount) + chargesTotal + heldAmt} />
              <PriceRow label="Amount Paid" value={-Number(b.advance_paid || 0)} />
              <li className="flex items-baseline justify-between pt-1.5 mt-1 border-t border-border">
                <span className="text-sm font-medium">{balance < 0 ? "Guest Credit" : "Balance Due"}</span>
                <span className={cn("font-display text-lg", balance < 0 ? "text-success" : "text-gold")}>₹{Math.abs(balance).toLocaleString("en-IN")}</span>
              </li>
            </ul>
          );
        })()}
      </div>


      {b.notes && <div className="relative py-2 border-b border-border text-sm"><span className="text-muted-foreground">Notes: </span>{b.notes}</div>}
      {b.internal_notes && (
        <div className="relative py-2 border-b border-border print:hidden">
          <div className="rounded-md border border-warning/30 bg-warning/5 p-2 text-xs">
            <span className="text-warning font-medium">Internal: </span>{b.internal_notes}
          </div>
        </div>
      )}

      <div className="relative pt-3 text-center">
        <p className="font-display italic text-base text-gold/90">
          {branding.invoice_footer || `Thank you for booking with ${branding.name}`}
        </p>
        <div className="flex justify-center gap-1 mt-1">
          {Array.from({ length: 5 }).map((_, i) => <Star key={i} className="h-3.5 w-3.5 fill-gold text-gold" />)}
        </div>
      </div>
    </div>
  );
}

function PriceRow({ label, value, percent }: { label: string; value: number; percent?: number }) {
  return (
    <li className="flex items-baseline justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("tabular-nums", value < 0 && "text-success")}>
        {value === 0 ? "—" : `${value < 0 ? "−" : ""}₹${Math.abs(value).toLocaleString("en-IN")}`}
        {percent !== undefined && ` (${percent}%)`}
      </span>
    </li>
  );
}





function PaymentsLedger({ bookingId, bookingAmount, chargesTotal = 0, heldDeposit = 0, advance, balance, customerId, isDeleted = false, onRequestRefund }: {
  bookingId: string; bookingAmount: number; chargesTotal?: number; heldDeposit?: number; advance: number; balance: number; customerId: string; isDeleted?: boolean;
  onRequestRefund?: (suggestedAmount: number) => void;
}) {
  const qc = useQueryClient();
  const { isAdmin, isOwner } = useUserRole();
  const { has } = usePermissions();
  const canEditPayments = has("reporting.payments.view") && (isAdmin || isOwner);
  const [addOpen, setAddOpen] = useState(false);
  const [editPayment, setEditPayment] = useState<BookingPaymentRow | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const { user: payAuthUser } = useAuth();
  const isPayAuditSuperAdmin = isAuditSuperAdminEmail(payAuthUser?.email);
  const hidePaymentActivity = useServerFn(softDeleteAuditEntryFn);
  const clearFlagFn = useServerFn(clearPaymentAuditFlag);
  const [hidingPayActId, setHidingPayActId] = useState<string | null>(null);
  const [reviewPayment, setReviewPayment] = useState<any | null>(null);
  const [reviewSignedUrl, setReviewSignedUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setReviewSignedUrl(null);
    if (reviewPayment?.ocr_image_path) {
      void signedAttachmentUrl(reviewPayment.ocr_image_path, 300).then((url) => {
        if (!cancelled) setReviewSignedUrl(url);
      });
    }
    return () => { cancelled = true; };
  }, [reviewPayment]);

  const clearAuditFlag = useMutation({
    mutationFn: (paymentId: string) => clearFlagFn({ data: { paymentId } }),
    onSuccess: () => {
      toast.success("Audit flag approved and cleared");
      setReviewPayment(null);
      qc.invalidateQueries({ queryKey: ["booking-payments", bookingId] });
      qc.invalidateQueries({ queryKey: ["unverified-payments-count"] });
      qc.invalidateQueries({ queryKey: ["all-booking-payments"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to clear flag"),
  });
  const { data: payments = [] } = useQuery({
    queryKey: ["booking-payments", bookingId],
    queryFn: () => listBookingPayments(bookingId),
  });
  const { data: activities = [] } = useQuery({
    queryKey: ["booking-payment-activities", bookingId],
    queryFn: () => listBookingPaymentActivities(bookingId),
  });
  const { data: razorpayOrders = [] } = useQuery({
    queryKey: ["booking-razorpay-orders", bookingId],
    queryFn: async () => {
      const { data } = await supabase
        .from("razorpay_orders" as any)
        .select("order_id, status, amount_paise, created_at")
        .eq("booking_id", bookingId)
        .order("created_at", { ascending: false })
        .limit(5);
      return (data ?? []) as unknown as Array<{ order_id: string; status: string; amount_paise: number; created_at: string }>;
    },
  });
  const hasOpenRazorpayOrder = hasUnrecordedRazorpayOrder(razorpayOrders, payments as any);
  const checkRazorpayFn = useServerFn(checkBookingRazorpayOrders);
  const checkRazorpayMut = useMutation({
    mutationFn: () => checkRazorpayFn({ data: { bookingId } }),
    onSuccess: async (res) => {
      if (res.status === "recorded") {
        const { refreshAfterBookingMutation } = await import("@/lib/booking-pricing-sync");
        await refreshAfterBookingMutation(qc, bookingId);
        qc.invalidateQueries({ queryKey: ["booking-payment-activities", bookingId] });
        qc.invalidateQueries({ queryKey: ["booking-razorpay-orders", bookingId] });
        qc.invalidateQueries({ queryKey: ["cash"] });
        toast.success(`Payment ₹${Math.round(res.amountInr ?? 0).toLocaleString("en-IN")} recorded`);
      } else if (res.status === "already_recorded") {
        qc.invalidateQueries({ queryKey: ["booking-razorpay-orders", bookingId] });
        toast.info("Already recorded");
      } else if (res.status === "not_captured") {
        toast.info("No captured payment found in Razorpay");
      } else {
        toast.error(res.message || "Could not check Razorpay");
      }
    },
    onError: (e: any) => toast.error(e.message || "Could not check Razorpay"),
  });


  const del = useMutation({
    mutationFn: (id: string) => deleteBookingPayment(id),
    onSuccess: async () => {
      // UAT-034: payment delete flows through the shared recalc engine so
      // totals reconcile immediately (no drift between Payment History and
      // Booking Summary).
      const { refreshAfterBookingMutation } = await import("@/lib/booking-pricing-sync");
      await refreshAfterBookingMutation(qc, bookingId);
      qc.invalidateQueries({ queryKey: ["booking-payment-activities", bookingId] });
      qc.invalidateQueries({ queryKey: ["booking-razorpay-orders", bookingId] });
      qc.invalidateQueries({ queryKey: ["cash"] });
      toast.success("Payment removed");
      setDeleteId(null);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const pendingDelete = payments.find((p) => p.id === deleteId);

  return (
    <div className="luxe-card rounded-xl p-5">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h4 className="font-display text-lg flex items-center gap-2"><Wallet className="h-4 w-4 text-gold" /> Payments</h4>
        <div className="flex flex-wrap items-center gap-1.5">
          {hasOpenRazorpayOrder && !isDeleted && (
            <button
              type="button"
              onClick={() => checkRazorpayMut.mutate()}
              disabled={checkRazorpayMut.isPending}
              className="rounded-md border border-gold/40 bg-gold-soft/30 text-gold px-2.5 py-1.5 text-[11px] font-medium hover:bg-gold-soft/50 disabled:opacity-50"
            >
              {checkRazorpayMut.isPending ? "Checking…" : "Check Razorpay"}
            </button>
          )}
          {onRequestRefund && advance > 0 && (
            <button
              onClick={() => onRequestRefund(0)}
              disabled={isDeleted}
              title={isDeleted ? "Booking is in Recycle Bin. Restore to issue refunds." : undefined}
              className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive px-2.5 py-1.5 text-[11px] font-medium hover:bg-destructive/20 disabled:opacity-50 disabled:cursor-not-allowed">
              Refund
            </button>
          )}
          <button
            onClick={() => setAddOpen(true)}
            disabled={balance <= 0 || isDeleted}
            title={isDeleted ? "Booking is in Recycle Bin. Restore to record payments." : undefined}
            className="rounded-md gold-gradient px-3 py-1.5 text-xs font-medium text-charcoal disabled:opacity-50 disabled:cursor-not-allowed">
            + Add Payment
          </button>
        </div>
      </div>
      <div className="space-y-1 text-sm">
        <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Room &amp; Stay Total</span><Money value={bookingAmount} size="sm" /></div>
        {chargesTotal > 0 && (
          <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">In-House Charges</span><Money value={chargesTotal} size="sm" /></div>
        )}
        {heldDeposit > 0 && (
          <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Security Deposit (Held, 0% GST)</span><Money value={heldDeposit} size="sm" /></div>
        )}
        <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">{heldDeposit > 0 ? "Grand Total Payable" : "Total Payable"}</span><Money value={bookingAmount + chargesTotal + heldDeposit} size="sm" /></div>
        <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Total Advance Paid (net of refunds)</span><Money value={advance} size="sm" /></div>
        <div className="flex justify-between items-baseline gap-3 border-t border-border pt-2"><span className="font-medium">{balance < 0 ? "Guest Credit" : "Balance Due"}</span><Money value={Math.abs(balance)} size="lg" className={balance < 0 ? "text-success" : "gold-text-gradient"} /></div>
      </div>

      {payments.length > 0 && (
        <div className="mt-4 space-y-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Payment History</div>
          {payments.map((p) => {
            const isRefund = (p as any).is_refund === true;
            const attachment = (p as any).ocr_image_path as string | null | undefined;
            const openAttachment = async () => {
              const url = await signedAttachmentUrl(attachment);
              if (url) window.open(url, "_blank");
              else toast.error("Could not open attachment");
            };
            return (
            <div key={p.id} className={cn("text-xs rounded-md border px-3 py-2 flex items-start justify-between gap-2",
              isRefund ? "border-destructive/40 bg-destructive/5" : "border-border bg-secondary/40")}>
              <div className="min-w-0">
                <div className="font-medium tabular flex flex-wrap items-center gap-1.5">
                  {isRefund && <span className="text-destructive mr-1">REFUND</span>}
                  <span className={isRefund ? "text-destructive" : ""}>{isRefund ? "−" : ""}₹{Number(p.amount).toLocaleString("en-IN")}</span>
                  <span className="text-muted-foreground"> · {p.payment_mode}</span>
                  {isPaymentAuditFlagged(p as any) && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-400">
                      <AuditAlertIcon className="h-2.5 w-2.5" /> Audit Flagged
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-muted-foreground">{isRefund ? "Refunded By" : "Collected By"}: {p.collected_by} · {new Date(p.occurred_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}</div>
                {(p.utr || p.paid_to) && (
                  <div className="text-[10px] text-muted-foreground mt-0.5">
                    {p.utr && <>UTR: <span className="font-mono text-foreground/80">{p.utr}</span></>}
                    {p.utr && p.paid_to && <> · </>}
                    {p.paid_to && <>Paid To: <span className="text-foreground/80">{p.paid_to}</span></>}
                  </div>
                )}
                {p.notes && <div className="text-[10px] text-muted-foreground mt-0.5 truncate">{p.notes}</div>}
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                {(isAdmin || isPayAuditSuperAdmin) && isPaymentAuditFlagged(p as any) && (
                  <button
                    type="button"
                    onClick={() => setReviewPayment(p)}
                    className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300 hover:bg-amber-500/25 mr-1"
                  >
                    Review
                  </button>
                )}
                {attachment && (
                  <button onClick={openAttachment}
                    className="p-1 text-muted-foreground hover:text-gold" title="View attachment">
                    <Paperclip className="h-3.5 w-3.5" />
                  </button>
                )}
                {canEditPayments && (
                  <button onClick={() => setEditPayment(p)}
                    className="p-1 text-muted-foreground hover:text-gold" title="Edit">
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
                {isAdmin && canEditPayments && (
                  <button onClick={() => setDeleteId(p.id)}
                    className="p-1 text-muted-foreground hover:text-destructive" title="Delete (admin only)">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
            );
          })}
        </div>
      )}

      {activities.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <button onClick={() => setAuditOpen(o => !o)}
            className="w-full text-left text-[10px] uppercase tracking-wider text-muted-foreground hover:text-gold inline-flex items-center gap-1.5">
            <History className="h-3 w-3" /> Audit History ({activities.length}) {auditOpen ? "▴" : "▾"}
          </button>
          {auditOpen && (
            <div className="mt-2 space-y-1.5 max-h-64 overflow-auto">
              {activities.map((a) => (
                <div key={a.id} className="text-[11px] rounded-md bg-secondary/30 px-2.5 py-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={cn(
                      "font-medium",
                      a.action === "created" && "text-success",
                      a.action === "deleted" && "text-destructive",
                      a.action === "updated" && "text-gold",
                    )}>{a.summary}</span>
                    <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[10px] text-muted-foreground tabular-nums">
                      {new Date(a.created_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
                    </span>
                    {isPayAuditSuperAdmin && (
                      <button
                        type="button"
                        disabled={hidingPayActId === a.id}
                        title="Hide audit entry"
                        aria-label="Hide audit entry"
                        onClick={async () => {
                          if (!confirm("Hide this audit entry?")) return;
                          setHidingPayActId(a.id);
                          try {
                            await hidePaymentActivity({ data: { target: "booking_payment_activities", id: a.id } });
                            toast.success("Audit entry hidden");
                            qc.invalidateQueries({ queryKey: ["booking-payment-activities", bookingId] });
                          } catch (err: any) {
                            toast.error(err?.message || "Could not hide audit entry");
                          } finally {
                            setHidingPayActId(null);
                          }
                        }}
                        className="rounded p-1 text-muted-foreground hover:text-destructive hover:bg-destructive/10 disabled:opacity-40"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                    </div>
                  </div>
                  {a.field && (a.old_value || a.new_value) && (
                    <div className="text-[10px] text-muted-foreground mt-0.5">
                      {a.field}: <span className="line-through">{a.old_value ?? "—"}</span> → <span className="text-foreground">{a.new_value ?? "—"}</span>
                    </div>
                  )}
                  <div className="text-[10px] text-muted-foreground mt-0.5">
                    By {a.actor_name ?? "system"}{a.actor_role ? ` (${a.actor_role})` : ""}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}



      {addOpen && (
        <AddBookingPaymentModal
          bookingId={bookingId} customerId={customerId} maxAmount={Math.max(0, balance)}
          onClose={() => setAddOpen(false)}
        />
      )}
      {canEditPayments && editPayment && (
        <AddBookingPaymentModal
          bookingId={bookingId} customerId={customerId}
          maxAmount={Math.max(0, balance + Number(editPayment.amount))}
          payment={editPayment}
          onClose={() => setEditPayment(null)}
        />
      )}

      {reviewPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setReviewPayment(null)}>
          <div
            className="luxe-card rounded-xl w-full max-w-lg p-5 space-y-4 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-lg">Audit Unverified Payment</h3>
                <p className="text-xs text-muted-foreground">
                  ₹{Number(reviewPayment.amount).toLocaleString("en-IN")} · {reviewPayment.payment_mode} · Recorded by {reviewPayment.collected_by}
                </p>
              </div>
              <button type="button" onClick={() => setReviewPayment(null)} className="p-1 rounded hover:bg-accent">
                <AuditModalClose className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-300 space-y-1">
              {reviewPayment.ocr_amount_unverified && (
                <div>• <AuditAlertIcon className="inline h-3.5 w-3.5 mr-1" />Unverified Amount: AI could not confirm amount with high confidence.</div>
              )}
              {reviewPayment.ocr_payee_unverified && (
                <div>• <AuditAlertIcon className="inline h-3.5 w-3.5 mr-1" />Mismatched Payee: Extracted payee &ldquo;{reviewPayment.ocr_extracted_payee || "Unknown"}&rdquo; does not match hotel account.</div>
              )}
            </div>

            {reviewSignedUrl ? (
              <div className="rounded-lg border border-border overflow-hidden bg-black/40 flex justify-center">
                <img src={reviewSignedUrl} alt="Payment receipt" className="max-h-72 object-contain" />
              </div>
            ) : reviewPayment.ocr_image_path ? (
              <div className="text-xs text-muted-foreground italic">Loading receipt preview…</div>
            ) : (
              <div className="text-xs text-muted-foreground italic">No screenshot uploaded.</div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReviewPayment(null)}
                className="rounded-md border border-border bg-card px-3 py-2 text-xs"
              >
                Close
              </button>
              <button
                type="button"
                disabled={clearAuditFlag.isPending}
                onClick={() => clearAuditFlag.mutate(reviewPayment.id)}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {clearAuditFlag.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <AuditShieldCheck className="h-3.5 w-3.5" />}
                Approve &amp; Clear Flag
              </button>
            </div>
          </div>
        </div>
      )}

      <AlertDialog open={!!deleteId} onOpenChange={(o) => { if (!o) setDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this payment?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete && (
                <>
                  You're about to delete <span className="font-medium text-foreground">₹{Number(pendingDelete.amount).toLocaleString("en-IN")} · {pendingDelete.payment_mode}</span> collected by {pendingDelete.collected_by}.
                  <br /><br />
                  This will recalculate <span className="text-foreground">Advance Paid</span> and <span className="text-foreground">Balance Due</span>, and the corresponding CashBook entry (if any) and Payment Reports will be affected. This action cannot be undone.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteId && del.mutate(deleteId)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete Payment
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function GuestDocumentsSummary({ bookingId, onOpen }: { bookingId: string; onOpen: () => void }) {
  const { data: docs = [] } = useQuery({
    queryKey: ["guest-documents", bookingId],
    queryFn: () => listGuestDocuments(bookingId),
  });
  const { data: retention } = useQuery({
    queryKey: ["documents-retention"],
    queryFn: getDocumentsRetention,
  });
  const count = docs.length;
  const retentionDays = retention?.retention_days ?? 60;
  const retentionLabel = retentionDays === 0
    ? "Documents are retained indefinitely."
    : `Auto-deleted after ${retentionDays} days.`;
  return (
    <div className="luxe-card rounded-xl p-5 print:hidden">
      <div className="flex items-center justify-between mb-3">
        <h4 className="font-display text-lg flex items-center gap-2">
          <FileText className="h-4 w-4 text-gold" /> Guest Documents
        </h4>
        <span className={cn(
          "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] uppercase tracking-wider",
          count > 0 ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500" : "border-warning/40 bg-warning/10 text-warning",
        )}>
          {count > 0 ? `Uploaded · ${count}` : "Pending"}
        </span>
      </div>
      {count === 0 ? (
        <p className="text-xs text-muted-foreground mb-3">
          No documents on file. Aadhaar, PAN, Passport, Driving License or Other accepted. {retentionLabel}
        </p>
      ) : (
        <ul className="text-xs space-y-1 mb-3">
          {docs.slice(0, 3).map((d: any) => (
            <li key={d.id} className="flex items-center justify-between text-muted-foreground">
              <span>{d.doc_type}</span>
              <span className="text-[10px]">{new Date(d.uploaded_at).toLocaleDateString("en-IN")}</span>
            </li>
          ))}
          {count > 3 && <li className="text-[10px] text-muted-foreground italic">+{count - 3} more…</li>}
        </ul>
      )}
      <button onClick={onOpen}
        className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs hover:border-gold/40">
        <FileText className="h-3.5 w-3.5" /> Manage Documents
      </button>
    </div>
  );
}


