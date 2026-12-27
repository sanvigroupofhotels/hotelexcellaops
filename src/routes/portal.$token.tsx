/**
 * Public Guest Portal — view booking, update details, pay, manage documents,
 * order food, raise complaints, give reviews, and self-cancel (when eligible).
 */
import { createFileRoute } from "@tanstack/react-router";
import { getPublicFoodMenuUrl } from "@/lib/property-domain";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Loader2, CheckCircle2, User, Calendar, Phone, Mail, AlertTriangle, MessageSquare,
  Save, ChevronDown, FileCheck, UtensilsCrossed, MessageCircleWarning, Star, XCircle,
  ExternalLink, CreditCard, MessageCircle, Plus, Trash2, FileText, RotateCw,
} from "lucide-react";
import { sanitizePortalError } from "@/lib/portal-error";
import { toast } from "sonner";
import { validatePhoneNumber, normalizePhoneNumber } from "@/lib/phone";
import { PhoneField } from "@/components/phone-field";
import {
  getPortalBooking,
  createRazorpayOrder,
  recordPayAtHotelIntent,
  updateGuestPortalDetails,
  confirmRazorpayPayment,
  reconcilePortalRazorpayOrders,
  listPortalDocuments,
  listPortalComplaints,
  cancelPortalBooking,
  submitPortalComplaint,
  submitPortalReview,
  listPortalPhones,
  addPortalPhone,
  deletePortalPhone,
  getPortalInvoice,
} from "@/lib/portal.functions";
import { getPortalFoodOrdersFn } from "@/lib/food-ordering.functions";
import { PortalPaymentOptions, type PortalPaymentChoice } from "@/components/portal/payment-options";
import { isReviewBoosterEligible, resolveFeedbackRouting } from "@/components/portal/guest-stay-feedback";
import { GuestDocumentsDialog } from "@/components/guest-documents-dialog";
import { InvoiceDialog } from "@/components/invoice-dialog";
import { PropertyStartupSplash } from "@/components/startup-splash";
import { setBrowserTabBranding } from "@/lib/dynamic-favicon";
import { formatGuestParty } from "@/lib/pricing";
import {
  DEFAULT_PROPERTY_ID,
  DEFAULT_RECEPTION_PHONE,
  formatPhoneForTel,
  formatPhoneForWa,
  getPropertyDisplayName,
  getPropertyDomainConfig,
} from "@/lib/property-domain";

