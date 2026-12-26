/**
 * Employee Self-Service (/my-hr) & Universal Attendance Kiosk server functions.
 *
 * Strictly verifies `context.userId` against `staff.auth_user_id` for self-service
 * mutations (bank details, Face ID, KYC documents, leaves, slips) so every internal
 * role (`owner`, `admin`, `fo_staff`, `housekeeping`, in-house `kitchen`) can use /my-hr
 * safely despite legacy front-desk storage/table policies.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { DEFAULT_HR_SETTINGS, type HrSettings } from "@/lib/app-settings-api";
import { evaluatePunchAgainstShift } from "@/lib/payroll-engine";
import { assertStaffKioskGeofence } from "@/lib/staff-geofence";
import { monthRange, remainingAdvanceBalance } from "@/lib/staff-hr-api";
import {
  assertKioskAccessPermission,
  assertKioskPunchMethodPermission,
  assertMyHrFaceMutationAllowed,
  assertSelfKioskStaffOwnership,
  canAccessHomepageFaceKiosk,
  parseMyHrBankProfilePatch,
} from "@/lib/my-hr-helpers";
import crypto from "node:crypto";
import { evaluateLivenessSession, findBestFaceMatch, type FaceCandidate } from "@/lib/face-recognition";
import {
  getIstDateAndTime,
  getKioskAttestationSecret,
  KIOSK_FACE_ATTESTATION_TTL_MS,
  signKioskFaceAttestation,
  validateLivenessSamplesBounds,
  verifyKioskFaceAttestationToken,
} from "@/lib/kiosk-attestation";

const STAFF_DOC_BUCKET = "staff-documents";
const ALLOWED_ROLES_PRIORITY = ["admin", "owner", "fo_staff", "housekeeping", "kitchen"] as const;

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.includes(",") ? base64.split(",")[1] : base64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function resolveLinkedStaff(userId: string) {
  const { data: staffRow, error } = await supabaseAdmin
    .from("staff" as any)
    .select("*")
    .eq("auth_user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return (staffRow as any) ?? null;
}

async function resolveCallerRoleAndKitchen(userId: string, dbAdminOverride?: any) {
  const dbAdmin = dbAdminOverride ?? (supabaseAdmin as any);
  const [{ data: roleRows }, { data: profileRow }] = await Promise.all([
    dbAdmin.from("user_roles").select("role").eq("user_id", userId),
    dbAdmin.from("profiles").select("assigned_property_id, assigned_kitchen_id").eq("id", userId).maybeSingle(),
  ]);

  const rawRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => r.role);
  const primaryRole =
    ALLOWED_ROLES_PRIORITY.find((r) => rawRoles.includes(r)) ?? rawRoles[0] ?? "housekeeping";

  let activeKitchenType: string | null = null;
  const assignedKitchenId = (profileRow as any)?.assigned_kitchen_id ?? null;
  if (assignedKitchenId) {
    const { data: kitchenRow } = await dbAdmin
      .from("kitchens")
      .select("id, kitchen_type")
      .eq("id", assignedKitchenId)
      .maybeSingle();
    activeKitchenType = (kitchenRow as any)?.kitchen_type ?? null;
  }

  return {
    role: primaryRole,
    isAdminOrOwner: rawRoles.includes("admin") || rawRoles.includes("owner"),
    isKitchen: primaryRole === "kitchen",
    assignedPropertyId: ((profileRow as any)?.assigned_property_id as string | null) ?? "hotel-excella",
    assignedKitchenId,
    activeKitchenType,
  };
}

async function requireMyHrSelfServicePermission(context: { supabase: any }) {
  const { data: effectivePerms, error: permErr } = await context.supabase.rpc("my_permissions");
  if (permErr) throw permErr;
  const permSet = new Set(
    ((effectivePerms ?? []) as any[]).map((p) =>
      typeof p === "string" ? p : String(p?.permission_key ?? p?.key ?? ""),
    ),
  );
  if (!permSet.has("staff.self_service")) {
    throw new Error("Forbidden: effective staff.self_service permission required.");
  }
  return permSet;
}

export const getMyHrBundle = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await requireMyHrSelfServicePermission(context);
    const { userId } = context;
    const range = monthRange(data.month);

    const s = await resolveLinkedStaff(userId);
    if (!s) {
      return {
        linked: false as const,
        staff: null,
        property: null,
        hrSettings: { ...DEFAULT_HR_SETTINGS },
        shifts: [],
        attendance: [],
        leaveRequests: [],
        advances: [],
        payments: [],
        documents: [],
        unrecoveredAdvanceBalance: 0,
      };
    }

    const dbAdmin = supabaseAdmin as any;
    const [
      hrSettings,
      { data: propRow },
      { data: shifts },
      { data: attendance },
      { data: leaveRequests },
      { data: advances },
      { data: payments },
      { data: documents },
    ] = await Promise.all([
      loadPropertyHrSettings(dbAdmin, s.property_id),
      dbAdmin.from("properties").select("id, name, legal_name, address, phone, email").eq("id", s.property_id).maybeSingle(),
      dbAdmin.from("staff_shifts").select("*").eq("property_id", s.property_id).eq("active", true).order("start_time"),
      dbAdmin.from("staff_attendance").select("*").eq("staff_id", s.id).gte("date", range.from).lte("date", range.to).order("date"),
      dbAdmin.from("staff_leave_requests").select("*").eq("staff_id", s.id).order("created_at", { ascending: false }).limit(50),
      dbAdmin.from("salary_advances").select("*").eq("staff_id", s.id).order("advance_date", { ascending: false }),
      dbAdmin.from("salary_payments").select("*").eq("staff_id", s.id).order("month", { ascending: false }).limit(24),
      dbAdmin.from("staff_documents").select("*").eq("staff_id", s.id).order("uploaded_at", { ascending: false }),
    ]);

    const advList = (advances ?? []) as any[];
    const unrecoveredAdvanceBalance = advList.reduce((sum, a) => sum + remainingAdvanceBalance(a), 0);
    const { face_descriptor: rawDescriptor, ...safeStaff } = s as Record<string, any>;
    const staffPayload: any = {
      ...safeStaff,
      has_face_enrolled: Array.isArray(rawDescriptor) && rawDescriptor.length > 0,
    };

    return {
      linked: true as const,
      staff: staffPayload,
      property: (propRow ?? null) as {
        id: string;
        name: string;
        legal_name?: string | null;
        address?: string | null;
        phone?: string | null;
        email?: string | null;
      } | null,
      hrSettings,
      shifts: (shifts ?? []) as any[],
      attendance: (attendance ?? []) as any[],
      leaveRequests: (leaveRequests ?? []) as any[],
      advances: advList,
      payments: (payments ?? []) as any[],
      documents: (documents ?? []) as any[],
      unrecoveredAdvanceBalance,
    };
  });

export const updateMyHrProfileFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => {
    const parsed = z
      .object({
        bank_account_no: z.string().max(40).nullable().optional(),
        bank_account_number: z.string().max(40).nullable().optional(),
        bank_ifsc: z.string().max(20).nullable().optional(),
        ifsc_code: z.string().max(20).nullable().optional(),
        upi_id: z.string().max(60).nullable().optional(),
      })
      .strict()
      .parse(input);
    return parseMyHrBankProfilePatch(parsed as Record<string, unknown>);
  })
  .handler(async ({ data, context }) => {
    await requireMyHrSelfServicePermission(context);
    const s = await resolveLinkedStaff(context.userId);
    if (!s) throw new Error("Your login is not linked to a staff profile yet. Ask your Admin.");

    const { data: updated, error } = await (supabaseAdmin as any)
      .from("staff")
      .update({
        bank_account_number: data.bank_account_number,
        ifsc_code: data.ifsc_code,
        upi_id: data.upi_id,
      })
      .eq("id", s.id)
      .eq("auth_user_id", context.userId)
      .select("id, bank_account_number, ifsc_code, upi_id")
      .single();

    if (error) throw error;
    return updated as {
      id: string;
      bank_account_number: string | null;
      ifsc_code: string | null;
      upi_id: string | null;
    };
  });

export const enrollMyFaceFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      fileName: z.string().min(1).max(160),
      mimeType: z.string().max(80).default("image/jpeg"),
      base64Data: z.string().min(16),
      descriptor: z.array(z.number().finite()).min(64).max(256),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const permSet = await requireMyHrSelfServicePermission(context);
    const s = await resolveLinkedStaff(context.userId);
    if (!s) throw new Error("Your login is not linked to a staff profile yet. Ask your Admin.");
    assertMyHrFaceMutationAllowed({
      isActive: s.active !== false,
      hasExistingDescriptor: Array.isArray(s.face_descriptor) && s.face_descriptor.length > 0,
      permSet,
      action: "enroll",
    });

    const bytes = base64ToUint8Array(data.base64Data);
    const safeName = data.fileName.replace(/[^A-Za-z0-9._-]/g, "_");
    const path = `${s.id}/face_${Date.now()}_${safeName}`;

    const { error: upErr } = await supabaseAdmin.storage
      .from(STAFF_DOC_BUCKET)
      .upload(path, bytes, { contentType: data.mimeType || "image/jpeg", upsert: false });
    if (upErr) throw upErr;

    const enrolledAt = new Date().toISOString();
    const { error } = await (supabaseAdmin as any)
      .from("staff")
      .update({
        face_descriptor: data.descriptor,
        face_photo_path: path,
        face_enrolled_at: enrolledAt,
      })
      .eq("id", s.id)
      .eq("auth_user_id", context.userId);

    if (error) {
      await supabaseAdmin.storage.from(STAFF_DOC_BUCKET).remove([path]).catch(() => {});
      throw error;
    }

    await (supabaseAdmin as any).from("activity_log").insert({
      page: "/my-hr",
      action: "staff_face_enrolled",
      entity_type: "staff",
      entity_id: s.id,
      summary: `${s.name} enrolled own Face ID via My HR`,
      property_id: s.property_id ?? undefined,
      actor_id: context.userId,
    });

    return { face_photo_path: path, face_enrolled_at: enrolledAt };
  });

export const clearMyFaceFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const permSet = await requireMyHrSelfServicePermission(context);
    const s = await resolveLinkedStaff(context.userId);
    if (!s) throw new Error("Not linked to a staff profile");
    assertMyHrFaceMutationAllowed({
      isActive: s.active !== false,
      hasExistingDescriptor: Array.isArray(s.face_descriptor) && s.face_descriptor.length > 0,
      permSet,
      action: "clear",
    });

    const oldPath = s.face_photo_path as string | null;
    const { error } = await (supabaseAdmin as any)
      .from("staff")
      .update({ face_descriptor: null, face_photo_path: null, face_enrolled_at: null })
      .eq("id", s.id)
      .eq("auth_user_id", context.userId);
    if (error) throw error;

    if (oldPath) {
      await supabaseAdmin.storage.from(STAFF_DOC_BUCKET).remove([oldPath]).catch(() => {});
    }
    return { cleared: true };
  });

export const getMyFacePhotoUrlFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireMyHrSelfServicePermission(context);
    const s = await resolveLinkedStaff(context.userId);
    if (!s || !s.face_photo_path) return { url: null };
    const { data, error } = await supabaseAdmin.storage
      .from(STAFF_DOC_BUCKET)
      .createSignedUrl(s.face_photo_path, 300);
    if (error) throw error;
    return { url: data.signedUrl };
  });

export const uploadMyDocumentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      doc_type: z.string().min(1).max(60),
      fileName: z.string().min(1).max(160),
      mimeType: z.enum(["application/pdf", "image/jpeg", "image/png"]),
      fileSizeBytes: z.number().int().positive().max(10 * 1024 * 1024),
      base64Data: z.string().min(16),
      notes: z.string().max(300).optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await requireMyHrSelfServicePermission(context);
    const s = await resolveLinkedStaff(context.userId);
    if (!s) throw new Error("Your login is not linked to a staff profile yet. Ask your Admin.");

    const bytes = base64ToUint8Array(data.base64Data);
    const safeName = data.fileName.replace(/[^A-Za-z0-9._-]/g, "_");
    const path = `${s.id}/${Date.now()}_${safeName}`;

    const { error: upErr } = await supabaseAdmin.storage
      .from(STAFF_DOC_BUCKET)
      .upload(path, bytes, { contentType: data.mimeType, upsert: false });
    if (upErr) throw upErr;

    const { data: created, error } = await (supabaseAdmin as any)
      .from("staff_documents")
      .insert({
        staff_id: s.id,
        doc_type: data.doc_type,
        file_path: path,
        file_name: data.fileName,
        mime_type: data.mimeType,
        file_size_bytes: bytes.byteLength,
        uploaded_by: context.userId,
        notes: data.notes?.trim() || null,
      })
      .select("*")
      .single();

    if (error) {
      await supabaseAdmin.storage.from(STAFF_DOC_BUCKET).remove([path]).catch(() => {});
      throw error;
    }
    return created as any;
  });

export const getMyDocumentUrlFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ documentId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    await requireMyHrSelfServicePermission(context);
    const s = await resolveLinkedStaff(context.userId);
    if (!s) throw new Error("Not linked to a staff profile");

    const { data: doc, error: docErr } = await (supabaseAdmin as any)
      .from("staff_documents")
      .select("id, staff_id, file_path")
      .eq("id", data.documentId)
      .eq("staff_id", s.id)
      .maybeSingle();
    if (docErr) throw docErr;
    if (!doc) throw new Error("Document not found");

    const { data: signed, error } = await supabaseAdmin.storage
      .from(STAFF_DOC_BUCKET)
      .createSignedUrl(doc.file_path, 300);
    if (error) throw error;
    return { url: signed.signedUrl };
  });

export const deleteMyDocumentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ documentId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    await requireMyHrSelfServicePermission(context);
    const s = await resolveLinkedStaff(context.userId);
    if (!s) throw new Error("Not linked to a staff profile");

    const { data: doc, error: docErr } = await (supabaseAdmin as any)
      .from("staff_documents")
      .select("id, staff_id, file_path")
      .eq("id", data.documentId)
      .eq("staff_id", s.id)
      .maybeSingle();
    if (docErr) throw docErr;
    if (!doc) throw new Error("Document not found");

    const { error } = await (supabaseAdmin as any)
      .from("staff_documents")
      .delete()
      .eq("id", doc.id)
      .eq("staff_id", s.id);
    if (error) throw error;

    await supabaseAdmin.storage.from(STAFF_DOC_BUCKET).remove([doc.file_path]).catch(() => {});
    return { deleted: true };
  });

export const submitMyLeaveRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      leave_type: z.enum(["CL", "SL", "EL", "LWP"]),
      from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      reason: z.string().max(500).optional().nullable(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await requireMyHrSelfServicePermission(context);
    const { userId } = context;
    if (data.to_date < data.from_date) {
      throw new Error("End date must be on or after start date");
    }

    const { data: staffRow, error: staffErr } = await supabaseAdmin
      .from("staff" as any)
      .select("id, property_id, active")
      .eq("auth_user_id", userId)
      .maybeSingle();

    if (staffErr) throw staffErr;
    if (!staffRow) throw new Error("Your login is not linked to a staff profile yet. Ask your Admin.");
    const s = staffRow as any;

    const fromDt = new Date(`${data.from_date}T00:00:00Z`);
    const toDt = new Date(`${data.to_date}T00:00:00Z`);
    const days_count = Math.max(1, Math.round((toDt.getTime() - fromDt.getTime()) / 86400000) + 1);

    const { data: created, error } = await supabaseAdmin
      .from("staff_leave_requests" as any)
      .insert({
        property_id: s.property_id,
        staff_id: s.id,
        leave_type: data.leave_type,
        from_date: data.from_date,
        to_date: data.to_date,
        days_count,
        reason: data.reason?.trim() || null,
        status: "Pending",
        requested_by: userId,
      } as any)
      .select()
      .single();

    if (error) throw error;
    return created as any;
  });

export const cancelMyLeaveRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    await requireMyHrSelfServicePermission(context);
    const { userId } = context;
    const { data: staffRow } = await supabaseAdmin
      .from("staff" as any)
      .select("id")
      .eq("auth_user_id", userId)
      .maybeSingle();
    if (!staffRow) throw new Error("Not linked to a staff profile");

    const { error } = await supabaseAdmin
      .from("staff_leave_requests" as any)
      .update({ status: "Cancelled" } as any)
      .eq("id", data.id)
      .eq("staff_id", (staffRow as any).id)
      .eq("status", "Pending");
    if (error) throw error;
  });

async function loadPropertyHrSettings(dbAdmin: any, propertyId: string): Promise<HrSettings> {
  const { data: scopedRow } = await dbAdmin
    .from("app_settings")
    .select("value")
    .eq("key", `hr_settings:${propertyId}`)
    .maybeSingle();
  if (scopedRow?.value && typeof scopedRow.value === "object") {
    return { ...DEFAULT_HR_SETTINGS, ...(scopedRow.value as Record<string, unknown>) };
  }
  const { data: legacyRow } = await dbAdmin
    .from("app_settings")
    .select("value")
    .eq("key", "hr_settings")
    .maybeSingle();
  if (legacyRow?.value && typeof legacyRow.value === "object") {
    return { ...DEFAULT_HR_SETTINGS, ...(legacyRow.value as Record<string, unknown>) };
  }
  return { ...DEFAULT_HR_SETTINGS };
}

/**
 * Resolves the caller's role/kitchen context together with canonical effective permissions
 * from `my_permissions()` (honoring per-user denials/grants and 0069 Super Admin policy).
 */
