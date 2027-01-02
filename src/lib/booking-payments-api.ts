import type { Db } from "@/lib/db";
import { supabase } from "@/integrations/supabase/client";
import { logActivity } from "@/lib/activity-log";
import { hasAdministratorAccess } from "@/lib/access-policy";
import { compressUploadImage } from "@/lib/compress-upload-image";
import { isPaymentModePermittedForUser } from "@/lib/payment-mode-policy";
import {
  assertSubmittedAmountMatchesVerifiedOcr,
  isSuperAdminPaymentEmail,
  verifyPaymentPayee,
  type ValidatedPaymentOcrResult,
} from "@/lib/payment-ocr-validation";
import type { MasterDataRow } from "@/lib/master-data-api";


export const PAYMENT_MODES = ["Cash", "UPI", "Bank Transfer", "Card", "Hotelzify", "OTA"] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number] | string;

export function isCashPaymentMode(mode?: string | null): boolean {
  return (mode ?? "").trim().toLowerCase() === "cash";
}

export function isSuperAdminPaymentExempt(email?: string | null, role?: string | null): boolean {
  return isSuperAdminPaymentEmail(email, role);
}

export function assertPaymentScreenshotAllowed(opts: {
  email?: string | null;
  role?: string | null;
  ocrImagePath?: string | null;
  isRefund?: boolean;
  paymentMode?: string | null;
}): void {
  if (opts.isRefund) return;
  if (isCashPaymentMode(opts.paymentMode)) return;
  if (isSuperAdminPaymentExempt(opts.email, opts.role)) return;
  if (!opts.ocrImagePath?.trim()) {
    throw new Error("Payment screenshot / receipt is mandatory for non-super-admin staff.");
  }
}