export const Route = createFileRoute("/portal/$token")({
  component: GuestPortal,
  head: () => ({
    meta: [
      { title: "Guest Portal" },
      { name: "robots", content: "noindex, nofollow" },
      { name: "description", content: "Guest booking, payments, documents and tax invoices." },
      { property: "og:title", content: "Guest Portal" },
      { property: "og:description", content: "Guest booking, payments, documents and tax invoices." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  errorComponent: ({ error }) => <PortalErrorFallback error={error} />,
});

function PortalErrorFallback({ error }: { error: unknown }) {
  const friendlyMessage = sanitizePortalError(error);
  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-background">
      <div className="luxe-card rounded-xl p-6 max-w-md w-full text-center space-y-4">
        <div className="mx-auto h-12 w-12 rounded-full border border-amber-500/40 bg-amber-500/10 flex items-center justify-center">
          <AlertTriangle className="h-6 w-6 text-gold" />
        </div>
        <div className="space-y-1.5">
          <h1 className="font-display text-xl">Unable to Load Booking</h1>
          <p className="text-sm text-muted-foreground">{friendlyMessage}</p>
        </div>
        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-gold text-black font-semibold hover:bg-gold-dark transition shadow"
          >
            <RotateCw className="h-4 w-4" /> Try Again / Reload
          </button>
          <a
            href="tel:+919985908131"
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-border bg-card hover:bg-muted text-foreground font-medium transition"
          >
            <Phone className="h-4 w-4 text-gold" /> Call Reception (+91 9985908131)
          </a>
          <a
            href="https://wa.me/919985908131?text=Hi%20Hotel%20Excella%2C%20I%20am%20having%20trouble%20opening%20my%20booking%20portal%20link."
            target="_blank"
            rel="noopener noreferrer"
            className="w-full flex items-center justify-center gap-2 text-xs text-muted-foreground hover:text-foreground transition pt-1"
          >
            <MessageCircle className="h-3.5 w-3.5 text-emerald-500" /> WhatsApp Hotel Reception
          </a>
        </div>
      </div>
    </div>
  );
}

const inr = (n: number) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

function errMsg(e: any, fallback = "Something went wrong"): string {
  if (!e) return fallback;
  const raw = typeof e === "string"
    ? e
    : (e instanceof Error ? e.message : (e?.message ?? e?.error?.message ?? e?.body?.message ?? e?.data?.message ?? e?.json?.message ?? ""));
  const msg = typeof raw === "string" ? raw.trim() : "";
  if (!msg) return fallback;
  // UAT-025 — never surface technical payloads to guests. Any serialized
  // Zod issue array, JSON body, stack trace, or fetch/network noise falls
  // back to the friendly business message.
  const technical =
    /^[\[{]/.test(msg) ||
    /"code":\s*"invalid_/i.test(msg) ||
    /zoderror|zod/i.test(msg) ||
    /^\s*at\s+/m.test(msg) ||
    /failed to fetch|networkerror|typeerror|unauthorized|forbidden|internal server/i.test(msg) ||
    msg.length > 220;
  return technical ? fallback : msg;
}

declare global { interface Window { Razorpay?: any; } }

function loadRazorpayCheckout(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined") return reject(new Error("Not in browser"));
    if (window.Razorpay) return resolve();
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Failed to load Razorpay"));
    document.body.appendChild(s);
  });
}

function GuestPortal() {
  const { token } = Route.useParams();
  const fetchBooking = useServerFn(getPortalBooking);
  const createOrder = useServerFn(createRazorpayOrder);
  const recordIntent = useServerFn(recordPayAtHotelIntent);
  const confirmPayment = useServerFn(confirmRazorpayPayment);
  const reconcileOrders = useServerFn(reconcilePortalRazorpayOrders);
  const reconciledBookingRef = useRef<string | null>(null);
  const fetchDocs = useServerFn(listPortalDocuments);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<null | "paid" | "pay_at_hotel">(null);

  const q = useQuery({
    queryKey: ["portal-booking", token],
    queryFn: () => fetchBooking({ data: { token } }),
    retry: 2,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 3000),
  });

  const docsQ = useQuery({
    queryKey: ["guest-documents", "portal", token],
    queryFn: () => fetchDocs({ data: { token } }),
    enabled: !!q.data,
  });
  const fetchComplaints = useServerFn(listPortalComplaints);
  const complaintsQ = useQuery({
    queryKey: ["portal-complaints", token],
    queryFn: () => fetchComplaints({ data: { token } }),
    enabled: !!q.data,
  });

  // ---- Profile completion & dynamic branding (compute BEFORE any early return to keep hooks order stable) ----
  const b: any = q.data ?? {};
  useEffect(() => {
    if (!b?.id || !(b.balanceDue > 0) || b.status === "Cancelled") return;
    if (reconciledBookingRef.current === b.id) return;
    reconciledBookingRef.current = b.id;
    reconcileOrders({ data: { token } })
      .then((res) => {
        if (res?.reconciled) {
          q.refetch();
        }
      })
      .catch(() => {});
  }, [b?.id, b?.balanceDue, b?.status, token]);
  const bookingPropertyId: string = b.propertyId || b.property?.id || DEFAULT_PROPERTY_ID;
  const propertyName: string = b.property?.name?.trim() || getPropertyDisplayName(bookingPropertyId);
  const propertyAddress: string = b.property?.address?.trim() || "";
  const phoneFallback = bookingPropertyId === DEFAULT_PROPERTY_ID ? DEFAULT_RECEPTION_PHONE : "";
  const receptionPhoneDisplay: string = b.property?.phone?.trim() || phoneFallback;
  const receptionWaDisplay: string = b.property?.whatsappPhone?.trim() || receptionPhoneDisplay;
  const receptionPhoneTel = formatPhoneForTel(receptionPhoneDisplay, phoneFallback);
  const receptionPhoneWa = formatPhoneForWa(receptionWaDisplay, phoneFallback);

  useEffect(() => {
    if (typeof document === "undefined" || !q.data) return;
    setBrowserTabBranding(bookingPropertyId, propertyName, b.property?.logoUrl);
    const desc = `${propertyName} guest booking, payments, documents and tax invoices.`;
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.setAttribute("content", desc);
  }, [bookingPropertyId, propertyName, b.property?.logoUrl, q.data]);

  const docs = (docsQ.data ?? []) as any[];
  const hasVerifiedDoc = docs.some((d) => !!d.verified_at);
  const hasAnyDoc = docs.some((d) => !!d.front_path);
  const docComplete = hasVerifiedDoc || hasAnyDoc;
  const arrivalHasTime = (() => {
    if (!b.expectedArrivalAt) return false;
    const d = new Date(b.expectedArrivalAt);
    return !(d.getUTCHours() === 0 && d.getUTCMinutes() === 0);
  })();
  const score = useMemo(() => {
    const checks = [
      { label: "Email Address", ok: !!b.email?.trim() },
      { label: "Expected Arrival Time", ok: arrivalHasTime },
      { label: "Guest Documents", ok: docComplete },
    ];
    const pts = checks.filter((c) => c.ok).length;
    return {
      pct: Math.round((pts / checks.length) * 100),
      missing: checks.filter((c) => !c.ok).map((c) => c.label),
    };
  }, [b.email, arrivalHasTime, docComplete]);

  if (q.isLoading) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4 px-4" data-portal-loading>
        <div className="h-14 w-14 rounded-2xl border border-gold/40 bg-card/90 shadow-lg shadow-gold/10 flex items-center justify-center animate-pulse">
          <Loader2 className="h-5 w-5 animate-spin text-gold" />
        </div>
        <span className="startup-rule" />
        <p className="text-[11px] uppercase tracking-[0.28em] text-muted-foreground">Preparing Your Stay</p>
      </div>
    );
  }
  if (q.error) throw q.error instanceof Error ? q.error : new Error(errMsg(q.error, "Booking link not found"));
  if (!q.data) throw new Error("Booking link not found");
  const splashBanner = (
    <PropertyStartupSplash
      propertyId={bookingPropertyId}
      isReady={!q.isLoading && !docsQ.isLoading && !!q.data}
      property={{
        name: propertyName,
        code: b.property?.code ?? getPropertyDomainConfig(bookingPropertyId).code,
        logoUrl: b.property?.logoUrl ?? null,
      }}
    />
  );

  const onChoose = async (choice: PortalPaymentChoice) => {
    setBusy(true);
    try {
      if (choice.kind === "pay_at_hotel") {
        await recordIntent({ data: { token } });
        setDone("pay_at_hotel");
        toast.success("Noted — you can pay at the hotel on check-in.");
        return;
      }
      const amount = choice.kind === "full" ? b.balanceDue : choice.amount;
      const order = await createOrder({ data: { token, amount, intent: choice.kind } });
      await loadRazorpayCheckout();

      // Razorpay's recommended UPI flows: Intent (mobile app pickers) and
      // Dynamic QR (desktop). We intentionally do NOT list "collect" — Razorpay
      // recommends migrating away from UPI Collect, and Checkout will still
      // surface it internally as a last-resort fallback if a device supports
      // neither Intent nor QR. Cards / Netbanking / Wallets remain available.
      const isMobile = typeof navigator !== "undefined" &&
        /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
      const upiFlows = isMobile ? ["intent"] : ["qr"];

      const rzp = new window.Razorpay({
        key: order.keyId,
        order_id: order.orderId,
        amount: order.amount,
        currency: order.currency,
        name: order.propertyName || propertyName,
        description: `Booking ${order.bookingReference}`,
        prefill: { name: order.guestName, contact: order.phone || "" },
        theme: { color: "#D4AF37" },
        // Prefer UPI (Intent on mobile, QR on desktop) but keep every other method visible.
        config: {
          display: {
            blocks: {
              upi_pref: {
                name: "Pay via UPI",
                instruments: [{ method: "upi", flows: upiFlows }],
              },
            },
            sequence: ["block.upi_pref"],
            preferences: { show_default_blocks: true },
          },
        },
        // Retry: allow Razorpay to offer retry within the same order on failure.
        retry: { enabled: true, max_count: 3 },
        // Client handler is a PROVISIONAL success signal. Booking confirmation
        // is finalized only by the verified webhook path.
        handler: async (resp: any) => {
          try {
            await confirmPayment({
              data: {
                token,
                razorpay_order_id: resp.razorpay_order_id,
                razorpay_payment_id: resp.razorpay_payment_id,
                razorpay_signature: resp.razorpay_signature,
              },
            });
            setDone("paid");
            toast.success("Payment received. Thank you!");
          } catch (e: any) {
            console.error("confirmRazorpayPayment failed", e);
            // Do NOT mark as done — the webhook will reconcile if the payment
            // truly succeeded upstream.
            toast.message("Payment submitted. We're confirming with the bank — this may take a moment.");
          } finally {
            q.refetch();
            setBusy(false);
          }
        },
        modal: {
          ondismiss: () => {
            setBusy(false);
            reconcileOrders({ data: { token } })
              .then((res) => {
                if (res?.reconciled) {
                  setDone("paid");
                  toast.success("Payment confirmed. Thank you!");
                  q.refetch();
                }
              })
              .catch(() => {});
          },
          confirm_close: true,
          escape: false,
        },
      });
      rzp.on("payment.failed", (resp: any) => {
        console.warn("Razorpay payment.failed", resp?.error);
        toast.error(resp?.error?.description || "Payment failed. You can retry.");
        setBusy(false);
      });
      rzp.open();
    } catch (e: any) {
      toast.error(errMsg(e, "Could not start payment"));
    } finally { setBusy(false); }
  };



  const isCancelled = b.status === "Cancelled";

  return (
    <>
      {splashBanner}
      <div className="min-h-screen bg-background py-8 px-4 animate-in fade-in slide-in-from-bottom-2 duration-500 motion-reduce:animate-none">
      <div className="max-w-xl mx-auto space-y-4">
        <header className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-3 px-1">
          <div className="min-w-0 flex-1">
            <div className="font-display text-lg text-gold truncate">Welcome to {propertyName}</div>
            {propertyAddress && (
              <div className="text-[11px] text-muted-foreground truncate">{propertyAddress}</div>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {receptionPhoneTel && (
              <a
                href={`tel:${receptionPhoneTel}`}
                aria-label={`Call ${propertyName} reception`}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-gold/40 bg-gold-soft/30 px-3 text-xs font-medium hover:bg-gold-soft/50"
              >
                <Phone className="h-3.5 w-3.5 text-gold" /> Call
              </a>
            )}
            {receptionPhoneWa && (
              <a
                href={`https://wa.me/${receptionPhoneWa}?text=${encodeURIComponent(`Hi ${propertyName}, I have a query regarding booking ${b.reference}`)}`}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`WhatsApp ${propertyName} reception`}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-600 px-3 text-xs font-medium hover:bg-emerald-500/20"
              >
                <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
              </a>
            )}
          </div>
        </header>

        <div className="luxe-card rounded-xl p-5">
          <div className="text-center">
            <div className="text-xs uppercase tracking-wider text-gold mb-1">{propertyName} · Booking · {b.reference}</div>
            <h1 className="font-display text-2xl mb-4">Welcome, {b.guestName}</h1>
            <div className="grid grid-cols-2 gap-3 text-sm justify-items-center mb-1">
              <StayField label="Check-In" date={b.checkIn} time={b.checkInTime} />
              <StayField label="Check-Out" date={b.checkOut} time={b.checkOutTime} />
              <Field label={b.roomType.includes(",") || b.roomType.includes("×") ? "Rooms" : "Room"} value={b.roomType} />
              <Field label="Guests" value={formatGuestParty(b)} />
            </div>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-border/60 bg-background/40 p-2.5 text-center">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Total Booking</div>
              <div className="font-semibold text-sm tabular-nums mt-0.5">{inr(b.payable)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Paid</div>
              <div className="font-semibold text-sm text-emerald-500 tabular-nums mt-0.5">{inr(b.advancePaid)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Balance Due</div>
              <div className={`font-semibold text-sm tabular-nums mt-0.5 ${b.balanceDue > 0 ? "text-amber-400" : "text-emerald-500"}`}>
                {b.balanceDue > 0
                  ? inr(b.balanceDue)
                  : b.balanceDue < 0
                    ? `Guest Credit ${inr(Math.abs(b.balanceDue))}`
                    : "Paid in Full"}
              </div>
            </div>
          </div>

          <PricingBreakdown b={b} />
        </div>

        {isCancelled && (
          <div className="luxe-card rounded-xl p-5 text-center space-y-1">
            <XCircle className="h-8 w-8 text-destructive mx-auto" />
            <h3 className="font-display text-lg">Booking Cancelled</h3>
            <p className="text-xs text-muted-foreground">This booking has been cancelled. For any queries, please contact reception.</p>
          </div>
        )}

        {b.status === "Checked-Out" && (
          <div className="luxe-card rounded-xl p-5 text-center space-y-1">
            <CheckCircle2 className="h-8 w-8 text-emerald-500 mx-auto" />
            <h3 className="font-display text-lg">Stay Completed</h3>
            <p className="text-xs text-muted-foreground">You have checked out from this stay. Thank you for visiting {propertyName}.</p>
          </div>
        )}

        {(() => {
          const refunds = b.refunds as {
            status: "Processed" | "Partially Processed" | "Pending" | "None";
            totalRefunded: number;
            pendingRefundAmount?: number;
            entries: Array<{ amount: number; mode: string; reference: string | null; timestamp: string }>;
          } | undefined;
          const showRefundCard =
            isCancelled ||
            Boolean(refunds && (refunds.entries.length > 0 || refunds.status !== "None")) ||
            Number(b.balanceDue ?? 0) < 0;
          if (!showRefundCard) return null;
          const status = refunds?.status ?? (Number(b.balanceDue ?? 0) < 0 ? "Pending" : "None");
          const entries = refunds?.entries ?? [];
          const pendingRefundAmount = Number(refunds?.pendingRefundAmount ?? 0);
          const badgeClass =
            status === "Processed"
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400"
              : status === "Partially Processed" || status === "Pending"
                ? "border-amber-500/40 bg-amber-500/15 text-amber-400"
                : "border-border bg-secondary text-muted-foreground";
          const statusLabel = status === "None" ? "No refund recorded yet" : status;
          return (
            <div className="luxe-card rounded-xl p-5 space-y-3" data-testid="portal-refund-status">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-base">Refund Status</h3>
                <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${badgeClass}`}>
                  {statusLabel}
                </span>
              </div>
              {entries.length > 0 ? (
                <div className="space-y-2">
                  {entries.map((e, idx) => (
                    <div key={idx} className="rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-foreground">{inr(e.amount)} · {e.mode}</div>
                        {e.reference && (
                          <div className="text-[11px] text-muted-foreground font-mono">Ref: {e.reference}</div>
                        )}
                      </div>
                      {e.timestamp && (
                        <div className="text-[11px] text-muted-foreground">
                          {new Date(e.timestamp).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                        </div>
                      )}
                    </div>
                  ))}
                  {status === "Partially Processed" && (
                    <p className="text-xs text-amber-400">
                      {pendingRefundAmount > 0
                        ? `A remaining refund of ${inr(pendingRefundAmount)} is pending review by our reception team.`
                        : "A remaining refund or credit adjustment is pending review by our reception team."}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {status === "Pending"
                    ? "A refund or credit adjustment is pending review by our reception team."
                    : "No refund has been recorded for this booking."}
                </p>
              )}
            </div>
          );
        })()}

        {/* 2. Profile Completion */}
        {!isCancelled && b.status !== "Checked-Out" && <ProfileCompletion pct={score.pct} missing={score.missing} />}

        {/* 3. Your Details (includes Expected Arrival inside) */}
        {!isCancelled && b.status !== "Checked-Out" && (
          <GuestDetailsForm token={token} initial={b} onSaved={() => q.refetch()} />
        )}

        {/* 3. Complete Your Booking — payment */}
        {!isCancelled && b.status !== "Checked-Out" && (
          <section id="portal-payment" className="space-y-3">
            <h2 className="font-display text-base flex items-center gap-2 px-1">
              <CreditCard className="h-4 w-4 text-gold" /> Complete Your Booking
            </h2>
            {done ? (
              <div className="luxe-card rounded-xl p-6 text-center space-y-2">
                <CheckCircle2 className="h-10 w-10 text-emerald-500 mx-auto" />
                <h3 className="font-display text-lg">
                  {done === "paid" ? "Thank you — payment received" : "We'll see you at check-in"}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {done === "paid" ? "Your booking will reflect the updated balance shortly." : "Please complete your remaining payment when you arrive."}
                </p>
              </div>
            ) : b.balanceDue > 0 ? (
              <PortalPaymentOptions
                totalAmount={b.payable}
                advancePaid={b.advancePaid}
                minPartPayment={b.minPartPayment}
                allowFull={b.allowFullPayment}
                allowPart={b.allowPartPayment}
                allowPayAtHotel={b.allowPayAtHotel}
                defaultPartPercent={b.defaultPartPercent}
                busy={busy}
                onChoose={onChoose}
              />
            ) : b.balanceDue < 0 ? (
              <div className="luxe-card rounded-xl p-5 text-center text-sm text-emerald-600 space-y-1">
                <CheckCircle2 className="h-6 w-6 mx-auto mb-2" />
                <div>No balance due.</div>
                <div className="text-emerald-700 font-medium">
                  Guest Credit: {inr(Math.abs(Number(b.balanceDue || 0)))}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Overpayment on file — our team will assist with a refund or adjustment.
                </div>
              </div>
            ) : (
              <div className="luxe-card rounded-xl p-5 text-center text-sm text-emerald-600">
                <CheckCircle2 className="h-6 w-6 mx-auto mb-2" /> No balance due.
              </div>
            )}
            <p className="text-[10px] text-center text-muted-foreground mt-2">
              Secured by Razorpay · Your payment details never touch our servers.
            </p>
          </section>
        )}

        {/* 1-Tap Google Review Booster (zero open complaints & settled folio) */}
        {(() => {
          const complaintsList = (complaintsQ.data ?? []) as any[];
          const hasOpenComplaints = complaintsList.some(
            (c) => !["Resolved", "Closed", "resolved", "closed"].includes(String(c.status ?? "")),
          );
          const eligible =
            !isCancelled &&
            complaintsQ.isFetched &&
            isReviewBoosterEligible({
              hasOpenComplaints,
              balanceDue: Number(b.balanceDue ?? 0),
              status: b.status,
            });
          const reviewRouting = resolveFeedbackRouting(5, {
            propertyId: bookingPropertyId,
            configuredReviewUrl: (b as any).property?.externalReviewUrl ?? null,
          });
          if (!eligible || reviewRouting.mode !== "google_review" || !reviewRouting.googleReviewUrl) {
            return null;
          }
          return (
            <div className="luxe-card rounded-xl border border-gold/40 bg-gold-soft/20 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <Star className="h-4 w-4 fill-gold text-gold shrink-0" />
                  <span>Enjoying your stay at {propertyName}?</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Your folio is settled — share a quick 1-tap Google Review!
                </p>
              </div>
              <a
                href={reviewRouting.googleReviewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg gold-gradient px-3.5 py-2 text-xs font-semibold text-charcoal shrink-0 hover:opacity-95 transition"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Review on Google
              </a>
            </div>
          );
        })()}

        {/* Post-payment sequence — UAT-041 */}
        {/* 1. Order Food (Website dining link when configured, otherwise WhatsApp room dining request) */}
        {!isCancelled && b.status !== "Checked-Out" && (
          <OrderFoodCard
            token={token}
            bookingReference={b.reference}
            guestName={b.guestName}
            roomNumber={b.roomNumber}
            roomNumbers={(b as any).roomNumbers}
            phone={b.phone}
            propertyId={b.propertyId}
            propertyName={b.property?.name ?? (b as any).propertyName}
            propertyPhone={b.property?.phone ?? (b as any).propertyPhone}
          />
        )}

        {/* 2. Manage Documents */}
        {!isCancelled && b.status !== "Checked-Out" && (
          <DocumentsCard
            token={token}
            count={docs.length}
            verified={hasVerifiedDoc}
            onChanged={() => docsQ.refetch()}
          />
        )}

        {/* 3. Report Complaint */}
        {!isCancelled && <ReportComplaintCard token={token} />}

        {/* 4. Cancel Booking */}
        {!isCancelled && (
          <CancelBookingCard
            token={token}
            bookingReference={b.reference}
            checkIn={b.checkIn}
            advancePaid={b.advancePaid}
            propertyName={propertyName}
            propertyPhone={receptionPhoneDisplay}
            onCancelled={() => q.refetch()}
          />
        )}

        {/* 5. Review / Feedback */}
        {!isCancelled && <ReviewsCard token={token} />}

        {/* 6. Invoice */}
        {!isCancelled && <PortalInvoiceCard token={token} />}

      </div>
    </div>
    </>
  );
}



function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="text-foreground">{value || "—"}</div>
    </div>
  );
}

function StayField({ label, date, time }: { label: string; date: string; time: string }) {
  const formatted = date ? new Date(date + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "";
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="text-foreground">{formatted || "—"}</div>
      <div className="text-[10px] text-muted-foreground mt-0.5">{time}</div>
    </div>
  );
}

function ProfileCompletion({ pct, missing }: { pct: number; missing: string[] }) {
  const glyph = pct >= 100 ? "●" : pct >= 75 ? "◕" : pct >= 50 ? "◑" : pct >= 25 ? "◔" : "○";
  const anchorFor = (label: string) =>
    label === "Email Address" ? "portal-email"
      : label === "Expected Arrival Time" ? "portal-arrival"
      : label === "Guest Documents" ? "portal-documents"
      : null;
  const scrollTo = (label: string) => {
    const id = anchorFor(label); if (!id) return;
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    // Soft focus highlight
    el.classList.add("ring-2", "ring-gold/60", "rounded-md");
    setTimeout(() => el.classList.remove("ring-2", "ring-gold/60", "rounded-md"), 1600);
    if (el instanceof HTMLInputElement || el instanceof HTMLButtonElement) {
      try { el.focus({ preventScroll: true }); } catch { /* noop */ }
    }
  };
  return (
    <div className="luxe-card rounded-xl p-4 space-y-2">
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium">Profile Completion</div>
        <div className="text-sm text-gold font-medium tabular-nums">
          <span className="mr-1.5">{glyph}</span>{pct}% Complete
        </div>
      </div>
      {missing.length > 0 && (
        <div className="text-xs text-muted-foreground space-y-1">
          <div>Missing:</div>
          <ul className="list-disc pl-5 space-y-0.5">
            {missing.map((m) => (
              <li key={m}>
                <button
                  type="button"
                  onClick={() => scrollTo(m)}
                  className="text-foreground hover:text-gold underline-offset-2 hover:underline"
                >
                  {m}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function toIstDateYmd(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function toIstTimeHm(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hh = get("hour") === "24" ? "00" : get("hour");
  return `${hh}:${get("minute")}`;
}

function istLocalToIso(dateYmd: string, timeHm: string): string {
  if (!dateYmd || !timeHm) return "";
  const normalizedTime = timeHm.length === 5 ? `${timeHm}:00` : timeHm;
  const d = new Date(`${dateYmd}T${normalizedTime}+05:30`);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

function GuestDetailsForm({ token, initial, onSaved }: { token: string; initial: any; onSaved: () => void }) {
  const update = useServerFn(updateGuestPortalDetails);
  const [name, setName] = useState(initial.guestName ?? "");
  const [phone, setPhone] = useState(initial.phone ?? "");
  const [email, setEmail] = useState(initial.email ?? "");
  const initialArrivalDate = initial.expectedArrivalAt
    ? toIstDateYmd(initial.expectedArrivalAt)
    : initial.checkIn;
  const initialArrivalTime = initial.expectedArrivalAt
    ? toIstTimeHm(initial.expectedArrivalAt)
    : "";
  const [arrivalDate, setArrivalDate] = useState<string>(initialArrivalDate);
  const [arrivalTime, setArrivalTime] = useState<string>(initialArrivalTime);
  // Expected Departure — same shared source of truth as Expected Arrival (IST).
  const [departureTime, setDepartureTime] = useState<string>(
    initial.expectedDepartureAt
      ? toIstTimeHm(initial.expectedDepartureAt)
      : "",
  );
  const [eName, setEName] = useState(initial.emergencyContactName ?? "");
  const [ePhone, setEPhone] = useState(initial.emergencyContactPhone ?? "");
  const [requests, setRequests] = useState(initial.specialRequests ?? "");
  const [optionalOpen, setOptionalOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(initial.guestName ?? "");
    setPhone(initial.phone ?? "");
    setEmail(initial.email ?? "");
    setArrivalDate(initial.expectedArrivalAt
      ? toIstDateYmd(initial.expectedArrivalAt)
      : initial.checkIn);
    setArrivalTime(initial.expectedArrivalAt
      ? toIstTimeHm(initial.expectedArrivalAt)
      : "");
    setDepartureTime(initial.expectedDepartureAt
      ? toIstTimeHm(initial.expectedDepartureAt)
      : "");
    setEName(initial.emergencyContactName ?? "");
    setEPhone(initial.emergencyContactPhone ?? "");
    setRequests(initial.specialRequests ?? "");
  }, [initial.bookingId]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!name.trim()) return toast.error("Name is required");
    if (!phone.trim() || !validatePhoneNumber(phone)) return toast.error("Please enter a valid phone number for the selected country.");
    if (!arrivalDate) return toast.error("Please provide your expected arrival date.");
    setSaving(true);
    try {
      // Only send an expected arrival when the guest actually gave a time —
      // never fabricate one, or the Early Check-In service would be wiped.
      const arrivalIso = arrivalTime
        ? istLocalToIso(arrivalDate, arrivalTime)
        : "";
      await update({
        data: {
          token,
          guest_name: name.trim(),
          phone: normalizePhoneNumber(phone),
          email: email.trim() || "",
          expected_arrival_at: arrivalIso,
          expected_departure_at: departureTime
            ? istLocalToIso(initial.checkOut, departureTime)
            : "",
          emergency_contact_name: eName.trim(),
          emergency_contact_phone: ePhone.trim() ? normalizePhoneNumber(ePhone) : "",
          special_requests: requests.trim(),
        },
      });
      toast.success("Details saved");
      onSaved();
    } catch (e: any) {
      toast.error(errMsg(e, "Could not save"));
    } finally { setSaving(false); }
  };

  return (
    <div className="luxe-card rounded-xl p-5 space-y-4">
      <h3 className="font-display text-base flex items-center gap-2"><User className="h-4 w-4 text-gold" /> Your Details</h3>

      <div className="grid grid-cols-1 gap-3">
        <Input label="Full Name *" icon={<User className="h-3.5 w-3.5" />} value={name} onChange={setName} />
        <PhoneLabelField label="Mobile Number *" icon={<Phone className="h-3.5 w-3.5" />} value={phone} onChange={setPhone} />
        <Input id="portal-email" label="Email Address" icon={<Mail className="h-3.5 w-3.5" />} value={email} onChange={setEmail} type="email" />
      </div>

      <div id="portal-arrival" className="border-t border-border/40 pt-4 space-y-3 scroll-mt-24">
        <h4 className="text-xs font-medium flex items-center gap-2"><Calendar className="h-3.5 w-3.5 text-gold" /> Expected Arrival</h4>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Date *</span>
            <input type="date" value={arrivalDate} onChange={(e) => setArrivalDate(e.target.value)} required
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Time</span>
            <input type="time" value={arrivalTime} onChange={(e) => setArrivalTime(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
            <span className="block text-[10px] text-muted-foreground mt-1">(Approximate time is sufficient)</span>
          </label>
        </div>
        <div>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">
              Expected Departure Time (optional)
            </span>
            <input type="time" value={departureTime} onChange={(e) => setDepartureTime(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
            <span className="block text-[10px] text-muted-foreground mt-1">
              Standard check-out is 11:00 AM · later departures may attract a late check-out charge
            </span>
          </label>
        </div>
      </div>

      <div className="border-t border-border/40 pt-4">
        <button
          type="button"
          onClick={() => setOptionalOpen((v) => !v)}
          className="flex w-full items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={`h-3.5 w-3.5 transition ${optionalOpen ? "rotate-0" : "-rotate-90"}`} /> Optional
        </button>
        {optionalOpen && (
          <div className="mt-3 space-y-4">
            {/* Alternate mobile numbers — nested inside Optional per user request. */}
            <PortalPhonesSubsection token={token} />
            <div className="space-y-2 border-t border-border/40 pt-4">
              <h4 className="text-xs font-medium flex items-center gap-2"><AlertTriangle className="h-3.5 w-3.5 text-gold" /> Emergency Contact</h4>
              <div className="grid grid-cols-1 gap-2">
                <Input label="Name" value={eName} onChange={setEName} />
                <PhoneLabelField label="Mobile" value={ePhone} onChange={setEPhone} />
              </div>
            </div>
            <div className="space-y-2">
              <h4 className="text-xs font-medium flex items-center gap-2"><MessageSquare className="h-3.5 w-3.5 text-gold" /> Special Request (Optional)</h4>
              <textarea
                value={requests} onChange={(e) => setRequests(e.target.value)}
                rows={3}
                placeholder="e.g. Airport pickup, extra pillows, late arrival, ground-floor room"
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>
        )}
      </div>


      <button
        disabled={saving}
        onClick={save}
        className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal disabled:opacity-50"
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
        Save Details
      </button>
    </div>
  );
}

function Input({ id, label, icon, value, onChange, type = "text" }: {
  id?: string; label: string; icon?: React.ReactNode; value: string; onChange: (v: string) => void; type?: string;
}) {
  return (
    <label className="block scroll-mt-24" htmlFor={id}>
      <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1 flex items-center gap-1.5">{icon}{label}</span>
      <input id={id} type={type} value={value} onChange={(e) => onChange(e.target.value)}
        className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
    </label>
  );
}

function PhoneLabelField({ label, icon, value, onChange }: {
  label: string; icon?: React.ReactNode; value: string; onChange: (v: string) => void;
}) {
  return (
    <label className="block scroll-mt-24">
      <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1 flex items-center gap-1.5">{icon}{label}</span>
      <PhoneField value={value} onChange={onChange} showError />
    </label>
  );
}

// =============================== New cards =================================

function DocumentsCard({ token, count, verified, onChanged }: { token: string; count: number; verified: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div id="portal-documents" className="luxe-card rounded-xl p-5 space-y-3 scroll-mt-24">
      <h3 className="font-display text-base flex items-center gap-2"><FileCheck className="h-4 w-4 text-gold" /> Guest Documents</h3>
      <p className="text-xs text-muted-foreground">
        Upload your ID once and it will be available for this stay and your future bookings.
      </p>
      <div className="text-xs">
        <span className="text-muted-foreground">On file:</span>{" "}
        <span className="text-foreground">{count} document{count === 1 ? "" : "s"}</span>
        {verified && (
          <span className="ml-2 rounded-full border border-success/40 bg-success/10 text-success text-[10px] px-2 py-0.5">Verified</span>
        )}
      </div>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal"
      >
        {count > 0 ? "Manage Documents" : "Upload Documents"}
      </button>
      {open && (
        <GuestDocumentsDialog
          portalToken={token}
          mode="manage"
          open={open}
          onClose={() => { setOpen(false); onChanged(); }}
          source="Guest Portal"
        />
      )}
    </div>
  );
}

function OrderFoodCard({
  token,
  bookingReference,
  guestName,
  roomNumber,
  roomNumbers,
  phone,
  propertyId,
  propertyName,
}: {
  token: string;
  bookingReference?: string;
  guestName?: string;
  roomNumber?: string;
  roomNumbers?: string[];
  phone?: string;
  propertyId?: string | null;
  propertyName?: string | null;
  propertyPhone?: string | null;
}) {
  const cfg = getPropertyDomainConfig(propertyId);
  const hotelLabel = propertyName || cfg.name;
  const fetchOrders = useServerFn(getPortalFoodOrdersFn);
  const ordersQ = useQuery({
    queryKey: ["portal-food-orders", token],
    queryFn: () => fetchOrders({ data: { token } }),
    enabled: !!token,
    refetchInterval: 30_000,
  });

  const normalizedRooms = (roomNumbers ?? []).map((r) => String(r).trim()).filter(Boolean);
  const primaryRoom = (roomNumber || normalizedRooms[0] || "").trim();

  const href = getPublicFoodMenuUrl(propertyId || cfg.id, {
    source: "portal",
    token: token || undefined,
    ref: bookingReference || undefined,
    name: guestName || undefined,
    room: primaryRoom || undefined,
    rooms: normalizedRooms.length > 1 ? normalizedRooms.join(",") : undefined,
    mobile: phone || undefined,
  });

  const orders = (ordersQ.data ?? []) as Array<{
    id: string;
    order_reference: string;
    room_number?: string | null;
    status: string;
    total: number;
    folio_posted_at: string | null;
    created_at: string;
    kots?: Array<{ id: string; kot_reference: string; status: string }>;
    items: Array<{ item_name: string; quantity: number }>;
  }>;

  const kotStatusBadge = (st: string) => {
    switch (st) {
      case "sent_to_kitchen":
        return { label: "Sent to Kitchen", cls: "border-gold/40 bg-gold-soft/40 text-gold" };
      case "preparing":
        return { label: "Preparing", cls: "border-orange-500/40 bg-orange-500/15 text-orange-400" };
      case "ready":
        return { label: "Ready", cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-400" };
      case "delivered":
        return { label: "Delivered", cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400" };
      case "cancelled":
        return { label: "Cancelled", cls: "border-rose-500/40 bg-rose-500/10 text-rose-400" };
      case "paid_direct":
        return { label: "Paid Direct", cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400" };
      default:
        return { label: "Order Received", cls: "border-amber-500/40 bg-amber-500/10 text-amber-300" };
    }
  };

  return (
    <div className="luxe-card rounded-xl p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display text-base flex items-center gap-2">
          <UtensilsCrossed className="h-4 w-4 text-gold" /> Order Food
        </h3>
        {roomNumber && (
          <span className="rounded-full border border-gold/30 bg-gold-soft/40 px-2 py-0.5 text-[10px] font-medium text-gold">
            Room {roomNumber}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Order fresh meals directly to your room at {hotelLabel}.
      </p>
      <a
        href={href}
        className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal"
      >
        Order Room Service <ExternalLink className="h-3.5 w-3.5" />
      </a>

      {orders.length > 0 && (
        <div className="pt-2 border-t border-border/60 space-y-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Recent Room Service Orders
          </div>
          <div className="space-y-1.5">
            {orders.slice(0, 4).map((o) => {
              const badge = kotStatusBadge(o.status);
              const activeKots = (o.kots ?? []).filter((k) => k.status !== "cancelled");
              return (
                <div key={o.id} className="rounded-lg border border-border/70 bg-card/50 px-3 py-2 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium font-mono text-[11px]">
                      {o.order_reference}
                      {o.room_number ? ` · Room ${o.room_number}` : ""}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] ${badge.cls}`}>
                        {badge.label}
                      </span>
                      {o.folio_posted_at && (
                        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-400">
                          On Folio
                        </span>
                      )}
                    </div>
                  </div>
                  {activeKots.length > 1 && (
                    <div className="flex flex-wrap gap-1">
                      {activeKots.map((k) => {
                        const kb = kotStatusBadge(k.status);
                        return (
                          <span key={k.id} className={`rounded-full border px-1.5 py-0.5 text-[9px] ${kb.cls}`}>
                            {k.kot_reference}: {kb.label}
                          </span>
                        );
                      })}
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span className="truncate pr-2">
                      {o.items.length > 0
                        ? o.items.map((it) => `${it.quantity}× ${it.item_name}`).join(", ")
                        : o.status === "cancelled"
                          ? "Order cancelled"
                          : "Items updated"}
                    </span>
                    <span className="font-medium text-foreground shrink-0">{inr(o.total)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

const COMPLAINT_CATEGORIES = [
  "Room Cleanliness",
  "AC / Electrical",
  "Plumbing",
  "WiFi / TV",
  "Food Quality",
  "Staff Service",
  "Noise",
  "Other",
];

function ReportComplaintCard({ token }: { token: string }) {
  const submit = useServerFn(submitPortalComplaint);
  const fetchList = useServerFn(listPortalComplaints);
  const listQ = useQuery({
    queryKey: ["portal-complaints", token],
    queryFn: () => fetchList({ data: { token } }),
  });
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState(COMPLAINT_CATEGORIES[0]);
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const list = listQ.data ?? [];
  const openCount = list.filter((c) => c.status !== "Resolved" && c.status !== "Closed").length;

  const onSubmit = async () => {
    if (description.trim().length < 3) return toast.error("Please describe the issue (at least 3 characters)");
    setSubmitting(true);
    try {
      await submit({ data: { token, category, description: description.trim() } });
      toast.success("Complaint submitted. Our team will respond shortly.");
      setOpen(false);
      setDescription("");
      listQ.refetch();
    } catch (e: any) {
      toast.error(errMsg(e, "Could not submit complaint"));
    } finally { setSubmitting(false); }
  };

  const statusBadge = (s: string) => {
    const isResolved = s === "Resolved" || s === "Closed";
    const isProgress = s === "In Progress";
    const cls = isResolved
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600"
      : isProgress
      ? "border-gold/40 bg-gold-soft/40 text-foreground"
      : "border-destructive/40 bg-destructive/10 text-destructive";
    return <span className={`rounded-full border text-[10px] px-2 py-0.5 ${cls}`}>{s}</span>;
  };

  return (
    <div className="luxe-card rounded-xl p-5 space-y-3">
      <h3 className="font-display text-base flex items-center gap-2">
        <MessageCircleWarning className="h-4 w-4 text-gold" /> Report Complaint
      </h3>

      {list.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs text-muted-foreground">
            {openCount > 0 ? `Open Complaints (${openCount})` : `Past Complaints (${list.length})`}
          </div>
          <ul className="space-y-2">
            {list.map((c) => (
              <li key={c.id} className="rounded-md border border-border/60 bg-input/40 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-medium truncate">{c.category}</div>
                  {statusBadge(c.status)}
                </div>
                {c.description && (
                  <div className="text-xs text-muted-foreground mt-1 line-clamp-2">{c.description}</div>
                )}
                <div className="text-[10px] text-muted-foreground mt-1">
                  {new Date(c.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                  {c.complaint_number ? ` · ${c.complaint_number}` : ""}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!open ? (
        <>
          {list.length === 0 && (
            <p className="text-xs text-muted-foreground">
              Raise a complaint or request assistance. Our team will follow up promptly.
            </p>
          )}
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-gold/40 bg-gold-soft/40 px-4 py-2.5 text-sm font-medium hover:bg-gold-soft/60"
          >
            {list.length > 0 ? "Report Another Complaint" : "Report a Complaint"}
          </button>
        </>
      ) : (
        <div className="space-y-3">
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Category</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
            >
              {COMPLAINT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Describe the issue</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
              placeholder="Please describe what happened"
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => { setOpen(false); setDescription(""); }}
              className="flex-1 rounded-md border border-border bg-card px-3 py-2 text-sm"
            >Cancel</button>
            <button
              type="button"
              disabled={submitting}
              onClick={onSubmit}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-3 py-2 text-sm font-medium text-charcoal disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Submit
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ReviewsCard({ token }: { token: string }) {
  const submit = useServerFn(submitPortalReview);
  const [rating, setRating] = useState<number>(0);
  const [whatWent, setWhatWent] = useState("");
  const [additional, setAdditional] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<null | "external" | "feedback">(null);

  const onPick = async (r: number) => {
    setRating(r);
    if (r >= 4) {
      // Submit immediately and redirect
      setSubmitting(true);
      try {
        const res = await submit({ data: { token, rating: r } });
        setSubmitted("external");
        if ((res as any)?.externalReviewUrl) {
          window.open((res as any).externalReviewUrl, "_blank", "noopener,noreferrer");
        }
      } catch (e: any) {
        toast.error(errMsg(e, "Could not record rating"));
      } finally { setSubmitting(false); }
    }
  };

  const onSubmitFeedback = async () => {
    if (rating < 1) return;
    setSubmitting(true);
    try {
      await submit({
        data: {
          token, rating,
          feedback_what_went_wrong: whatWent.trim(),
          feedback_additional_comments: additional.trim(),
        },
      });
      setSubmitted("feedback");
    } catch (e: any) {
      toast.error(errMsg(e, "Could not submit feedback"));
    } finally { setSubmitting(false); }
  };

  if (submitted === "external") {
    return (
      <div className="luxe-card rounded-xl p-5 text-center space-y-1">
        <CheckCircle2 className="h-6 w-6 mx-auto text-emerald-500" />
        <div className="text-sm">Thank you for your rating!</div>
        <div className="text-xs text-muted-foreground">A new tab opened so you can share your review publicly.</div>
      </div>
    );
  }
  if (submitted === "feedback") {
    return (
      <div className="luxe-card rounded-xl p-5 text-center space-y-1">
        <CheckCircle2 className="h-6 w-6 mx-auto text-emerald-500" />
        <div className="text-sm">Thank you for your feedback.</div>
        <div className="text-xs text-muted-foreground">We take your concerns seriously and our team may contact you to help resolve the issue.</div>
      </div>
    );
  }

  return (
    <div className="luxe-card rounded-xl p-5 space-y-3">
      <h3 className="font-display text-base flex items-center gap-2"><Star className="h-4 w-4 text-gold" /> Reviews & Feedback</h3>
      <p className="text-xs text-muted-foreground">How was your stay?</p>
      <div className="flex items-center justify-center gap-1.5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            disabled={submitting}
            onClick={() => onPick(n)}
            className="p-1"
            aria-label={`${n} star${n === 1 ? "" : "s"}`}
          >
            <Star className={`h-7 w-7 ${rating >= n ? "fill-gold text-gold" : "text-muted-foreground"}`} />
          </button>
        ))}
      </div>
      {rating > 0 && rating <= 3 && (
        <div className="space-y-3 border-t border-border/40 pt-3">
          <p className="text-xs text-muted-foreground">We're sorry your stay didn't meet expectations. Please tell us more so we can do better.</p>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">What went wrong?</span>
            <textarea
              value={whatWent}
              onChange={(e) => setWhatWent(e.target.value)}
              rows={3}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Additional comments</span>
            <textarea
              value={additional}
              onChange={(e) => setAdditional(e.target.value)}
              rows={3}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
            />
          </label>
          <button
            type="button"
            disabled={submitting}
            onClick={onSubmitFeedback}
            className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Submit Feedback
          </button>
        </div>
      )}
    </div>
  );
}

function CancelBookingCard({ bookingReference, checkIn, advancePaid, propertyName, propertyPhone }: {
  token: string; bookingReference?: string; checkIn: string; advancePaid: number; propertyName: string; propertyPhone: string; onCancelled: () => void;
}) {
  // 24h cutoff vs check-in (14:00 IST)
  const checkInIso = `${checkIn}T14:00:00+05:30`;
  const within24h = (new Date(checkInIso).getTime() - 24 * 60 * 60 * 1000) < Date.now();
  const hasPaid = Number(advancePaid || 0) > 0;
  const eligible = !hasPaid && !within24h;

  // Cancellation is processed by Reception / Owner so rooms, deposits, and invoices
  // stay reconciled cleanly (prevents dead self-cancel errors — GU-C1).
  const refTxt = bookingReference ? ` ${bookingReference}` : "";
  const hotelLabel = propertyName || getPropertyDisplayName(null);
  const phoneDisplay = propertyPhone || DEFAULT_RECEPTION_PHONE;
  const phoneTel = formatPhoneForTel(phoneDisplay);
  const phoneWa = formatPhoneForWa(phoneDisplay);
  const waMsg = `Hi ${hotelLabel}, I would like to cancel my booking${refTxt}`;
  const waHref = `https://wa.me/${phoneWa}?text=${encodeURIComponent(waMsg)}`;
  return (
    <div className="luxe-card rounded-xl p-5 space-y-3">
      <h3 className="font-display text-base flex items-center gap-2"><XCircle className="h-4 w-4 text-gold" /> Cancel Booking</h3>
      <p className="text-xs text-muted-foreground">
        {eligible
          ? "Free cancellation is available up to 24 hours before check-in. Message or call reception to cancel your booking right away."
          : "Please contact reception to cancel or modify your booking."}
      </p>
      <div className="flex items-center gap-2 text-sm">
        <Phone className="h-3.5 w-3.5 text-gold" />
        <span className="tabular-nums">{phoneDisplay}</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <a
          href={waHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 px-3 py-2 text-sm font-medium hover:bg-emerald-500/20"
        >
          <MessageCircle className="h-4 w-4" /> WhatsApp Us
        </a>
        <a
          href={`tel:${phoneTel}`}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-gold/40 bg-gold-soft/40 px-3 py-2 text-sm font-medium hover:bg-gold-soft/60"
        >
          <Phone className="h-4 w-4" /> Call Reception
        </a>
      </div>
    </div>
  );
}

// ============================ Pricing helpers =============================

/**
 * Consolidated Pricing Breakdown — single expandable card showing the full
 * guest bill in one place. Replaces the earlier split of PricingBreakdown +
 * ChargesBreakdown. Reads the same numbers the shared Pricing Engine
 * (src/lib/pricing.ts) computes on the Booking / Quote surfaces so the guest
 * portal always agrees with the operator view.
 */
function PricingBreakdown({ b }: { b: any }) {
  const [open, setOpen] = useState(false);
  const taxRate = Number(b.taxRate || 0);
  const taxPct = taxRate > 0 ? Math.round(taxRate * 100) : null;
  const taxes = Number(b.taxes || 0);
  const balance = Number(b.balanceDue || 0);
  const extras: { label: string; value: number }[] = Array.isArray(b.additionalLineItems) ? b.additionalLineItems : [];
  const charges: any[] = Array.isArray(b.charges) ? b.charges : [];
  const chargesTotal = Number(b.chargesTotal || 0);
  const chargesTaxableTotal = Number(b.chargesTaxableTotal ?? chargesTotal);
  const chargeTaxesTotal = Number(b.chargeTaxesTotal ?? 0);
  const foodChargesTax = charges
    .filter((c) => c.sacCode === "996331" || String(c.category || "").toLowerCase() === "food")
    .reduce((s, c) => s + Number(c.taxAmount || 0), 0);
  const stayTaxable = Number(b.subtotal || 0);
  const grandTaxable = stayTaxable + chargesTaxableTotal;
  return (
    <div className="mt-4 border-t border-border/40 pt-3">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between text-xs font-medium text-gold hover:text-gold/80">
        <span className="inline-flex items-center gap-1.5">
          <ChevronDown className={`h-3.5 w-3.5 transition ${open ? "rotate-180" : ""}`} /> View Detailed Breakdown
        </span>
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <div className="mt-3 space-y-3 text-xs">
          <div className="space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Stay Charges</div>
            <Row label="Room Charges" value={inr(b.roomCharges || 0)} />
            {extras.map((x) => (
              <Row key={x.label} label={x.label} value={inr(x.value)} />
            ))}
            {extras.length === 0 && Number(b.additionalStay || 0) > 0 && (
              <Row label="Additional Stay Charges" value={inr(b.additionalStay)} />
            )}
          </div>

          {charges.length > 0 && (
            <div className="space-y-1 border-t border-border/40 pt-2">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">In-house Charges</div>
              {charges.map((c) => (
                <Row
                  key={c.id}
                  label={`${c.category}${c.description ? ` — ${c.description}` : ""}${c.quantity > 1 ? ` × ${c.quantity}` : ""}`}
                  value={inr(c.amount)}
                />
              ))}
              <Row label="In-house Charges Subtotal" value={inr(chargesTotal)} />
            </div>
          )}

          <div className="space-y-1 border-t border-border/40 pt-2">
            {Number(b.discount || 0) > 0 && <Row label={`Discount${b.discountPercent ? ` (${b.discountPercent}%)` : ""}`} value={`-${inr(b.discount)}`} tone="success" />}
            <Row label="Taxable Amount" value={inr(grandTaxable)} />
            <Row label={`Stay Tax${taxPct ? ` (${taxPct}%)` : ""}${b.taxesIncluded ? " · included" : ""}`} value={inr(taxes)} />
            {foodChargesTax > 0 && (
              <Row
                label={`Food Service GST (5% · SAC 996331: CGST 2.5% ₹${(foodChargesTax / 2).toFixed(0)} + SGST 2.5% ₹${(foodChargesTax / 2).toFixed(0)})`}
                value={inr(foodChargesTax)}
              />
            )}
            {chargeTaxesTotal > foodChargesTax && (
              <Row label="Other Charges GST" value={inr(chargeTaxesTotal - foodChargesTax)} />
            )}
            <Row label="Total Booking Amount" value={inr(b.payable)} strong />
          </div>

          <div className="space-y-1 border-t border-border/40 pt-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Payments</div>
            <Row label="Amount Paid" value={inr(b.advancePaid)} />
            <Row
              label={balance < 0 ? "Guest Credit" : "Balance Payable"}
              value={inr(Math.abs(balance))}
              strong
              tone={balance > 0 ? "warning" : "success"}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: "warning" | "success" }) {
  const toneCls = tone === "warning" ? "text-warning" : tone === "success" ? "text-emerald-600" : "";
  return (
    <div className={`flex justify-between ${strong ? "font-medium" : "text-muted-foreground"}`}>
      <span>{label}</span>
      <span className={`tabular-nums ${toneCls}`}>{value}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// UAT-033 — Alternate Mobile Numbers (Guest Portal)
// ---------------------------------------------------------------------------
function PortalPhonesSubsection({ token }: { token: string }) {
  const list = useServerFn(listPortalPhones);
  const add = useServerFn(addPortalPhone);
  const del = useServerFn(deletePortalPhone);
  const phonesQ = useQuery({
    queryKey: ["portal-phones", token],
    queryFn: () => list({ data: { token } }),
    retry: false,
  });
  const [phone, setPhone] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = (phonesQ.data ?? []) as any[];

  const submit = async () => {
    if (!phone.trim() || !validatePhoneNumber(phone)) return toast.error("Please enter a valid phone number for the selected country.");
    setBusy(true);
    try {
      await add({ data: { token, phone: normalizePhoneNumber(phone), label: label.trim() || undefined } });
      toast.success("Number added");
      setPhone(""); setLabel("");
      phonesQ.refetch();
    } catch (e: any) { toast.error(errMsg(e, "Could not add number")); }
    finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    if (!confirm("Remove this number from your profile?")) return;
    try {
      await del({ data: { token, phone_id: id } });
      toast.success("Number removed");
      phonesQ.refetch();
    } catch (e: any) { toast.error(errMsg(e, "Could not remove")); }
  };

  return (
    <div className="space-y-3">
      <h4 className="text-xs font-medium flex items-center gap-2"><Phone className="h-3.5 w-3.5 text-gold" /> Alternate Mobile Numbers <span className="text-muted-foreground font-normal">(Optional)</span></h4>
      <p className="text-[11px] text-muted-foreground">
        Your primary number is managed by reception. Add alternate numbers below — any of them can be used to reach you.
      </p>
      {phonesQ.isLoading ? (
        <div className="flex justify-center py-2"><Loader2 className="h-4 w-4 animate-spin text-gold" /></div>
      ) : rows.length === 0 ? (
        <div className="text-xs text-muted-foreground">No numbers on file yet.</div>
      ) : (
        <div className="space-y-1.5">
          {rows.map((r) => (
            <div key={r.id} className="flex items-center gap-2 py-2 px-3 rounded-md bg-secondary/40 text-sm">
              <span className="font-mono">{r.phone}</span>
              <span className="text-[10px] text-muted-foreground">{r.label || (r.is_primary ? "Primary" : "Alternate")}</span>
              {r.is_primary ? (
                <span className="ml-auto inline-flex items-center rounded-sm border border-gold/50 bg-gold-soft px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-gold-dark">Primary</span>
              ) : (
                <button
                  onClick={() => remove(r.id)}
                  className="ml-auto p-1 text-muted-foreground hover:text-destructive"
                  title="Remove"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-border/40">
        <PhoneField value={phone} onChange={setPhone} className="flex-1" placeholder="Mobile number" />
        <input value={label} onChange={(e) => setLabel(e.target.value)}
          placeholder="Label (e.g. Work)"
          className="sm:w-40 bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
        <button onClick={submit} disabled={busy || !phone.trim()}
          className="inline-flex items-center justify-center gap-1.5 rounded-md gold-gradient px-3 py-2 text-xs font-medium text-charcoal disabled:opacity-50">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Add
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// UAT-035 — Invoice download. Reuses the same InvoiceDialog + PDF pipeline
// as Reception (window.print + print-scoped CSS). Only difference: the
// data is fetched via a public server function scoped by token.
// ---------------------------------------------------------------------------
function PortalInvoiceCard({ token }: { token: string }) {
  const fetchInvoice = useServerFn(getPortalInvoice);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<any | null>(null);
  const [loading, setLoading] = useState(false);

  const openInvoice = async () => {
    setLoading(true);
    try {
      const d = await fetchInvoice({ data: { token } });
      setData(d);
      setOpen(true);
    } catch (e: any) { toast.error(errMsg(e, "Could not load invoice")); }
    finally { setLoading(false); }
  };

  return (
    <div className="luxe-card rounded-xl p-5 space-y-3">
      <h3 className="font-display text-base flex items-center gap-2"><FileText className="h-4 w-4 text-gold" /> Invoice</h3>
      <p className="text-[11px] text-muted-foreground">
        Download a copy of your invoice. Before checkout you'll see a Proforma; after checkout it becomes the final GST invoice — identical to what reception issues.
      </p>
      <button onClick={openInvoice} disabled={loading}
        className="w-full inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal disabled:opacity-60">
        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
        View / Download Invoice
      </button>
      {open && data && (
        <InvoiceDialog
          booking={data.booking}
          items={data.items}
          payments={data.payments}
          charges={data.charges}
          presentation={{
            branding: data.branding,
            billing: data.billing,
            invoicePrefix: data.invoicePrefix,
            bookingPrefix: data.bookingPrefix,
            roomLabels: data.roomLabels,
            checkInTime: data.checkInTime,
            checkOutTime: data.checkOutTime,
            portalToken: token,
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