async function resolveEffectiveKioskCaller(context: { userId: string; supabase: any }, dbAdminOverride?: any) {
  const [caller, { data: effectivePerms, error: permErr }] = await Promise.all([
    resolveCallerRoleAndKitchen(context.userId, dbAdminOverride),
    context.supabase.rpc("my_permissions"),
  ]);
  if (permErr) throw permErr;
  const permSet = new Set(
    ((effectivePerms ?? []) as any[]).map((p) =>
      typeof p === "string" ? p : String(p?.permission_key ?? p?.key ?? ""),
    ),
  );
  if (
    !canAccessHomepageFaceKiosk({
      role: caller.role,
      isKitchen: caller.isKitchen,
      activeKitchenType: caller.activeKitchenType,
    })
  ) {
    throw new Error("Attendance Kiosk is not available for third-party kitchen vendors.");
  }
  return { caller, permSet };
}

/**
 * Loads kiosk-safe active staff, shifts, HR settings, and today's attendance
 * for internal hotel users with effective `staff.kiosk` permission.
 * Explicitly blocks third-party external kitchen vendors and denied users.
 */
export const getUniversalKioskDataFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      propertyId: z.string().optional().nullable(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { caller, permSet } = await resolveEffectiveKioskCaller(context);
    assertKioskAccessPermission(permSet);

    const canSelectProperty = caller.isAdminOrOwner && permSet.has("staff.master");
    const requestedProp = data.propertyId && data.propertyId !== "all" ? data.propertyId : caller.assignedPropertyId;
    const concreteProp = canSelectProperty ? requestedProp : caller.assignedPropertyId;
    const dbAdmin = supabaseAdmin as any;

    const [hrSettings, { data: staffRows, error: stErr }, { data: shifts, error: shErr }, { data: attRows, error: attErr }] =
      await Promise.all([
        loadPropertyHrSettings(dbAdmin, concreteProp),
        dbAdmin
          .from("staff")
          .select("id, name, designation, department, default_shift_id, geofence_required, face_descriptor, property_id, active")
          .eq("property_id", concreteProp)
          .eq("active", true)
          .order("name"),
        dbAdmin
          .from("staff_shifts")
          .select("*")
          .eq("property_id", concreteProp)
          .eq("active", true)
          .order("start_time"),
        dbAdmin
          .from("staff_attendance")
          .select("id, staff_id, date, status, check_in_time, check_out_time, punch_method, late_minutes, early_out_minutes, overtime_minutes, geo_verified, staff!inner(property_id)")
          .eq("staff.property_id", concreteProp)
          .eq("date", data.date)
          .order("date"),
      ]);

    if (stErr) throw stErr;
    if (shErr) throw shErr;
    if (attErr) throw attErr;

    const sanitizedStaff = ((staffRows ?? []) as any[]).map((s) => ({
      id: s.id,
      name: s.name,
      designation: s.designation,
      department: s.department,
      default_shift_id: s.default_shift_id,
      geofence_required: s.geofence_required,
      has_face_enrolled: Array.isArray(s.face_descriptor) && s.face_descriptor.length > 0,
      property_id: s.property_id,
      active: s.active,
    }));

    return {
      propertyId: concreteProp,
      hrSettings,
      staff: sanitizedStaff,
      shifts: (shifts ?? []) as any[],
      todayAttendance: (attRows ?? []) as any[],
    };
  });

