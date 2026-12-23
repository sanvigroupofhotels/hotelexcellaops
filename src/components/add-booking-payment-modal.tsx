import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  createBookingPayment, updateBookingPayment, replacePaymentAttachment,
  signedAttachmentUrl, isSuperAdminPaymentExempt, isCashPaymentMode, type BookingPaymentRow,
} from "@/lib/booking-payments-api";
import { verifyPaymentPayee } from "@/lib/payment-ocr-validation";
import { useActivePropertyId } from "@/context/property-context";
import { useAuth } from "@/lib/auth";
import { useCurrentStaff } from "@/hooks/use-current-staff";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import { toast } from "sonner";
import { NumField } from "@/components/num-field";
import { PaymentOcrPicker, type ExtractedPayment } from "@/components/payment-ocr-picker";
import { Paperclip, Eye, Upload, Trash2, Loader2, Lock, AlertTriangle } from "lucide-react";

export function resolveDefaultCollectionPaymentMode(
  paymentModes: ReadonlyArray<string>,
): string {
  const upi =
    paymentModes.find((m) => /^upi$/i.test(m.trim())) ??
    paymentModes.find((m) => /upi/i.test(m));
  return upi ?? paymentModes[0] ?? "";
}

/**
 * Shared "Add / Edit Payment" modal used by the booking detail page and the
 * House View popup. Pass `payment` to edit an existing row, omit to add a new one.
 *
 * UAT-028: payment mode dropdown reads exclusively from `usePaymentModes()`
 * (Master Data → Finance → Payment Modes labels) so admin edits reflect
 * consistently across every surface with zero drift.
 */