export interface BookingPaymentRow {
  id: string;
  user_id: string;
  booking_id: string;
  customer_id: string | null;
  amount: number;
  payment_mode: PaymentMode;
  collected_by: string;
  occurred_at: string;
  notes: string | null;
  utr: string | null;
  paid_to: string | null;
  is_refund?: boolean;
  refund_reason?: string | null;
  ocr_image_path?: string | null;
  ocr_extracted_text?: string | null;
  ocr_data?: any;
  ocr_corrections?: any;
  ocr_amount_unverified?: boolean;
  ocr_payee_unverified?: boolean;
  ocr_extracted_payee?: string | null;
  ocr_verified_at?: string | null;
  ocr_flag_cleared_at?: string | null;
  ocr_flag_cleared_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BookingPaymentInput {
  booking_id: string;
  customer_id?: string | null;
  property_id?: string | null;
  amount: number;
  payment_mode: PaymentMode;
  collected_by: string;
  occurred_at?: string;
  notes?: string | null;
  utr?: string | null;
  paid_to?: string | null;
  is_refund?: boolean;
  refund_reason?: string | null;
  ocr_image_path?: string | null;
  ocr_extracted_text?: string | null;
  ocr_data?: any;
  ocr_corrections?: any;
  ocr_amount_unverified?: boolean;
  ocr_payee_unverified?: boolean;
  ocr_extracted_payee?: string | null;
  ocr_verified_at?: string | null;
  skip_screenshot_check?: boolean;
}

export async function listBookingPayments(booking_id: string, client: Db = supabase) {
  const { data, error } = await client
    .from("booking_payments" as any)
    .select("*")
    .eq("booking_id", booking_id)
    .order("occurred_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as unknown as BookingPaymentRow[];
}

export async function createBookingPayment(input: BookingPaymentInput) {
  if (!(input.amount > 0)) throw new Error("Amount must be greater than zero");
  if (!input.payment_mode) throw new Error("Payment mode is required");
  if (!input.collected_by?.trim()) throw new Error("Collected by is required");
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  let resolvedUserRoles: string[] = [];
  let primaryUserRole: string | null = null;
  try {
    const { data: roleRows } = await supabase.from("user_roles").select("role").eq("user_id", user.id);
    resolvedUserRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => String(r.role ?? ""));
    primaryUserRole = resolvedUserRoles.find((r) => r.trim().toLowerCase() === "admin") ?? resolvedUserRoles[0] ?? null;
  } catch {
    resolvedUserRoles = [];
  }

  if (!input.skip_screenshot_check) {
    assertPaymentScreenshotAllowed({
      email: user.email,
      role: primaryUserRole,
      ocrImagePath: input.ocr_image_path,
      isRefund: input.is_refund,
      paymentMode: input.payment_mode,
    });
  }
  assertSubmittedAmountMatchesVerifiedOcr({
    amount: input.amount,
    email: user.email,
    role: primaryUserRole,
    isRefund: input.is_refund,
    ocrData: (input.ocr_data as Partial<ValidatedPaymentOcrResult> | null | undefined) ?? null,
  });
  const isSuperAdminCaller =
    resolvedUserRoles.some((r) => r.trim().toLowerCase() === "super_admin") ||
    isSuperAdminPaymentEmail(user.email, null);
  if (!input.is_refund && !isSuperAdminCaller) {
    const { data: modeRows } = await supabase
      .from("master_data" as any)
      .select("label,value,active,allowed_roles,allowed_user_emails")
      .eq("category", "payment_method");
    const permitted = isPaymentModePermittedForUser({
      mode: input.payment_mode,
      rows: (modeRows ?? []) as unknown as MasterDataRow[],
      fallbackModes: PAYMENT_MODES,
      userEmail: user.email ?? null,
      userRoles: resolvedUserRoles,
    });
    if (!permitted) {
      throw new Error(`Payment mode "${input.payment_mode}" is not permitted for your role.`);
    }
  }
  const ocrData = input.ocr_data as Partial<ValidatedPaymentOcrResult> | undefined;
  const computedOcrAmountUnverified =
    input.ocr_amount_unverified !== undefined
      ? Boolean(input.ocr_amount_unverified)
      : Boolean(ocrData && ocrData.amount_confidence !== "high");
  const computedExtractedPayee =
    input.ocr_extracted_payee?.trim() ||
    (ocrData?.merchant_name ? String(ocrData.merchant_name).trim() : null) ||
    null;
  const computedOcrPayeeUnverified =
    input.ocr_payee_unverified !== undefined
      ? Boolean(input.ocr_payee_unverified)
      : Boolean(
          ocrData?.is_valid_payment === true &&
            (ocrData.payee_match === false ||
              (ocrData.payee_match === undefined &&
                !verifyPaymentPayee(ocrData.merchant_name, { propertyId: input.property_id ?? null }).isMatch)),
        );
  const computedOcrVerifiedAt =
    input.ocr_verified_at !== undefined
      ? input.ocr_verified_at
      : ocrData?.is_valid_payment === true
        ? new Date().toISOString()
        : null;

  const row: any = {
    booking_id: input.booking_id,
    customer_id: input.customer_id ?? null,
    amount: input.amount,
    payment_mode: input.payment_mode,
    collected_by: input.collected_by.trim(),
    occurred_at: input.occurred_at ?? new Date().toISOString(),
    notes: input.notes ?? null,
    utr: input.utr?.trim() || null,
    paid_to: input.paid_to?.trim() || null,
    is_refund: input.is_refund ?? false,
    refund_reason: input.refund_reason ?? null,
    ocr_image_path: input.ocr_image_path?.trim() || null,
    ...(input.ocr_extracted_text !== undefined ? { ocr_extracted_text: input.ocr_extracted_text } : {}),
    ...(input.ocr_data !== undefined ? { ocr_data: input.ocr_data } : {}),
    ...(input.ocr_corrections !== undefined ? { ocr_corrections: input.ocr_corrections } : {}),
    ...(input.ocr_data !== undefined || input.ocr_amount_unverified !== undefined
      ? { ocr_amount_unverified: computedOcrAmountUnverified }
      : {}),
    ...(input.ocr_data !== undefined || input.ocr_payee_unverified !== undefined
      ? { ocr_payee_unverified: computedOcrPayeeUnverified }
      : {}),
    ...(computedExtractedPayee !== null || input.ocr_extracted_payee !== undefined
      ? { ocr_extracted_payee: computedExtractedPayee }
      : {}),
    ...(computedOcrVerifiedAt !== null || input.ocr_verified_at !== undefined
      ? { ocr_verified_at: computedOcrVerifiedAt }
      : {}),
    user_id: user.id,
  };
  const { data, error } = await supabase.from("booking_payments" as any).insert(row).select().single();
  if (error) throw error;
  const created = data as unknown as BookingPaymentRow;
  void logActivity({
    page: "Payments",
    action: created.is_refund ? "payment_refunded" : "payment_recorded",
    entity_type: "booking_payment",
    entity_id: created.id,
    entity_reference: input.payment_mode,
    summary: `${created.is_refund ? "Refund" : "Payment"} · ₹${created.amount} · ${created.payment_mode} · by ${created.collected_by}`,
    after: {
      booking_id: created.booking_id,
      amount: created.amount,
      payment_mode: created.payment_mode,
      collected_by: created.collected_by,
      is_refund: !!created.is_refund,
      refund_reason: created.refund_reason ?? null,
    },
    metadata: { booking_id: created.booking_id },
    source: "manual",
  });
  void import("@/lib/booking-activities-api").then(async ({ logBookingActivity }) => {
    await logBookingActivity({
      booking_id: created.booking_id,
      action: created.is_refund ? "payment_refunded" : "payment_added",
      notes: `₹${created.amount} · ${created.payment_mode}${created.utr ? ` · Ref ${created.utr}` : ""} · by ${created.collected_by}`,
      metadata: { payment_id: created.id, amount: created.amount, payment_mode: created.payment_mode, utr: created.utr ?? null },
    });
    if (created.ocr_payee_unverified) {
      await logBookingActivity({
        booking_id: created.booking_id,
        action: "payment_advisory",
        notes: `Advisory: Payment payee '${created.ocr_extracted_payee || "Unknown"}' does not match hotel account.`,
        metadata: { payment_id: created.id, extracted_payee: created.ocr_extracted_payee ?? null },
      });
    }
  }).catch(() => {});
  void (async () => {
    try {
      let propertyId: string | null = input.property_id ?? null;
      let bookingReference: string | null = null;
      const { data: bookingMeta } = await supabase
        .from("bookings" as any)
        .select("property_id, booking_reference")
        .eq("id", created.booking_id)
        .maybeSingle();
      if (bookingMeta) {
        propertyId = propertyId ?? (bookingMeta as any).property_id ?? null;
        bookingReference = (bookingMeta as any).booking_reference ?? null;
      }
      const { emitPaymentReceived, emitUnverifiedPaymentAlert } = await import("@/lib/notification-engine");
      await emitPaymentReceived({
        payment_id: created.id,
        booking_id: created.booking_id,
        booking_reference: bookingReference,
        amount: created.amount,
        payment_mode: String(created.payment_mode),
        collected_by: created.collected_by,
        is_refund: !!created.is_refund,
        property_id: propertyId,
      });
      if (Number(created.amount) > 0) {
        const { enqueuePmsBookingConversion } = await import("@/lib/conversion-events.functions");
        await enqueuePmsBookingConversion({
          data: created.is_refund
            ? {
                booking_id: created.booking_id,
                kind: "refund",
                refunded_amount_inr: Number(created.amount),
                refund_reference: String(created.id),
              }
            : {
                booking_id: created.booking_id,
                kind: "purchase",
              },
        }).catch(() => {});
      }

      const isFlagged = Boolean(created.ocr_amount_unverified || created.ocr_payee_unverified);
      if (isFlagged && !isSuperAdminPaymentEmail(user.email, primaryUserRole)) {
        let superAdminUserId: string | null = null;
        try {
          const { data: superProfile } = await supabase
            .from("profiles" as any)
            .select("id")
            .ilike("email", "shobhan.india@gmail.com")
            .maybeSingle();
          superAdminUserId = (superProfile as any)?.id ?? null;
        } catch {
          // best-effort recipient resolution
        }
        await emitUnverifiedPaymentAlert({
          payment_id: created.id,
          booking_id: created.booking_id,
          booking_reference: bookingReference,
          amount: created.amount,
          payment_mode: String(created.payment_mode),
          collected_by: created.collected_by,
          ocr_amount_unverified: !!created.ocr_amount_unverified,
          ocr_payee_unverified: !!created.ocr_payee_unverified,
          ocr_extracted_payee: created.ocr_extracted_payee ?? null,
          property_id: propertyId,
          target_user_id: superAdminUserId,
        });
      }
    } catch { /* non-blocking */ }
  })();
  return created;
}

export function validateManualPaymentPatch(params: {
  amount: number;
  paymentMode: string;
  collectedBy: string;
  isRefund: boolean;
  ocrImagePath?: string | null;
  ocrData?: Partial<ValidatedPaymentOcrResult> | null;
  userEmail?: string | null;
  primaryUserRole: string | null;
  resolvedUserRoles: string[];
  modeRows: MasterDataRow[];
}) {
  if (!Number.isFinite(params.amount) || !(params.amount > 0)) {
    throw new Error("Amount must be greater than zero");
  }
  if (!params.paymentMode) throw new Error("Payment mode is required");
  if (!params.collectedBy?.trim()) throw new Error("Collected by is required");

  assertPaymentScreenshotAllowed({
    email: params.userEmail,
    role: params.primaryUserRole,
    ocrImagePath: params.ocrImagePath,
    isRefund: params.isRefund,
    paymentMode: params.paymentMode,
  });
  assertSubmittedAmountMatchesVerifiedOcr({
    amount: params.amount,
    email: params.userEmail,
    role: params.primaryUserRole,
    isRefund: params.isRefund,
    ocrData: params.ocrData ?? null,
  });
  const isSuperAdminCaller =
    params.resolvedUserRoles.some((r) => r.trim().toLowerCase() === "super_admin") ||
    isSuperAdminPaymentEmail(params.userEmail, null);
  if (!params.isRefund && !isSuperAdminCaller) {
    const permitted = isPaymentModePermittedForUser({
      mode: params.paymentMode,
      rows: params.modeRows,
      fallbackModes: PAYMENT_MODES,
      userEmail: params.userEmail ?? null,
      userRoles: params.resolvedUserRoles,
    });
    if (!permitted) {
      throw new Error(`Payment mode "${params.paymentMode}" is not permitted for your role.`);
    }
  }
}

export async function updateBookingPayment(id: string, patch: Partial<BookingPaymentInput>) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const { data: existingRow, error: fetchErr } = await supabase
    .from("booking_payments" as any)
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (fetchErr || !existingRow) throw new Error("Payment record not found");
  const existing = existingRow as unknown as BookingPaymentRow;