/**
 * Server-side biometric verification for the Attendance Kiosk.
 * Compares the live camera descriptor against property staff descriptors on the server
 * so raw `face_descriptor` templates are never exposed to the browser, and issues a
 * short-lived, single-use attestation bound to caller, matched staff, property, and IST date.
 *
 * Architectural limitation: both the face descriptor vector and optional liveness telemetry
 * originate in the browser (`face-api.js`) and are supplied by the client. Server-side
 * comparison proves that the submitted vector matches a stored template; it does NOT prove
 * that the vector or liveness samples came from a live camera at that moment, nor does it
 * provide hardware-attested anti-spoofing.
 */
export async function executeVerifyKioskFaceDescriptor(params: {
  data: { propertyId?: string | null; descriptor: number[] };
  context: { userId: string; supabase: any };
  dbAdmin?: any;
  now?: Date;
}) {
  const { data, context } = params;
  const dbAdmin = params.dbAdmin ?? (supabaseAdmin as any);
  const { caller, permSet } = await resolveEffectiveKioskCaller(context, dbAdmin);
  assertKioskAccessPermission(permSet);

  const canSelectProperty = caller.isAdminOrOwner && permSet.has("staff.master");
  const requestedProp = data.propertyId && data.propertyId !== "all" ? data.propertyId : caller.assignedPropertyId;
  const concreteProp = canSelectProperty ? requestedProp : caller.assignedPropertyId;

  const [{ data: staffRows, error }, hrSettings] = await Promise.all([
    dbAdmin
      .from("staff")
      .select("id, name, face_descriptor")
      .eq("property_id", concreteProp)
      .eq("active", true),
    loadPropertyHrSettings(dbAdmin, concreteProp),
  ]);
  if (error) throw error;

  const candidates: FaceCandidate[] = ((staffRows ?? []) as any[])
    .filter((s) => Array.isArray(s.face_descriptor) && s.face_descriptor.length > 0)
    .map((s) => ({
      staffId: String(s.id),
      name: String(s.name),
      descriptor: s.face_descriptor as number[],
    }));

  if (candidates.length === 0) {
    return { hasEnrolledFaces: false, matched: null, attestationToken: null };
  }

  const threshold = hrSettings.face_match_threshold ?? 0.45;
  const matched = findBestFaceMatch(data.descriptor, candidates, threshold);
  if (!matched) {
    return { hasEnrolledFaces: true, matched: null, attestationToken: null };
  }

  const now = params.now ?? new Date();
  const { istDateYmd } = getIstDateAndTime(now);
  const attestationId = crypto.randomUUID();
  const expiresAtMs = now.getTime() + KIOSK_FACE_ATTESTATION_TTL_MS;
  const { error: attInsErr } = await dbAdmin.from("kiosk_face_attestations").insert({
    id: attestationId,
    caller_user_id: context.userId,
    staff_id: matched.staffId,
    property_id: concreteProp,
    face_distance: matched.distance,
    expires_at: new Date(expiresAtMs).toISOString(),
  });
  if (attInsErr) throw attInsErr;

  const attestationToken = signKioskFaceAttestation(
    {
      id: attestationId,
      callerUserId: context.userId,
      staffId: matched.staffId,
      propertyId: concreteProp,
      dateYmd: istDateYmd,
      expiresAtMs,
    },
    getKioskAttestationSecret(),
  );
  return { hasEnrolledFaces: true, matched, attestationToken };
}

export const verifyKioskFaceDescriptorFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      propertyId: z.string().optional().nullable(),
      descriptor: z.array(z.number().finite()).min(1).max(512),
    }).parse(input),
  )
  .handler(async ({ data, context }) => executeVerifyKioskFaceDescriptor({ data, context }));

/**
 * Restricted operational staff roster for CashBook, Dues, and Complaints selectors.
 * Evaluates effective `my_permissions()` and returns only non-sensitive operational fields
 * (excluding salary, bank/IFSC/UPI, mobile, and biometric templates).
 */
export const listOperationalStaffRosterFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      propertyId: z.string().optional().nullable(),
      activeOnly: z.boolean().optional().default(true),
      availability: z.enum(["cashbook", "dues", "complaints"]).optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const caller = await resolveCallerRoleAndKitchen(context.userId);
    const { data: effectivePerms, error: permErr } = await context.supabase.rpc("my_permissions");
    if (permErr) throw permErr;
    const permSet = new Set(
      ((effectivePerms ?? []) as any[]).map((p) => (typeof p === "string" ? p : String(p?.permission_key ?? p?.key ?? ""))),
    );

    const hasRosterPerm =
      permSet.has("staff.master") ||
      (data.availability === "cashbook" && (permSet.has("cash.view") || permSet.has("cash.add_income"))) ||
      (data.availability === "complaints" && (permSet.has("complaints.view") || permSet.has("complaints.create"))) ||
      (data.availability === "dues" && (permSet.has("dues.view") || permSet.has("dues.receive_payment"))) ||
      (!data.availability && permSet.has("staff.attendance"));

    if (!hasRosterPerm) {
      throw new Error("Forbidden: operational staff roster permission required.");
    }

    const canSelectProperty = caller.isAdminOrOwner && permSet.has("staff.master");
    const requestedProp = data.propertyId && data.propertyId !== "all" ? data.propertyId : caller.assignedPropertyId;
    const concreteProp = canSelectProperty ? requestedProp : caller.assignedPropertyId;

    const dbAdmin = supabaseAdmin as any;
    let q = dbAdmin
      .from("staff")
      .select("id, name, designation, department, property_id, active, weekly_off_days, alternate_week_off, available_in_cashbook, available_in_dues, available_in_complaints")
      .eq("property_id", concreteProp)
      .order("name");
    if (data.activeOnly) q = q.eq("active", true);
    if (data.availability === "cashbook") q = q.eq("available_in_cashbook", true);
    if (data.availability === "dues") q = q.eq("available_in_dues", true);
    if (data.availability === "complaints") q = q.eq("available_in_complaints", true);

    const { data: rows, error } = await q;
    if (error) throw error;
    return (rows ?? []) as Array<{
      id: string;
      name: string;
      designation: string | null;
      department: string | null;
      property_id: string;
      active: boolean;
      weekly_off_days: number[] | null;
      alternate_week_off: boolean | null;
      available_in_cashbook: boolean;
      available_in_dues: boolean;
      available_in_complaints: boolean;
    }>;
  });