export function AddBookingPaymentModal({
  bookingId, customerId, maxAmount, payment, onClose, onSaved,
}: {
  bookingId: string;
  customerId: string | null;
  maxAmount: number;
  payment?: BookingPaymentRow | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const qc = useQueryClient();
  const isEdit = !!payment;
  const { user: authCtxUser } = useAuth();
  const { data: fetchedUser } = useQuery({
    queryKey: ["auth-user-payment-guard"],
    queryFn: async () => (await supabase.auth.getUser()).data.user ?? null,
    staleTime: 60_000,
  });
  const activeUser = fetchedUser ?? authCtxUser;
  const isSuperAdmin = isSuperAdminPaymentExempt(activeUser?.email);
  const activePropertyId = useActivePropertyId();
  const currentStaff = useCurrentStaff();
  const { modes: paymentModes, isLoading: paymentModesLoading } = usePaymentModes({ purpose: "collection" });

  const [amount, setAmount] = useState<number>(payment ? Number(payment.amount) : Math.max(0, maxAmount));
  const [mode, setMode] = useState<string>(payment?.payment_mode ?? "");
  const isLegacyModeReadOnly = Boolean(
    isEdit &&
      payment?.payment_mode &&
      !paymentModesLoading &&
      !paymentModes.includes(payment.payment_mode),
  );
  useEffect(() => {
    if (!isEdit && paymentModes.length > 0 && !paymentModes.includes(mode)) {
      setMode(resolveDefaultCollectionPaymentMode(paymentModes));
    }
  }, [isEdit, paymentModes, mode]);
  const [collectedBy, setCollectedBy] = useState<string>(
    payment?.collected_by ?? currentStaff.name ?? activeUser?.email ?? "",
  );
  useEffect(() => {
    if (!isEdit && !collectedBy) {
      const resolved = currentStaff.name || activeUser?.email || "";
      if (resolved) setCollectedBy(resolved);
    }
  }, [isEdit, collectedBy, currentStaff.name, activeUser?.email]);
  const [occurredAt, setOccurredAt] = useState<string>(() => {
    const d = payment ? new Date(payment.occurred_at) : new Date();
    const tz = d.getTimezoneOffset();
    return new Date(d.getTime() - tz * 60000).toISOString().slice(0, 16);
  });
  const [notes, setNotes] = useState(payment?.notes ?? "");
  const [utr, setUtr] = useState<string>(payment?.utr ?? "");
  const [paidTo, setPaidTo] = useState<string>(payment?.paid_to ?? "");

  // OCR audit fields (only set in Add mode when staff used Upload/Capture).
  const [ocrImagePath, setOcrImagePath] = useState<string | null>(null);
  const [ocrRawText, setOcrRawText] = useState<string | null>(null);
  const [ocrOriginal, setOcrOriginal] = useState<ExtractedPayment | null>(null);

  // Edit mode: show existing attachment + replace/delete
  const [attachmentPath, setAttachmentPath] = useState<string | null>(payment?.ocr_image_path ?? null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);

  const isCashMode = isCashPaymentMode(mode);
  const requiresScreenshot = !isEdit && !isSuperAdmin && !isCashMode;
  const isHighConfidenceAmountLocked =
    !isEdit &&
    !isSuperAdmin &&
    !!ocrImagePath &&
    ocrOriginal?.is_valid_payment !== false &&
    ocrOriginal?.amount_confidence === "high" &&
    typeof ocrOriginal?.amount === "number" &&
    ocrOriginal.amount > 0;
  const isAmountUnverified =
    !isEdit &&
    !!ocrImagePath &&
    !!ocrOriginal &&
    ocrOriginal.amount_confidence !== "high";
  const payeeVerification =
    !isEdit && !!ocrImagePath && ocrOriginal?.is_valid_payment === true
      ? verifyPaymentPayee(ocrOriginal.merchant_name, { propertyId: activePropertyId })
      : null;
  const isPayeeUnverified = Boolean(payeeVerification && !payeeVerification.isMatch);

  const handleClearedOcr = () => {
    setOcrImagePath(null);
    setOcrRawText(null);
    setOcrOriginal(null);
    if (!isEdit && paymentModes.includes("Cash")) {
      setMode("Cash");
    }
  };

  const handleExtracted = (r: { extracted: ExtractedPayment; raw_text: string; image_path: string }) => {
    setOcrImagePath(r.image_path);
    setOcrRawText(r.raw_text);
    setOcrOriginal(r.extracted);

    const x = r.extracted ?? {};
    if (typeof x.amount === "number" && x.amount > 0) setAmount(x.amount);
    if (x.app) {
      const upiModes = paymentModes.filter((m) => /upi|phonepe|gpay|paytm|bharat/i.test(m));
      const match = paymentModes.find((m) => m.toLowerCase() === x.app!.toLowerCase())
        ?? upiModes[0]
        ?? paymentModes.find((m) => /upi/i.test(m))
        ?? mode;
      setMode(match);
    }
    if (x.date && x.time) {
      const iso = `${x.date}T${x.time.length === 5 ? x.time : x.time.slice(0,5)}`;
      setOccurredAt(iso);
    }
    if (x.txn_id) setUtr(x.txn_id);
    if (x.merchant_name) setPaidTo(x.merchant_name);

    const noteBits: string[] = [];
    if (x.payer_name) noteBits.push(`Payer: ${x.payer_name}`);
    if (noteBits.length) {
      setNotes((prev) => [prev, noteBits.join(" · ")].filter(Boolean).join("\n"));
    }
  };

  const buildPatchExtras = () => {
    if (!ocrImagePath) return {};
    const corrections: Record<string, { ocr: any; saved: any }> = {};
    if (ocrOriginal) {
      const candidates: Array<[string, any, any]> = [
        ["amount", ocrOriginal.amount, amount],
        ["app", ocrOriginal.app, mode],
        ["txn_id", ocrOriginal.txn_id, utr],
        ["merchant_name", ocrOriginal.merchant_name, paidTo],
      ];
      for (const [k, a, b] of candidates) {
        if (a !== undefined && a !== null && String(a) !== String(b)) corrections[k] = { ocr: a, saved: b };
      }
    }
    return {
      ocr_image_path: ocrImagePath,
      ocr_extracted_text: ocrRawText,
      ocr_data: ocrOriginal as any,
      ocr_corrections: Object.keys(corrections).length ? corrections : null,
      ocr_amount_unverified: isAmountUnverified,
      ocr_payee_unverified: isPayeeUnverified,
      ocr_extracted_payee: payeeVerification?.normalizedMerchant || ocrOriginal?.merchant_name || null,
      ocr_verified_at: ocrOriginal?.is_valid_payment === true ? new Date().toISOString() : null,
    };
  };

  const save = useMutation({
    mutationFn: async () => {
      const effectiveCollector = collectedBy || currentStaff.name || activeUser?.email || "Signed-in user";
      if (isEdit) {
        return updateBookingPayment(payment!.id, {
          amount, payment_mode: mode, collected_by: effectiveCollector,
          occurred_at: new Date(occurredAt).toISOString(),
          notes: notes || null, utr: utr || null, paid_to: paidTo || null,
        });
      }
      if (!isEdit && requiresScreenshot && !ocrImagePath) {
        toast.error("Please upload the payment screenshot before saving.");
        throw new Error("Payment screenshot / receipt is mandatory to record this payment.");
      }
      const extras = buildPatchExtras();
      const row = await createBookingPayment({
        booking_id: bookingId, customer_id: customerId,
        amount, payment_mode: mode, collected_by: effectiveCollector,
        occurred_at: new Date(occurredAt).toISOString(),
        notes: notes || null, utr: utr || null, paid_to: paidTo || null,
        ocr_image_path: ocrImagePath,
        ocr_extracted_text: (extras as any).ocr_extracted_text,
        ocr_data: (extras as any).ocr_data,
        ocr_corrections: (extras as any).ocr_corrections,
        ocr_amount_unverified: (extras as any).ocr_amount_unverified,
        ocr_payee_unverified: (extras as any).ocr_payee_unverified,
        ocr_extracted_payee: (extras as any).ocr_extracted_payee,
        ocr_verified_at: (extras as any).ocr_verified_at,
      });
      return row;
    },
    onSuccess: async () => {
      toast.success(isEdit ? "Payment updated" : "Payment added");
      // UAT-034: route through the shared booking totals engine so
      // Balance Due / Advance Paid / Total Payable reconcile immediately.
      const { refreshAfterBookingMutation } = await import("@/lib/booking-pricing-sync");
      await refreshAfterBookingMutation(qc, bookingId);
      qc.invalidateQueries({ queryKey: ["booking-payment-activities", bookingId] });
      qc.invalidateQueries({ queryKey: ["cash"] });
      qc.invalidateQueries({ queryKey: ["cash-tx-home"] });
      onSaved?.(); onClose();
    },
    onError: (e: any) => toast.error(e.message),
  });

  const onAttachmentFile = async (file: File | null) => {
    if (!isEdit || !payment) return;
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast.error("Please choose an image"); return; }
    setAttachmentBusy(true);
    try {
      await replacePaymentAttachment(payment.id, bookingId, file);
      // Fetch new path
      const { data } = await supabase.from("booking_payments" as any).select("ocr_image_path").eq("id", payment.id).maybeSingle();
      setAttachmentPath((data as any)?.ocr_image_path ?? null);
      qc.invalidateQueries({ queryKey: ["booking-payments", bookingId] });
      qc.invalidateQueries({ queryKey: ["all-booking-payments"] });
      toast.success("Attachment updated");
    } catch (e: any) { toast.error(e?.message ?? "Could not replace attachment"); }
    finally { setAttachmentBusy(false); }
  };

  const onAttachmentDelete = async () => {
    if (!isEdit || !payment) return;
    if (!confirm("Remove this attachment?")) return;
    setAttachmentBusy(true);
    try {
      await replacePaymentAttachment(payment.id, bookingId, null);
      setAttachmentPath(null);
      qc.invalidateQueries({ queryKey: ["booking-payments", bookingId] });
      qc.invalidateQueries({ queryKey: ["all-booking-payments"] });
      toast.success("Attachment removed");
    } catch (e: any) { toast.error(e?.message ?? "Could not remove attachment"); }
    finally { setAttachmentBusy(false); }
  };

  const onAttachmentView = async () => {
    if (!attachmentPath) return;
    const url = await signedAttachmentUrl(attachmentPath, 300);
    if (url) window.open(url, "_blank");
    else toast.error("Could not open attachment");
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-display text-xl">{isEdit ? "Edit Payment" : "Add Payment"}</h3>

        {!isEdit && (
          <div className="space-y-1.5">
            <PaymentOcrPicker
              bookingId={bookingId}
              required={requiresScreenshot}
              onFileSelected={() => {
                const upi = paymentModes.find((m) => /^upi$/i.test(m)) ?? paymentModes.find((m) => /upi/i.test(m)) ?? "UPI";
                setMode(upi);
              }}
              onExtracted={handleExtracted}
              onCleared={handleClearedOcr}
            />
            {requiresScreenshot && !ocrImagePath ? (
              <p className="text-[11px] font-medium text-amber-400">
                Payment screenshot / receipt is mandatory to record this payment.
              </p>
            ) : !isSuperAdmin && isCashMode && !ocrImagePath ? (
              <p className="text-[11px] text-muted-foreground">
                Cash payment mode — screenshot upload is optional.
              </p>
            ) : isSuperAdmin && !ocrImagePath ? (
              <p className="text-[11px] text-muted-foreground">
                Super Admin exemption active — screenshot optional.
              </p>
            ) : null}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 text-sm">
          <div className="col-span-2 sm:col-span-1 space-y-1">
            <NumField
              label="Amount *"
              value={amount}
              min={0}
              decimal
              onChange={setAmount}
              prefix="₹"
              disabled={isHighConfidenceAmountLocked}
            />
            {isHighConfidenceAmountLocked && (
              <p className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
                <Lock className="h-3 w-3 shrink-0" />
                <span>
                  Amount locked to verified receipt (₹{ocrOriginal!.amount}). Upload a matching screenshot to change.
                </span>
              </p>
            )}
            {isAmountUnverified && (
              <p className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>
                  Amount unverified by AI — please double-check. This payment will be flagged for audit review.
                </span>
              </p>
            )}
            {isPayeeUnverified && (
              <p className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>
                  Advisory: Payment payee &lsquo;{payeeVerification?.normalizedMerchant || "Unknown"}&rsquo; does not match hotel account. Flagged for Super Admin audit.
                </span>
              </p>
            )}
          </div>
          <label className="block">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Mode *</span>
            <select value={mode} onChange={(e) => setMode(e.target.value)}
              disabled={paymentModesLoading && !isEdit}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm disabled:opacity-60">
              {isLegacyModeReadOnly && payment?.payment_mode && (
                <option value={payment.payment_mode} disabled>
                  {payment.payment_mode} (read-only)
                </option>
              )}
              {paymentModes.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            {isLegacyModeReadOnly && (
              <p className="mt-1 text-[10px] text-muted-foreground">
                Existing mode is read-only for your role; you can keep it or switch to a permitted mode.
              </p>
            )}
          </label>
          <label className="block">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">UTR / Txn Ref</span>
            <input value={utr} onChange={(e) => setUtr(e.target.value)} placeholder="e.g. 5123…"
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm font-mono" />
          </label>
          <label className="block">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Paid To</span>
            <input value={paidTo} onChange={(e) => setPaidTo(e.target.value)} placeholder="Merchant / payee"
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
          </label>
          <label className="col-span-2 block">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Collected By</span>
            <div className="w-full bg-input/40 border border-border rounded-md px-3 py-2 text-sm text-muted-foreground">
              {collectedBy || <span className="italic">Signed-in user</span>}
            </div>
          </label>
          <label className="col-span-2 block">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Date &amp; Time</span>
            <input type="datetime-local" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
          </label>
          <label className="col-span-2 block">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Notes</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
          </label>
        </div>

        {isEdit && (
          <div className="rounded-md border border-border bg-card/40 p-3 space-y-2">
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-muted-foreground">
              <Paperclip className="h-3.5 w-3.5 text-gold" /> Payment Attachment
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              {attachmentPath ? (
                <button onClick={onAttachmentView} type="button"
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-2 text-xs hover:border-gold/40">
                  <Eye className="h-3.5 w-3.5" /> View
                </button>
              ) : (
                <span className="text-[11px] text-muted-foreground italic">No attachment on this payment.</span>
              )}
              <label className={`inline-flex items-center gap-1.5 cursor-pointer rounded-md border border-border bg-card px-3 py-2 text-xs hover:border-gold/40 ${attachmentBusy ? "opacity-50 pointer-events-none" : ""}`}>
                <Upload className="h-3.5 w-3.5" /> {attachmentPath ? "Replace" : "Attach"}
                <input type="file" accept="image/*" className="hidden"
                  onChange={(e) => onAttachmentFile(e.target.files?.[0] ?? null)} />
              </label>
              {attachmentPath && (
                <button onClick={onAttachmentDelete} type="button" disabled={attachmentBusy}
                  className="inline-flex items-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive hover:bg-destructive/20">
                  <Trash2 className="h-3.5 w-3.5" /> Remove
                </button>
              )}
              {attachmentBusy && <Loader2 className="h-4 w-4 animate-spin text-gold" />}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="rounded-md border border-border bg-card px-3 py-2 text-xs">Cancel</button>
          <button onClick={() => save.mutate()} disabled={save.isPending || !(amount > 0) || (requiresScreenshot && !ocrImagePath)}
            className="rounded-md gold-gradient px-4 py-2 text-xs font-medium text-charcoal disabled:opacity-50">
            {save.isPending ? "Saving…" : isEdit ? "Save Changes" : "Save Payment"}
          </button>
        </div>
      </div>
    </div>
  );
}