  const [{ data: roleRows }, { data: modeRows }] = await Promise.all([
    supabase.from("user_roles").select("role").eq("user_id", user.id),
    supabase.from("master_data" as any).select("label,value,active,allowed_roles,allowed_user_emails").eq("category", "payment_method"),
  ]);
  const resolvedUserRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => String(r.role ?? ""));
  if (!hasAdministratorAccess(resolvedUserRoles)) {
    throw new Error("Forbidden: Only Admin or Owner can edit payments.");
  }
  const primaryUserRole =
    resolvedUserRoles.find((r) => r.trim().toLowerCase() === "admin") ?? resolvedUserRoles[0] ?? null;

  const effectiveAmount = patch.amount !== undefined ? Number(patch.amount) : Number(existing.amount);
  const effectiveMode = patch.payment_mode !== undefined ? patch.payment_mode : existing.payment_mode;
  const effectiveCollectedBy = patch.collected_by !== undefined ? patch.collected_by : existing.collected_by;
  const effectiveIsRefund = Boolean(existing.is_refund);
  const effectiveOcrPath =
    patch.ocr_image_path !== undefined ? patch.ocr_image_path : existing.ocr_image_path;
  const effectiveOcrData =
    (patch.ocr_data !== undefined ? patch.ocr_data : existing.ocr_data) as Partial<ValidatedPaymentOcrResult> | null | undefined;

  validateManualPaymentPatch({
    amount: effectiveAmount,
    paymentMode: effectiveMode,
    collectedBy: effectiveCollectedBy,
    isRefund: effectiveIsRefund,
    ocrImagePath: effectiveOcrPath,
    ocrData: effectiveOcrData,
    userEmail: user.email,
    primaryUserRole,
    resolvedUserRoles,
    modeRows: (modeRows ?? []) as unknown as MasterDataRow[],
  });

  const { skip_screenshot_check: _skip, property_id: _propId, is_refund: _isRefund, ...safePatch } = patch as any;
  const row: any = { ...safePatch };
  if (patch.occurred_at) row.occurred_at = patch.occurred_at;
  if (patch.utr !== undefined) row.utr = patch.utr?.trim() || null;
  if (patch.paid_to !== undefined) row.paid_to = patch.paid_to?.trim() || null;
  const { data, error } = await supabase
    .from("booking_payments" as any).update(row).eq("id", id).select().single();
  if (error) throw error;
  const updated = data as unknown as BookingPaymentRow;
  void logActivity({
    page: "Payments",
    action: "payment_updated",
    entity_type: "booking_payment",
    entity_id: updated.id,
    entity_reference: updated.payment_mode,
    summary: `Updated payment · ₹${updated.amount} · ${updated.payment_mode}`,
    before: { amount: existing.amount, payment_mode: existing.payment_mode },
    after: { amount: updated.amount, payment_mode: updated.payment_mode },
    metadata: { booking_id: updated.booking_id },
    source: "manual",
  });
  try {
    const { logBookingActivity } = await import("@/lib/booking-activities-api");
    await logBookingActivity({
      booking_id: updated.booking_id,
      action: "payment_updated",
      notes: `Updated payment · ₹${existing.amount} (${existing.payment_mode}) → ₹${updated.amount} (${updated.payment_mode})`,
      metadata: {
        payment_id: updated.id,
        before: { amount: existing.amount, payment_mode: existing.payment_mode },
        after: { amount: updated.amount, payment_mode: updated.payment_mode },
      },
    });
  } catch { /* non-blocking */ }
  return updated;
}