/**
 * Restricted operational attendance view for FO Staff (`staff.attendance`).
 * Returns only operational roster and attendance status fields, explicitly excluding
 * salary, bank/IFSC/UPI, biometric templates, GPS coordinates, and selfie references.
 */
export const getOperationalAttendanceViewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      propertyId: z.string().optional().nullable(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const caller = await resolveCallerRoleAndKitchen(context.userId);
    const dbAdmin = supabaseAdmin as any;

    const { data: effectivePerms, error: permErr } = await context.supabase.rpc("my_permissions");
    if (permErr) throw permErr;
    const permSet = new Set(
      ((effectivePerms ?? []) as any[]).map((p) => (typeof p === "string" ? p : String(p?.permission_key ?? p?.key ?? ""))),
    );
    if (!permSet.has("staff.attendance")) {
      throw new Error("Forbidden: effective staff.attendance permission required.");
    }

    const canSelectProperty = caller.isAdminOrOwner && permSet.has("staff.master");
    const requestedProp = data.propertyId && data.propertyId !== "all" ? data.propertyId : caller.assignedPropertyId;
    const concreteProp = canSelectProperty ? requestedProp : caller.assignedPropertyId;

    const [{ data: staffRows, error: stErr }, { data: attRows, error: attErr }] = await Promise.all([
      dbAdmin
        .from("staff")
        .select("id, property_id, name, designation, department, default_shift_id, active, weekly_off_days, alternate_week_off")
        .eq("property_id", concreteProp)
        .eq("active", true)
        .order("name"),
      dbAdmin
        .from("staff_attendance")
        .select("id, staff_id, date, status, check_in_time, check_out_time, punch_method, late_minutes, early_out_minutes, overtime_minutes, geo_verified, notes, staff!inner(property_id)")
        .eq("staff.property_id", concreteProp)
        .gte("date", data.from)
        .lte("date", data.to)
        .order("date"),
    ]);
    if (stErr) throw stErr;
    if (attErr) throw attErr;

    return {
      propertyId: concreteProp,
      staff: (staffRows ?? []) as any[],
      attendance: (attRows ?? []) as any[],
    };
  });

