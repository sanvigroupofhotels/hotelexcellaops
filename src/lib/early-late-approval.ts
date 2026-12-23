import { supabase } from "@/integrations/supabase/client";
import { listBookingItems } from "@/lib/booking-items-api";
import { syncExpectedTimes } from "@/lib/expected-time-charges";
import {
  EARLY_CHECK_IN_CATEGORY,
  LATE_CHECK_OUT_CATEGORY,
  hhmmFromISO,
  to12h,
} from "@/lib/expected-times";

export type EarlyLateApprovalKind = "early_check_in" | "late_checkout";

export interface EarlyLateApprovalMeta {
  kind: EarlyLateApprovalKind;
  bookingId: string;
  bookingReference: string;
  guestName: string;
  roomNumber: string;
  expectedIso: string;
  expected12h: string;
  standardFee: number;
}

const MARKER_PREFIX = "[EARLY_LATE_APPROVAL:";
const MARKER_SUFFIX = "]";

export function buildEarlyLateApprovalTicketDescription(meta: Omit<EarlyLateApprovalMeta, "expected12h">): {
  category: string;
  description: string;
  meta: EarlyLateApprovalMeta;
} {
  const hhmm = hhmmFromISO(meta.expectedIso) ?? "";
  const expected12h = hhmm ? to12h(hhmm) : meta.expectedIso;
  const fullMeta: EarlyLateApprovalMeta = {
    ...meta,
    expected12h,
  };
  const label = meta.kind === "early_check_in" ? "Early Check-in" : "Late Check-out";
  const roomText = meta.roomNumber ? `Room ${meta.roomNumber}` : "Unassigned";
  const summary = `${roomText} · ${meta.guestName} (${meta.bookingReference}) · ${label} at ${expected12h} · Standard Fee: ₹${Math.round(meta.standardFee)}`;
  const encoded = `${MARKER_PREFIX}${JSON.stringify(fullMeta)}${MARKER_SUFFIX}`;
  return {
    category: meta.kind === "early_check_in" ? EARLY_CHECK_IN_CATEGORY : LATE_CHECK_OUT_CATEGORY,
    description: `${summary}\n${encoded}`,
    meta: fullMeta,
  };
}

export function parseEarlyLateApprovalTicket(description: string | null | undefined): EarlyLateApprovalMeta | null {
  const raw = String(description ?? "");
  const start = raw.indexOf(MARKER_PREFIX);
  if (start === -1) return null;
  const jsonStart = start + MARKER_PREFIX.length;
  const end = raw.indexOf(MARKER_SUFFIX, jsonStart);
  if (end === -1) return null;
  try {
    const parsed = JSON.parse(raw.slice(jsonStart, end)) as Partial<EarlyLateApprovalMeta>;
    if (!parsed || !parsed.bookingId || (parsed.kind !== "early_check_in" && parsed.kind !== "late_checkout")) {
      return null;
    }
    return {
      kind: parsed.kind,
      bookingId: String(parsed.bookingId),
      bookingReference: String(parsed.bookingReference ?? ""),
      guestName: String(parsed.guestName ?? "Guest"),
      roomNumber: String(parsed.roomNumber ?? "—"),
      expectedIso: String(parsed.expectedIso ?? ""),
      expected12h: String(parsed.expected12h ?? ""),
      standardFee: Math.max(0, Number(parsed.standardFee ?? 0) || 0),
    };
  } catch {
    return null;
  }
}

export type EarlyLateDecision = "approve_standard" | "approve_custom" | "approve_waived" | "decline";

export async function applyEarlyLateCheckDecision(opts: {
  ticketId: string;
  meta: EarlyLateApprovalMeta;
  decision: EarlyLateDecision;
  customFee?: number;
  declineReason?: string;
  actorName: string;
}): Promise<void> {
  const { ticketId, meta, decision, customFee, declineReason, actorName } = opts;
  const isEarly = meta.kind === "early_check_in";
  const category = isEarly ? EARLY_CHECK_IN_CATEGORY : LATE_CHECK_OUT_CATEGORY;
  const nowIso = new Date().toISOString();

  if (decision === "decline") {
    const note = declineReason?.trim()
      ? `Declined by ${actorName}: ${declineReason.trim()}`
      : `Declined by ${actorName}`;
    const { error } = await supabase
      .from("complaints" as any)
      .update({
        status: "Resolved",
        resolution_notes: note,
        resolved_at: nowIso,
        resolved_by_name: actorName,
      } as any)
      .eq("id", ticketId);
    if (error) throw error;
    return;
  }

  if (decision === "approve_waived") {
    const patch = isEarly
      ? { expected_arrival_at: meta.expectedIso || null }
      : { expected_departure_at: meta.expectedIso || null };
    const { error: bErr } = await supabase
      .from("bookings" as any)
      .update(patch as any)
      .eq("id", meta.bookingId);
    if (bErr) throw bErr;

    const { error: cErr } = await supabase
      .from("complaints" as any)
      .update({
        status: "Resolved",
        resolution_notes: `Approved (Waived / ₹0 Complimentary) by ${actorName}`,
        resolved_at: nowIso,
        resolved_by_name: actorName,
      } as any)
      .eq("id", ticketId);
    if (cErr) throw cErr;
    return;
  }

  const items = await listBookingItems(meta.bookingId);
  const feeToApply =
    decision === "approve_custom"
      ? Math.max(0, Number(customFee ?? 0) || 0)
      : Math.max(0, Number(meta.standardFee) || 0);

  const overrides = items.map((it) => ({
    itemId: it.id,
    category,
    unitPrice: feeToApply,
  }));

  await syncExpectedTimes(meta.bookingId, {
    ...(isEarly ? { expectedArrivalAt: meta.expectedIso } : { expectedDepartureAt: meta.expectedIso }),
    syncEarly: isEarly,
    syncLate: !isEarly,
    addedBy: actorName,
    overrides,
  });

  const label =
    decision === "approve_custom"
      ? `Approved (Custom Fee ₹${Math.round(feeToApply)}) by ${actorName}`
      : `Approved (Standard Fee ₹${Math.round(feeToApply)}) by ${actorName}`;
  const { error: cErr } = await supabase
    .from("complaints" as any)
    .update({
      status: "Resolved",
      resolution_notes: label,
      resolved_at: nowIso,
      resolved_by_name: actorName,
    } as any)
    .eq("id", ticketId);
  if (cErr) throw cErr;
}