export async function deleteBookingPayment(id: string) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const { data: roleRows, error: roleErr } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", user.id);
  if (roleErr) throw roleErr;
  const resolvedUserRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => String(r.role ?? ""));
  if (!hasAdministratorAccess(resolvedUserRoles)) {
    throw new Error("Forbidden: Only Admin or Owner can delete payments.");
  }

  const { data: existingRow, error: fetchErr } = await supabase
    .from("booking_payments" as any)
    .select("id,booking_id,amount,payment_mode,utr,collected_by,is_refund")
    .eq("id", id)
    .maybeSingle();
  if (fetchErr) throw fetchErr;
  if (!existingRow) throw new Error("Payment record not found");
  const existing = existingRow as unknown as BookingPaymentRow;

  const { error } = await supabase.from("booking_payments" as any).delete().eq("id", id);
  if (error) throw error;

  void logActivity({
    page: "Payments",
    action: "payment_deleted",
    entity_type: "booking_payment",
    entity_id: existing.id,
    entity_reference: existing.payment_mode,
    summary: `Deleted ${existing.is_refund ? "refund" : "payment"} · ₹${existing.amount} · ${existing.payment_mode}`,
    before: { amount: existing.amount, payment_mode: existing.payment_mode, utr: existing.utr ?? null },
    metadata: { booking_id: existing.booking_id },
    source: "manual",
  });
  try {
    const { logBookingActivity } = await import("@/lib/booking-activities-api");
    await logBookingActivity({
      booking_id: existing.booking_id,
      action: "payment_deleted",
      notes: `Deleted ${existing.is_refund ? "refund" : "payment"} · ₹${existing.amount} · ${existing.payment_mode}${existing.utr ? ` · Ref ${existing.utr}` : ""}`,
      metadata: { payment_id: existing.id, amount: existing.amount, payment_mode: existing.payment_mode },
    });
  } catch { /* non-blocking */ }
}