/**
 * Records a clock-in or clock-out punch from the Attendance Kiosk (`kiosk_face`, `manual`)
 * or My HR (`self_kiosk`).
 * - `kiosk_face`: requires `staff.kiosk`, server-verified face attestation, and server IST date/time/direction.
 * - `self_kiosk`: authenticated self-service attendance (requires `staff.self_service`,
 *   `staff.auth_user_id === context.userId`, geofence, and server IST date/time/direction);
 *   it is NOT biometric authentication.
 * - `manual`: Admin/Owner offline-capable fallback gated on effective HR permissions.
 */
export async function executeRecordUniversalKioskPunch(params: {
  data: {
    staffId: string;
    dateYmd: string;
    timeHHMM: string;
    method: "kiosk_face" | "self_kiosk" | "manual";
    action: "in" | "out" | "auto";
    selfieBase64?: string | null;
    lat?: number | null;
    lng?: number | null;
    gpsVerified?: boolean;
    distanceMeters?: number | null;
    faceDistance?: number | null;
    faceAttestationToken?: string | null;
    livenessSamples?: Array<{ ear: number; landmarks: Array<{ x: number; y: number }>; timestamp: number }> | null;
  };
  context: { userId: string; supabase: any };
  dbAdmin?: any;
  now?: Date;
}) {
  const { data, context } = params;
  const dbAdmin = params.dbAdmin ?? (supabaseAdmin as any);
  const { caller, permSet } = await resolveEffectiveKioskCaller(context, dbAdmin);
  if (data.method === "manual" && !caller.isAdminOrOwner) {
    throw new Error("Manual attendance fallback is restricted to Hotel Admin and Super Admin.");
  }
  assertKioskPunchMethodPermission({
    method: data.method,
    permSet,
    isAdminOrOwner: caller.isAdminOrOwner,
  });

  const { data: targetStaff, error: staffErr } = await dbAdmin
    .from("staff")
    .select("*")
    .eq("id", data.staffId)
    .maybeSingle();
  if (staffErr) throw staffErr;
  if (!targetStaff || targetStaff.active === false) {
    throw new Error("Active staff profile not found");
  }
  assertSelfKioskStaffOwnership({
    method: data.method,
    callerUserId: context.userId,
    targetAuthUserId: targetStaff.auth_user_id,
  });
  const canSelectProperty = caller.isAdminOrOwner && permSet.has("staff.master");
  if (!canSelectProperty && targetStaff.property_id !== caller.assignedPropertyId) {
    throw new Error("Staff member belongs to another property");
  }

  const now = params.now ?? new Date();
  const { istDateYmd, istTimeHHMM } = getIstDateAndTime(now);

  // For kiosk_face and self_kiosk, always bind date/time to server IST (never trust caller-supplied timestamps)
  const effectiveDateYmd =
    data.method === "manual" && data.action !== "auto" ? data.dateYmd : istDateYmd;
  const effectiveTimeHHMM =
    data.method === "manual" && data.action !== "auto" ? data.timeHHMM : istTimeHHMM;

  let authoritativeFaceDistance: number | null = null;
  if (data.method === "kiosk_face") {
    if (!data.faceAttestationToken) {
      throw new Error("Forbidden: server-side face verification attestation is required.");
    }
    const verified = verifyKioskFaceAttestationToken(
      data.faceAttestationToken,
      {
        callerUserId: context.userId,
        staffId: targetStaff.id,
        propertyId: targetStaff.property_id,
        dateYmd: effectiveDateYmd,
        nowMs: now.getTime(),
      },
      getKioskAttestationSecret(),
    );
    const nowIso = now.toISOString();
    const { data: consumed, error: attErr } = await dbAdmin
      .from("kiosk_face_attestations")
      .update({ consumed_at: nowIso })
      .eq("id", verified.id)
      .eq("caller_user_id", context.userId)
      .eq("staff_id", targetStaff.id)
      .eq("property_id", targetStaff.property_id)
      .is("consumed_at", null)
      .gt("expires_at", nowIso)
      .select("id, face_distance")
      .maybeSingle();
    if (attErr) throw attErr;
    if (!consumed) {
      throw new Error("Forbidden: face verification attestation is invalid, expired, or already used.");
    }
    authoritativeFaceDistance =
      typeof consumed.face_distance === "number" ? consumed.face_distance : null;
  }

  const [hrSettings, { data: existingToday }, { data: shift }] = await Promise.all([
    loadPropertyHrSettings(dbAdmin, targetStaff.property_id),
    dbAdmin.from("staff_attendance").select("*").eq("staff_id", targetStaff.id).eq("date", effectiveDateYmd).maybeSingle(),
    targetStaff.default_shift_id
      ? dbAdmin.from("staff_shifts").select("*").eq("id", targetStaff.default_shift_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  if (data.method === "kiosk_face" && hrSettings.liveness_required) {
    validateLivenessSamplesBounds(data.livenessSamples, now.getTime());
    const liveEval = evaluateLivenessSession(data.livenessSamples, {
      earThreshold: hrSettings.liveness_ear_threshold ?? 0.21,
      motionMin: hrSettings.liveness_motion_min ?? 0.015,
      minFrames: 3,
    });
    if (!liveEval.passed) {
      throw new Error("Forbidden: liveness verification did not pass.");
    }
  }

  const needsGeofence = targetStaff.geofence_required ?? true;
  const gpsObj =
    data.lat != null && data.lng != null
      ? {
          lat: data.lat,
          lng: data.lng,
          verified: Boolean(data.gpsVerified),
          distanceMeters: data.distanceMeters ?? null,
        }
      : null;

  assertStaffKioskGeofence({
    geoFenceEnabled: hrSettings.geo_fence_enabled,
    geoRadiusMeters: hrSettings.geo_radius_meters,
    staffGeofenceRequired: needsGeofence,
    gps: gpsObj,
    method: data.method,
  });

  // First-In / Last-Out IST model:
  // For kiosk_face and self_kiosk, direction is ALWAYS derived on the server from existingToday
  // so a caller cannot manipulate check-in vs check-out direction.
  const direction: "in" | "out" =
    data.method === "manual" && data.action !== "auto"
      ? data.action
      : (existingToday?.check_in_time ? "out" : "in");

  let selfiePath = existingToday?.selfie_path ?? null;
  if (data.selfieBase64) {
    try {
      const bytes = base64ToUint8Array(data.selfieBase64);
      const path = `kiosk-selfies/${targetStaff.id}/${effectiveDateYmd}_${direction}_${Date.now()}.jpg`;
      const { error: upErr } = await supabaseAdmin.storage
        .from(STAFF_DOC_BUCKET)
        .upload(path, bytes, { contentType: "image/jpeg", upsert: false });
      if (!upErr) selfiePath = path;
    } catch {
      // Non-blocking audit selfie
    }
  }

  const checkIn = existingToday?.check_in_time ?? effectiveTimeHHMM;
  const checkOut = direction === "out" ? effectiveTimeHHMM : (existingToday?.check_out_time ?? null);
  const toMins = (hhmm?: string | null) => {
    if (!hhmm) return null;
    const parts = String(hhmm).slice(0, 5).split(":").map(Number);
    if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
    return parts[0] * 60 + parts[1];
  };
  const inM = toMins(checkIn);
  const outM = toMins(checkOut);
  const workedMinutes = inM != null && outM != null && outM >= inM ? outM - inM : 0;
  const evalRes = evaluatePunchAgainstShift({
    checkInTime: checkIn,
    checkOutTime: checkOut,
    shift: shift ?? null,
  });
  const finalStatus = direction === "out" && checkOut ? evalRes.suggestedStatus : "Present";
  const geoVerified = needsGeofence ? Boolean(data.gpsVerified) : true;

  const row: any = {
    user_id: context.userId,
    staff_id: targetStaff.id,
    date: effectiveDateYmd,
    status: finalStatus,
    check_in_time: checkIn,
    check_out_time: checkOut,
    shift_id: shift?.id ?? existingToday?.shift_id ?? targetStaff.default_shift_id ?? null,
    late_minutes: evalRes.lateMinutes,
    early_out_minutes: evalRes.earlyOutMinutes,
    overtime_minutes: evalRes.overtimeMinutes,
    overtime_approved: existingToday?.overtime_approved ?? false,
    late_fine_amount: evalRes.lateFineAmount,
    punch_method: data.method,
    selfie_path: selfiePath,
    punch_lat: data.lat ?? existingToday?.punch_lat ?? null,
    punch_lng: data.lng ?? existingToday?.punch_lng ?? null,
    geo_verified: geoVerified || !!existingToday?.geo_verified,
    face_distance:
      data.method === "kiosk_face"
        ? authoritativeFaceDistance
        : (existingToday?.face_distance ?? null),
    notes: existingToday?.notes ?? null,
  };

  const { error: upAttErr } = await dbAdmin
    .from("staff_attendance")
    .upsert(row, { onConflict: "staff_id,date" });
  if (upAttErr) throw upAttErr;

  await dbAdmin.from("activity_log").insert({
    page: "/staff-management/kiosk",
    action: direction === "in" ? "staff_kiosk_check_in" : "staff_kiosk_check_out",
    entity_type: "staff",
    entity_id: targetStaff.id,
    summary: `${targetStaff.name} scanned ${direction === "in" ? "IN (first scan)" : "OUT (last scan)"} at ${effectiveTimeHHMM} IST (${data.method})`,
    property_id: targetStaff.property_id ?? undefined,
    actor_id: context.userId,
    metadata: {
      date: effectiveDateYmd,
      method: data.method,
      geo_verified: geoVerified,
      face_distance: authoritativeFaceDistance,
      worked_minutes: workedMinutes,
    },
  });

  return {
    direction,
    status: finalStatus,
    checkInTime: checkIn,
    checkOutTime: checkOut,
    workedMinutes,
    lateMinutes: evalRes.lateMinutes,
    overtimeMinutes: evalRes.overtimeMinutes,
  };
}

export const recordUniversalKioskPunchFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      staffId: z.string().uuid(),
      dateYmd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      timeHHMM: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
      method: z.enum(["kiosk_face", "self_kiosk", "manual"]),
      action: z.enum(["in", "out", "auto"]).default("auto"),
      selfieBase64: z.string().optional().nullable(),
      lat: z.number().optional().nullable(),
      lng: z.number().optional().nullable(),
      gpsVerified: z.boolean().optional(),
      distanceMeters: z.number().nullable().optional(),
      faceDistance: z.number().nullable().optional(),
      faceAttestationToken: z.string().min(10).max(512).optional().nullable(),
      livenessSamples: z
        .array(
          z.object({
            ear: z.number().finite().gt(0).max(1.5),
            landmarks: z
              .array(
                z.object({
                  x: z.number().finite().min(-10_000).max(10_000),
                  y: z.number().finite().min(-10_000).max(10_000),
                }),
              )
              .min(5)
              .max(128),
            timestamp: z.number().finite(),
          }),
        )
        .max(20)
        .optional()
        .nullable(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => executeRecordUniversalKioskPunch({ data, context }));
