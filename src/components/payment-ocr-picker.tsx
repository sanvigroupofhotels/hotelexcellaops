import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { Camera, Upload, Loader2, Sparkles, X, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { extractPaymentDetails } from "@/lib/payment-ocr.functions";
import { compressUploadImage } from "@/lib/compress-upload-image";
import {
  INVALID_PAYMENT_ATTACHMENT_ERROR,
  type PaymentAmountConfidence,
} from "@/lib/payment-ocr-validation";

export const PAYMENT_SCREENSHOTS_BUCKET = "payment-screenshots";

export interface ExtractedPayment {
  is_valid_payment?: boolean;
  rejection_reason?: string;
  amount?: number;
  amount_confidence?: PaymentAmountConfidence;
  txn_id?: string;
  date?: string;
  time?: string;
  app?: string;
  payer_name?: string;
  merchant_name?: string;
  raw_text?: string;
}

interface Props {
  /** Optional booking id used as folder prefix (otherwise "_orphan"). */
  bookingId?: string;
  required?: boolean;
  onExtracted: (result: {
    extracted: ExtractedPayment;
    raw_text: string;
    image_path: string;
  }) => void;
  onCleared?: () => void;
  onFileSelected?: () => void;
}

/**
 * Three-way picker:
 *  - Manual Entry      → allowed for Cash & Super Admin
 *  - Upload Screenshot → file picker, image only
 *  - Capture Photo     → device camera
 *
 * After upload/capture we ship the image to payment-screenshots bucket and
 * call the AI verification & OCR server function. Invalid / non-payment images
 * are rejected immediately, deleted from storage, and block submission.
 */
export function PaymentOcrPicker({ bookingId, required = false, onExtracted, onCleared, onFileSelected }: Props) {
  const extractFn = useServerFn(extractPaymentDetails);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ name: string; url: string; storagePath: string } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const cleanupRejectedUpload = async (storagePath: string | null, localUrl?: string | null) => {
    if (localUrl) URL.revokeObjectURL(localUrl);
    setPreview(null);
    onCleared?.();
    if (storagePath) {
      await supabase.storage.from(PAYMENT_SCREENSHOTS_BUCKET).remove([storagePath]).catch(() => {});
    }
  };

  const handleFile = async (file: File | null, inputEl?: HTMLInputElement | null) => {
    if (!file) return;
    setErrorBanner(null);
    if (!file.type.startsWith("image/")) {
      toast.error("Please choose an image file");
      if (inputEl) inputEl.value = "";
      return;
    }

    onFileSelected?.();
    setBusy(true);
    let uploadedPath: string | null = null;
    let localUrl: string | null = null;
    try {
      file = await compressUploadImage(file);
      const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || "jpg").toLowerCase();
      const path = `${bookingId ?? "_orphan"}/${crypto.randomUUID()}.${ext}`;
      const up = await supabase.storage
        .from(PAYMENT_SCREENSHOTS_BUCKET)
        .upload(path, file, { cacheControl: "3600", upsert: false, contentType: file.type || "image/jpeg" });
      if (up.error) throw up.error;
      uploadedPath = path;

      localUrl = URL.createObjectURL(file);
      setPreview({ name: file.name, url: localUrl, storagePath: path });

      const result = (await extractFn({ data: { imagePath: path } })) as {
        extracted?: ExtractedPayment;
        raw_text?: string;
        image_path?: string;
      };

      if (!result?.extracted || result.extracted.is_valid_payment === false) {
        throw new Error(INVALID_PAYMENT_ATTACHMENT_ERROR);
      }

      onExtracted({
        extracted: result.extracted,
        raw_text: result.raw_text ?? "",
        image_path: result.image_path ?? path,
      });
      toast.success("Payment screenshot verified — review before saving");
    } catch (e: any) {
      await cleanupRejectedUpload(uploadedPath, localUrl);
      const msg = e?.message || INVALID_PAYMENT_ATTACHMENT_ERROR;
      setErrorBanner(msg);
      toast.error(msg);
    } finally {
      if (inputEl) inputEl.value = "";
      setBusy(false);
    }
  };

  return (
    <div className="rounded-md border border-border bg-card/40 p-3 space-y-2">
      <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-muted-foreground">
        <Sparkles className="h-3.5 w-3.5 text-gold" />{" "}
        {required ? "Verify from payment screenshot *" : "Pre-fill from screenshot (optional)"}
      </div>
      <div className="flex flex-wrap gap-2">
        <label className={`inline-flex items-center gap-1.5 cursor-pointer rounded-md border border-border bg-card px-3 py-2 text-xs hover:border-gold/40 ${busy ? "opacity-50 pointer-events-none" : ""}`}>
          <Upload className="h-3.5 w-3.5" /> Upload Screenshot
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => handleFile(e.target.files?.[0] ?? null, e.target)}
          />
        </label>
        <label className={`inline-flex items-center gap-1.5 cursor-pointer rounded-md border border-border bg-card px-3 py-2 text-xs hover:border-gold/40 ${busy ? "opacity-50 pointer-events-none" : ""}`}>
          <Camera className="h-3.5 w-3.5" /> Capture Photo
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => handleFile(e.target.files?.[0] ?? null, e.target)}
          />
        </label>
        {busy && (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Verifying screenshot…
          </span>
        )}
      </div>
      {errorBanner && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive/50 bg-destructive/10 px-2.5 py-2 text-[11px] font-medium text-destructive"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>{errorBanner}</span>
        </div>
      )}
      {preview && (
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <img src={preview.url} alt="screenshot" className="h-10 w-10 object-cover rounded border border-border" />
          <span className="truncate flex-1">{preview.name}</span>
          <button
            type="button"
            onClick={() => void cleanupRejectedUpload(preview.storagePath, preview.url)}
            className="p-1 rounded hover:bg-accent"
            aria-label="Clear preview"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      <p className="text-[10px] text-muted-foreground">
        AI verifies PhonePe, GPay, Paytm, UPI, Card slips &amp; Bank debit confirmations before saving.
      </p>
    </div>
  );
}