// ============= Payment attachments (OCR screenshots) =============

export const PAYMENT_SCREENSHOTS_BUCKET = "payment-screenshots";

export async function signedAttachmentUrl(path: string | null | undefined, expiresInSeconds = 300): Promise<string | null> {
  if (!path) return null;
  const { data, error } = await supabase.storage
    .from(PAYMENT_SCREENSHOTS_BUCKET)
    .createSignedUrl(path, expiresInSeconds);
  if (error) return null;
  return data?.signedUrl ?? null;
}

/** Replace the attachment on an existing payment. Pass `null` file to clear. */
export async function replacePaymentAttachment(paymentId: string, bookingId: string, file: File | null): Promise<void> {
  // Fetch existing row to remove the old file (best effort).
  const { data: existing } = await supabase
    .from("booking_payments" as any)
    .select("ocr_image_path")
    .eq("id", paymentId)
    .maybeSingle();
  const oldPath = (existing as any)?.ocr_image_path as string | null | undefined;

  let newPath: string | null = null;
  if (file) {
    file = await compressUploadImage(file);
    const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || "jpg").toLowerCase();
    newPath = `${bookingId || "_orphan"}/${crypto.randomUUID()}.${ext}`;
    const up = await supabase.storage
      .from(PAYMENT_SCREENSHOTS_BUCKET)
      .upload(newPath, file, { cacheControl: "3600", upsert: false, contentType: file.type || "image/jpeg" });
    if (up.error) throw up.error;
  }

  const { error } = await supabase
    .from("booking_payments" as any)
    .update({ ocr_image_path: newPath } as any)
    .eq("id", paymentId);
  if (error) throw error;

  if (oldPath) {
    // Fire and forget — storage cleanup
    void supabase.storage.from(PAYMENT_SCREENSHOTS_BUCKET).remove([oldPath]);
  }
}
