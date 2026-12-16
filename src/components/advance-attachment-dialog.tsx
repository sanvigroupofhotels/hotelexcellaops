import { useEffect, useRef, useState } from "react";
import { Loader2, Paperclip, ShieldCheck } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { PaymentOcrPicker, type ExtractedPayment } from "@/components/payment-ocr-picker";

export interface AdvanceAttachmentPayload {
  ocr_image_path: string;
  ocr_extracted_text: string;
  ocr_data: ExtractedPayment;
  ocr_amount_unverified: boolean;
  ocr_payee_unverified: boolean;
  ocr_extracted_payee: string | null;
  utr: string | null;
  paid_to: string | null;
}

export interface AdvanceAttachmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  amount: number;
  paymentMode: string;
  bookingId?: string;
  isSuperAdmin: boolean;
  isSubmitting?: boolean;
  onSaveWithAttachment: (attachment: AdvanceAttachmentPayload) => void | Promise<void>;
  onProceedWithoutAttachment?: () => void | Promise<void>;
  onContinueWithoutPayment?: () => void | Promise<void>;
}

export function AdvanceAttachmentDialog({
  open,
  onOpenChange,
  amount,
  paymentMode,
  bookingId,
  isSuperAdmin,
  isSubmitting = false,
  onSaveWithAttachment,
  onProceedWithoutAttachment,
  onContinueWithoutPayment,
}: AdvanceAttachmentDialogProps) {
  const pickerContainerRef = useRef<HTMLDivElement>(null);
  const [extractedResult, setExtractedResult] = useState<{
    extracted: ExtractedPayment;
    raw_text: string;
    image_path: string;
  } | null>(null);

  useEffect(() => {
    if (!open) setExtractedResult(null);
  }, [open]);

  const triggerFilePicker = () => {
    const fileInput = pickerContainerRef.current?.querySelector<HTMLInputElement>('input[type="file"]');
    fileInput?.click();
  };

  const handleConfirmWithAttachment = () => {
    if (!extractedResult) return;
    const { extracted, raw_text, image_path } = extractedResult;
    const ocrPayee = extracted.merchant_name?.trim() || null;
    const amountUnverified =
      extracted.amount_confidence === "low" ||
      (typeof extracted.amount === "number" && Math.abs(extracted.amount - amount) > 1);
    onSaveWithAttachment({
      ocr_image_path: image_path,
      ocr_extracted_text: raw_text,
      ocr_data: extracted,
      ocr_amount_unverified: amountUnverified,
      ocr_payee_unverified: false,
      ocr_extracted_payee: ocrPayee,
      utr: extracted.txn_id?.trim() || null,
      paid_to: ocrPayee,
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !isSubmitting && onOpenChange(next)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Attach Payment Screenshot</DialogTitle>
          <DialogDescription>
            Advance of <span className="font-semibold text-foreground">₹{amount.toLocaleString("en-IN")}</span> via{" "}
            <span className="font-semibold text-foreground">{paymentMode || "UPI"}</span> requires a payment receipt screenshot.
          </DialogDescription>
        </DialogHeader>

        <div ref={pickerContainerRef} className="space-y-3 py-1">
          <PaymentOcrPicker
            bookingId={bookingId}
            required={true}
            onExtracted={(res) => setExtractedResult(res)}
            onCleared={() => setExtractedResult(null)}
          />

          {extractedResult && (
            <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>
                Screenshot attached{extractedResult.extracted.txn_id ? ` · UTR ${extractedResult.extracted.txn_id}` : ""}. Ready to save.
              </span>
            </div>
          )}
        </div>

        <DialogFooter className="flex-col sm:flex-row sm:justify-end gap-2">
          {extractedResult ? (
            <Button
              type="button"
              disabled={isSubmitting}
              onClick={handleConfirmWithAttachment}
              className="gold-gradient text-charcoal font-medium"
            >
              {isSubmitting && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
              Save with Attachment
            </Button>
          ) : (
            <>
              <Button
                type="button"
                disabled={isSubmitting}
                onClick={triggerFilePicker}
                className="gold-gradient text-charcoal font-medium"
              >
                <Paperclip className="h-4 w-4 mr-1.5" />
                Add Attachment
              </Button>
              {isSuperAdmin ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => void onProceedWithoutAttachment?.()}
                >
                  {isSubmitting && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
                  Proceed without Attachment
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => void onContinueWithoutPayment?.()}
                >
                  {isSubmitting && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
                  Continue without Payment (₹0 Advance)
                </Button>
              )}
            </>
          )}
          <Button
            type="button"
            variant="ghost"
            disabled={isSubmitting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
