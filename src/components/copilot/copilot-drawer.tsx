import { Component, type ErrorInfo, type ReactNode, useEffect, useRef, useState } from "react";
import { openWhatsAppPitch } from "@/components/whatsapp-pitch";
import { ArrowDown, History, BotMessageSquare, Loader2, Mic, MicOff, Paperclip, Pencil, Plus, RotateCcw, Send, Square, Volume2, VolumeX, X } from "lucide-react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { COPILOT_SESSION_KEY, getLastUserMessageEditState, useCopilotChat, type CopilotLang, type CopilotMessage } from "@/hooks/use-copilot-chat";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { listRecentBookings, bookingLabel } from "@/lib/copilot-update";
import { useCurrentStaff } from "@/hooks/use-current-staff";
import { Input } from "@/components/ui/input";
import { formatGuestParty } from "@/lib/pricing";
import { isDayUse } from "@/lib/day-use";
import { useProperty } from "@/context/property-context";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { compressUploadImage } from "@/lib/compress-upload-image";
import { fileToRegisterScanDataUrl } from "@/lib/attendance-register-image";
import { AttendanceRegisterScanDialog } from "@/components/attendance-register-scan-dialog";
import { buildKitchenKotMessage, buildKitchenKotWhatsAppLink } from "@/lib/food-ordering-core";
import { markKotSentToKitchen } from "@/lib/food-ordering-api";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import { formatCopilotDisallowedModeMessage } from "@/lib/copilot-payment-verification";
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { useServerFn } from "@tanstack/react-start";
import {
  verifyFabHotelsGuestId,
  type VerifyFabHotelsGuestIdResult,
} from "@/lib/guest-id-verification.functions";
import { FABHOTELS_ID_MISMATCH_MESSAGE } from "@/lib/guest-id-name-match";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";

const COPILOT_MAX_IMAGE_EDGE = 1280;
const COPILOT_JPEG_QUALITY = 0.82;

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read image"));
    reader.readAsDataURL(blob);
  });
}

async function fileToCopilotDataUrl(file: File): Promise<string> {
  const compressed = await compressUploadImage(file);
  if (typeof window === "undefined" || typeof document === "undefined") {
    return readBlobAsDataUrl(compressed);
  }
  const objectUrl = URL.createObjectURL(compressed);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not load image"));
      el.src = objectUrl;
    });
    const maxDim = Math.max(img.width, img.height);
    if (maxDim <= COPILOT_MAX_IMAGE_EDGE && compressed.size <= 250 * 1024) {
      return await readBlobAsDataUrl(compressed);
    }
    const scale = maxDim > COPILOT_MAX_IMAGE_EDGE ? COPILOT_MAX_IMAGE_EDGE / maxDim : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return await readBlobAsDataUrl(compressed);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpegUrl = canvas.toDataURL("image/jpeg", COPILOT_JPEG_QUALITY);
    return jpegUrl || (await readBlobAsDataUrl(compressed));
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

type StayOpts = {
  collectedBy?: string;
  rooms?: Record<string, string>;
  overrideDocs?: boolean;
  settleMode?: string;
  targetRoomId?: string;
  reason?: string;
  mode?: string;
  amount?: number;
  utr?: string;
  docType?: string;
  docNumber?: string;
  guestName?: string;
  address?: string;
  side?: "front" | "back";
  overrideReason?: string | null;
  bookingItemId?: string | null;
  roomNumber?: string | null;
};
const DOC_TYPES = ["Aadhaar", "Passport", "Driving License", "PAN", "Other"] as const;

export function StayCard({ m, onConfirm, onDismiss, onOpen, onReviewAttendanceRegister }: { m: CopilotMessage; onConfirm: (o: StayOpts) => Promise<void>; onDismiss: () => void; onOpen: () => void; onReviewAttendanceRegister?: (imageData: string | null) => void }) {
  const op = m.stay!;
  const { canManage, isAdmin } = useUserRole();
  const { modes: permittedModes, isLoading: modesLoading } = usePaymentModes({ purpose: "collection" });
  const [busy, setBusy] = useState(false);
  const [rooms, setRooms] = useState<Record<string, string>>({});
  const [amount, setAmount] = useState(op.kind === "payment" ? String(op.amount || "") : "");
  const initialMode =
    op.kind === "payment"
      ? op.mode
      : op.kind === "security_deposit_op"
        ? op.mode
        : "";
  const [mode, setMode] = useState(initialMode);
  useEffect(() => {
    if (permittedModes.length === 0) return;
    if (!mode) setMode(permittedModes[0]);
  }, [permittedModes, mode]);
  const modeAllowed =
    !mode ||
    modesLoading ||
    permittedModes.some((x) => x.trim().toLowerCase() === mode.trim().toLowerCase());
  const [utr, setUtr] = useState(op.kind === "payment" ? op.utr : "");
  const [docType, setDocType] = useState<string>(op.kind === "guest_id_doc" ? op.doc_type : "Aadhaar");
  const [docNumber, setDocNumber] = useState(op.kind === "guest_id_doc" ? op.doc_number : "");
  const [docGuestName, setDocGuestName] = useState(op.kind === "guest_id_doc" ? op.guest_name : "");
  const [docAddress, setDocAddress] = useState(op.kind === "guest_id_doc" ? (op.address ?? "") : "");
  const [docSide, setDocSide] = useState<"front" | "back">(op.kind === "guest_id_doc" ? op.side : "front");
  const [idVerifyFailure, setIdVerifyFailure] = useState<VerifyFabHotelsGuestIdResult | null>(null);
  const [idOverrideReason, setIdOverrideReason] = useState("");
  const [idVerifyError, setIdVerifyError] = useState<string | null>(null);
  const verifyFabIdFn = useServerFn(verifyFabHotelsGuestId);
  const [shiftRoomId, setShiftRoomId] = useState(op.kind === "room_shift" ? (op.toRoomId ?? "") : "");
  const [cancelReason, setCancelReason] = useState(op.kind === "cancel_booking" ? op.reason : "");
  const [foodRoomNumber, setFoodRoomNumber] = useState(op.kind === "food_order" ? op.room_number : "");
  const [foodItemId, setFoodItemId] = useState(op.kind === "food_order" ? (op.bookingItemId ?? "") : "");
  const [adminReason, setAdminReason] = useState(
    op.kind === "force_check_in" || op.kind === "override_checkout" || op.kind === "room_maintenance"
      ? op.reason
      : "",
  );
  const run = async (o: StayOpts) => { setBusy(true); try { await onConfirm(o); } finally { setBusy(false); } };
  const done = m.status === "applied", gone = m.status === "dismissed";
  const titles: Record<typeof op.kind, string> = {
    check_in: "Check-In",
    check_out: "Check-Out",
    payment: "Record Payment",
    guest_id_doc: "Attach Guest ID Document",
    room_shift: "Room Shift",
    extend_stay: "Extend Stay",
    folio_charge: "Folio Charge",
    apply_discount: "Apply Discount",
    security_deposit_op: op.kind === "security_deposit_op" && op.action === "claim" ? "Deduct Security Deposit" : "Refund Security Deposit",
    housekeeping_status: "Housekeeping Update",
    cancel_booking: op.kind === "cancel_booking" && op.isNoShow ? "Mark No-Show" : "Cancel Booking",
    whatsapp_share: "WhatsApp Dispatch",
    food_order: "Food Order",
    fabhotels_rate_update: "FabHotels Tariff Update",
    base_rate_update: "Base Room Rates",
    date_rate_override: "Date Rate Override",
    restore_booking: "Restore Deleted Booking",
    room_maintenance: "Room Maintenance Block",
    force_check_in: "Force Check-In (Admin)",
    override_checkout: "Balance-Due Checkout Override",
    attendance_register: "Attendance Register Scan",
  };
  const title = titles[op.kind];
  const selectedShift = op.kind === "room_shift" ? op.options.find((o) => o.id === shiftRoomId) : undefined;
  return (
    <div className="mt-2 rounded-xl border border-border bg-card p-3 text-sm space-y-2">
      <div className="text-xs uppercase tracking-wide text-gold">{title}</div>
      <div className="font-display text-base">{op.guest_name}</div>
      <div className="text-xs text-muted-foreground">{op.label}</div>
      {op.kind === "check_in" && (<>
        {op.items.map((it) => (
          <div key={it.id}>
            <div className="text-muted-foreground">{it.room_type}: {it.roomNumber ? <b className="text-foreground">Room {it.roomNumber}</b> : rooms[it.id] ? <b className="text-foreground">Room {it.options.find((o) => o.id === rooms[it.id])?.room_number}</b> : "pick a clean room"}</div>
            {!it.roomId && !done && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {it.options.length === 0 && <span className="text-xs text-destructive">No clean {it.room_type} free right now.</span>}
                {it.options.map((o) => (
                  <button key={o.id} onClick={() => setRooms({ ...rooms, [it.id]: o.id })}
                    className={`px-2.5 py-1 rounded-full border text-xs ${rooms[it.id] === o.id ? "bg-primary text-primary-foreground border-primary" : "border-border"}`}>{o.room_number}</button>
                ))}
              </div>
            )}
          </div>
        ))}
        {op.docsPending && (
          <div className="text-xs rounded-md bg-destructive/10 text-destructive px-2 py-1">
            {op.isFabHotels
              ? "FabHotels Policy: Guest ID Card is strictly mandatory before check-in. Force Check-In is disabled."
              : !canManage
                ? "Guest ID documents are not uploaded yet (Admin/Owner required to override)."
                : "Guest ID documents are not uploaded yet."}
          </div>
        )}
      </>)}
      {op.kind === "fabhotels_rate_update" && (
        <div className="space-y-1 text-xs">
          <div>Category: <b>{op.room_type}</b></div>
          <div>Single: <b>{inr(op.single_rate_incl_gst)}</b> (incl. GST) · Double: <b>{inr(op.double_rate_incl_gst)}</b> (incl. GST)</div>
          {op.notes && <div className="text-muted-foreground">Note: {op.notes}</div>}
        </div>
      )}
      {op.kind === "base_rate_update" && (
        <div className="space-y-1 text-xs">
          <div>Default: {op.oldDefault != null ? inr(op.oldDefault) : "—"} → <b>{inr(op.newDefault)}</b></div>
          {op.newWeekday != null && <div>Weekday: {op.oldWeekday != null ? inr(op.oldWeekday) : "—"} → <b>{inr(op.newWeekday)}</b></div>}
          {op.newWeekend != null && <div>Weekend: {op.oldWeekend != null ? inr(op.oldWeekend) : "—"} → <b>{inr(op.newWeekend)}</b></div>}
        </div>
      )}
      {op.kind === "date_rate_override" && (
        <div className="space-y-1 text-xs">
          <div>Rate: <b>{inr(op.rate)}</b>/night across <b>{op.nightsCount}</b> {op.nightsCount === 1 ? "day" : "days"}</div>
          {op.note && <div className="text-muted-foreground">Note: {op.note}</div>}
        </div>
      )}
      {op.kind === "restore_booking" && (
        <div className="space-y-1 text-xs">
          <div>Dates: <b>{op.checkIn} → {op.checkOut}</b></div>
          {op.deletionReason && <div className="text-muted-foreground">Deletion reason: {op.deletionReason}</div>}
        </div>
      )}
      {op.kind === "room_maintenance" && (
        <div className="space-y-1.5 text-xs">
          <div>Room <b>{op.roomNumber}</b> will be blocked ({op.start_date} → {op.end_date}).</div>
          {!done ? (
            <Input value={adminReason} onChange={(e) => setAdminReason(e.target.value)} placeholder="Maintenance reason" className="h-8 text-xs" />
          ) : (
            <div className="text-muted-foreground">Reason: {adminReason || op.reason}</div>
          )}
        </div>
      )}
      {op.kind === "force_check_in" && (
        <div className="space-y-1.5 text-xs">
          {op.items.map((it) => (
            <div key={it.id}>
              <div className="text-muted-foreground">{it.room_type}: {it.roomNumber ? <b className="text-foreground">Room {it.roomNumber}</b> : rooms[it.id] ? <b className="text-foreground">Room {it.options.find((o) => o.id === rooms[it.id])?.room_number}</b> : "pick a clean room"}</div>
              {!it.roomId && !done && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {it.options.map((o) => (
                    <button key={o.id} onClick={() => setRooms({ ...rooms, [it.id]: o.id })}
                      className={`px-2.5 py-1 rounded-full border text-xs ${rooms[it.id] === o.id ? "bg-primary text-primary-foreground border-primary" : "border-border"}`}>{o.room_number}</button>
                  ))}
                </div>
              )}
            </div>
          ))}
          {!done ? (
            <Input value={adminReason} onChange={(e) => setAdminReason(e.target.value)} placeholder="Mandatory reason for Force Check-In" className="h-8 text-xs" />
          ) : (
            <div className="text-muted-foreground">Reason: {adminReason}</div>
          )}
        </div>
      )}
      {op.kind === "override_checkout" && (
        <div className="space-y-1.5 text-xs">
          <div>Rooms: {op.rooms.join(", ")}</div>
          <div className={op.balance > 0 ? "font-semibold text-amber-600 dark:text-amber-400" : "text-muted-foreground"}>
            {op.balance > 0 ? `Balance due ${inr(op.balance)} (override)` : "No balance due"}
          </div>
          {op.hardBlocker && <div className="text-destructive">{op.hardBlocker}</div>}
          {!done && !op.hardBlocker && (
            <Input value={adminReason} onChange={(e) => setAdminReason(e.target.value)} placeholder="Mandatory reason (e.g. Corporate / Bill to Company)" className="h-8 text-xs" />
          )}
        </div>
      )}
      {op.kind === "check_out" && (<>
        <div>Rooms: {op.rooms.join(", ")}</div>
        <div className={op.balance > 0 ? "font-semibold text-destructive" : "text-muted-foreground"}>{op.balance > 0 ? `Balance due ${inr(op.balance)}` : "No balance due"}</div>
        {op.blocker && <div className="text-xs text-destructive">{op.blocker}</div>}
      </>)}
      {op.kind === "payment" && !done && (<>
        {op.imageData && (
          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 p-1.5">
            <img src={op.imageData} alt="Payment receipt preview" className="h-12 w-12 rounded object-cover border border-border" />
            <span className="text-xs text-muted-foreground">Payment screenshot verified</span>
          </div>
        )}
        {op.needsScreenshot && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-300">
            Payment screenshot required for non-Cash mode. Please attach a valid receipt image.
          </div>
        )}
        {op.advisoryWarning && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-300">
            ⚠️ {op.advisoryWarning}
          </div>
        )}
        {!modeAllowed && (
          <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
            {formatCopilotDisallowedModeMessage(mode, permittedModes)}
          </div>
        )}
        <div className="text-xs text-muted-foreground">Balance due {inr(op.balance)}</div>
        <Input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} placeholder="Amount" />
        <div className="flex flex-wrap gap-1.5">
          {permittedModes.map((x) => (
            <button key={x} onClick={() => setMode(x)} className={`px-2.5 py-1 rounded-full border text-xs ${mode === x ? "bg-primary text-primary-foreground border-primary" : "border-border"}`}>{x}</button>
          ))}
        </div>
        {mode && mode.trim().toLowerCase() !== "cash" && <Input value={utr} onChange={(e) => setUtr(e.target.value)} placeholder="UTR / reference (optional)" />}
      </>)}
      {op.kind === "guest_id_doc" && (
        <div className="space-y-2 pt-1 text-xs">
          {op.imageData && (
            <img
              src={op.imageData}
              alt="Document Preview"
              className="h-24 w-auto rounded border border-border object-cover"
            />
          )}
          {!done ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                {DOC_TYPES.map((dt) => (
                  <button
                    key={dt}
                    type="button"
                    onClick={() => setDocType(dt)}
                    className={`px-2.5 py-1 rounded-full border text-xs ${docType === dt ? "bg-primary text-primary-foreground border-primary" : "border-border"}`}
                  >
                    {dt}
                  </button>
                ))}
              </div>
              <div className="flex gap-1.5">
                {(["front", "back"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => { setDocSide(s); setIdVerifyFailure(null); setIdOverrideReason(""); }}
                    className={`px-2.5 py-1 rounded-full border text-xs capitalize ${docSide === s ? "bg-gold/20 border-gold text-foreground font-medium" : "border-border text-muted-foreground"}`}
                  >
                    {s} side
                  </button>
                ))}
              </div>
              <Input value={docGuestName} onChange={(e) => setDocGuestName(e.target.value)} placeholder="Guest Legal Name" className="h-8 text-xs" />
              <Input value={docNumber} onChange={(e) => setDocNumber(e.target.value)} placeholder="ID Number (optional)" className="h-8 text-xs" />
              {docAddress && (
                <div className="text-muted-foreground">Address: <span className="text-foreground">{docAddress}</span></div>
              )}
              {idVerifyFailure && (
                <div className="rounded-md border border-destructive/60 bg-destructive/10 p-2.5 space-y-1.5 text-xs">
                  <div className="font-semibold text-destructive">
                    {idVerifyFailure.message ?? FABHOTELS_ID_MISMATCH_MESSAGE}
                  </div>
                  <div className="text-muted-foreground">
                    Booking Guest: <span className="text-foreground font-medium">{idVerifyFailure.bookingGuestName || "—"}</span>
                    {" · "}
                    Name on ID: <span className="text-foreground font-medium">{idVerifyFailure.extractedName || "Unreadable"}</span>
                  </div>
                  {isAdmin && (
                    <div className="space-y-1.5 pt-1">
                      <Input
                        value={idOverrideReason}
                        onChange={(e) => setIdOverrideReason(e.target.value)}
                        placeholder="Admin/Owner override reason (min 5 chars)"
                        className="h-8 text-xs bg-background/80"
                      />
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={busy || idOverrideReason.trim().length < 5}
                        onClick={async () => {
                          setBusy(true);
                          setIdVerifyError(null);
                          try {
                            await run({
                              docType,
                              docNumber,
                              guestName: docGuestName,
                              address: docAddress,
                              side: docSide,
                              overrideReason: idOverrideReason.trim(),
                            });
                          } catch (e: any) {
                            setIdVerifyError(e?.message ?? "Override failed");
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Override &amp; Attach
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {idVerifyError && (
                <div className="text-xs text-destructive">{idVerifyError}</div>
              )}
            </>
          ) : (
            <div className="flex items-center justify-between text-muted-foreground">
              <span>Type: <b className="text-foreground">{docType}</b> ({docSide})</span>
              {docNumber && <span>ID: <b className="text-foreground">{docNumber}</b></span>}
            </div>
          )}
        </div>
      )}
      {op.kind === "room_shift" && (<>
        <div className="flex items-center gap-2 flex-wrap">
          <span>From Room <b>{op.fromRoomNumber}</b> →</span>
          <b>{selectedShift ? `Room ${selectedShift.room_number}` : op.toRoomNumber ? `Room ${op.toRoomNumber}` : "Pick a vacant room"}</b>
          {(selectedShift || op.toRoomNumber) && (
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${(selectedShift ? selectedShift.isClean : op.toRoomClean) ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "bg-amber-500/15 text-amber-600 dark:text-amber-400"}`}>
              {selectedShift ? selectedShift.hkLabel : op.toRoomHkLabel}
            </span>
          )}
        </div>
        {!done && op.options.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {op.options.map((o) => (
              <button key={o.id} type="button" onClick={() => setShiftRoomId(o.id)}
                className={`px-2.5 py-1 rounded-full border text-xs ${shiftRoomId === o.id ? "bg-primary text-primary-foreground border-primary" : "border-border"}`}>
                {o.room_number} · {o.hkLabel}
              </button>
            ))}
          </div>
        )}
      </>)}
      {op.kind === "extend_stay" && (<>
        <div>Checkout: <s className="text-muted-foreground">{op.oldCheckOut}</s> → <b>{op.newCheckOut}</b> ({op.extraNights > 0 ? `+${op.extraNights}` : op.extraNights} night{Math.abs(op.extraNights) === 1 ? "" : "s"})</div>
        <div className="font-semibold text-gold">Tariff {inr(op.oldTotal)} → {inr(op.newTotal)}</div>
      </>)}
      {op.kind === "folio_charge" && (<>
        <div><span className="inline-block rounded-full border border-border px-2 py-0.5 text-xs mr-1.5">{op.category}</span>{op.description}</div>
        <div className="font-semibold text-gold">Amount {inr(op.amount)}</div>
      </>)}
      {op.kind === "apply_discount" && (<>
        <div>Discount{op.discountPercent ? ` (${op.discountPercent}%)` : ""}: <s className="text-muted-foreground">{inr(op.oldDiscount)}</s> → <b>{inr(op.newDiscount)}</b></div>
        <div className="font-semibold text-gold">Total {inr(op.oldTotal)} → {inr(op.newTotal)}</div>
      </>)}
      {op.kind === "security_deposit_op" && (<>
        <div>Held Deposit: <b>{inr(op.heldAmount)}</b> · {op.action === "claim" ? "Deduct" : "Refund"} <b className="text-gold">{inr(op.amount)}</b></div>
        <div className="text-xs text-muted-foreground">{op.reason}</div>
        {!done && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {permittedModes.map((x) => (
              <button key={x} type="button" onClick={() => setMode(x)} className={`px-2.5 py-1 rounded-full border text-xs ${mode === x ? "bg-primary text-primary-foreground border-primary" : "border-border"}`}>{x}</button>
            ))}
          </div>
        )}
      </>)}
      {op.kind === "housekeeping_status" && (<>
        <div>Room <b>{op.roomNumber}</b>: <s className="text-muted-foreground">{op.oldStatusLabel}</s> → <b className="text-gold">{op.nextStatusLabel}</b></div>
      </>)}
      {op.kind === "cancel_booking" && (<>
        <div className="text-xs rounded-md bg-destructive/10 text-destructive px-2 py-1">
          {op.isNoShow ? "Mark booking as No-Show (releases inventory)." : "Cancel this booking (releases rooms & inventory)."}{op.advancePaid > 0 ? ` Advance paid: ${inr(op.advancePaid)}.` : ""}
        </div>
        {!done && <Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Cancellation / No-Show reason" />}
      </>)}
      {op.kind === "whatsapp_share" && (<>
        <div className="text-xs text-muted-foreground">
          {op.phone ? `+91 ${phoneToDisplay(op.phone)}` : "No phone"} · {op.shareType === "payment_link" ? `Payment Link${op.amount ? ` (${inr(op.amount)})` : ""}` : op.shareType === "confirmation" ? "Confirmation" : "Invoice & Portal Link"}
        </div>
        <div className="rounded-md bg-secondary/40 p-2 text-xs text-muted-foreground line-clamp-3 whitespace-pre-line">{op.messagePreview}</div>
      </>)}
      {op.kind === "food_order" && (<>
        <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-2">
          <span>{(foodRoomNumber || op.room_number) ? `Room ${foodRoomNumber || op.room_number}` : "Walk-In / Unassigned"}</span>
          {m.foodOrderResult?.order?.order_reference && (
            <span className="font-mono font-semibold text-gold">#{m.foodOrderResult.order.order_reference}</span>
          )}
          {done && (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${m.foodOrderResult?.order?.folio_charge_id ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30" : "bg-amber-500/15 text-amber-400 border border-amber-500/30"}`}>
              {m.foodOrderResult?.order?.folio_charge_id ? "Posted to Folio" : "Pending Folio Post"}
            </span>
          )}
        </div>
        {!done && (op.rooms?.length ?? 0) > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Room:</span>
            {op.rooms!.map((slot) => {
              const active = (foodItemId || op.bookingItemId) === slot.itemId;
              return (
                <button
                  key={slot.itemId}
                  type="button"
                  onClick={() => {
                    setFoodItemId(slot.itemId);
                    setFoodRoomNumber(slot.roomNumber);
                  }}
                  className={`px-2 py-0.5 rounded-full border text-[11px] ${active ? "bg-primary text-primary-foreground border-primary" : "border-border"}`}
                >
                  Room {slot.roomNumber}
                </button>
              );
            })}
          </div>
        )}
        <div className="space-y-1 rounded-md border border-border/60 bg-secondary/20 p-2 text-xs">
          {op.items.map((it) => (
            <div key={it.menuItemId} className="space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate">
                  {it.quantity}× {it.name}{" "}
                  <span className="text-[10px] text-muted-foreground">({it.kitchenName})</span>
                </span>
                <span className="tabular-nums">{inr(it.guestPrice * it.quantity)}</span>
              </div>
              {it.notes && <div className="text-[10px] text-amber-400 pl-3">Note: {it.notes}</div>}
            </div>
          ))}
          {op.notes && <div className="text-[10px] text-muted-foreground pt-1 border-t border-border/40">Order Note: {op.notes}</div>}
        </div>
        <div className="text-xs text-muted-foreground">
          Subtotal {inr(op.subtotal)} + 5% Food GST {inr(op.taxes)} · Splits into {op.kotsCount} KOT{op.kotsCount === 1 ? "" : "s"}
        </div>
        <div className="font-semibold text-gold">Total {inr(op.total)}</div>
        {done && (m.foodOrderResult?.kots?.length ?? 0) > 0 && (
          <div className="space-y-1.5 pt-1 border-t border-border/50">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Dispatch KOTs via WhatsApp</div>
            <div className="flex flex-wrap gap-1.5">
              {m.foodOrderResult!.kots.map((kot) => {
                const kitchen = m.foodOrderResult!.kitchens.find((k) => k.id === kot.kitchen_id);
                const kName = kitchen?.name || op.items.find((it) => it.kitchenId === kot.kitchen_id)?.kitchenName || "Kitchen";
                const kItems = op.items.filter((it) => it.kitchenId === kot.kitchen_id);
                return (
                  <Button
                    key={kot.id}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-[11px]"
                    onClick={async () => {
                      const msg = buildKitchenKotMessage({
                        hotelName: getPropertyDisplayName(op.propertyId),
                        kitchenName: kName,
                        kitchenType: kitchen?.kitchen_type || "in_house",
                        kotReference: kot.kot_reference,
                        orderReference: kot.order_reference,
                        roomNumber: (foodRoomNumber || op.room_number) || null,
                        guestName: op.guest_name,
                        notes: op.notes ?? null,
                        items: kItems.map((it) => ({
                          quantity: it.quantity,
                          item_name: it.name,
                          vendor_line_total: 0,
                          notes: it.notes ?? null,
                        })),
                        vendorTotal: Number(kot.vendor_total ?? 0),
                      });
                      try {
                        await markKotSentToKitchen(kot.id, "Copilot");
                      } catch {
                        // non-fatal status stamp
                      }
                      if (kitchen?.whatsapp_phone?.trim()) {
                        window.open(buildKitchenKotWhatsAppLink(kitchen.whatsapp_phone, msg), "_blank", "noopener,noreferrer");
                        toast.success(`Opened WhatsApp KOT for ${kName}`);
                      } else {
                        await navigator.clipboard?.writeText(msg).catch(() => {});
                        toast.success(`Copied KOT ${kot.kot_reference} (WhatsApp number not set)`);
                      }
                    }}
                  >
                    <Send className="h-3 w-3 mr-1" /> Send to {kName}
                  </Button>
                );
              })}
            </div>
          </div>
        )}
      </>)}
      {done ? (
        <div className="flex flex-wrap items-center gap-3">
          {op.bookingId ? (
            <Link to="/bookings/$id" params={{ id: op.bookingId }} onClick={onOpen} className="inline-block text-primary underline text-sm">Open booking</Link>
          ) : (
            <div className="text-xs text-emerald-600 dark:text-emerald-400">Updated successfully</div>
          )}
          {op.kind === "food_order" && (
            <Link to="/operations/food-orders" onClick={onOpen} className="inline-block text-gold underline text-xs">
              Open Food Orders (Dispatch KOT WhatsApp)
            </Link>
          )}
        </div>
      ) : gone ? (
        <div className="text-xs text-muted-foreground">Dismissed</div>
      ) : (
        <div className="flex flex-wrap gap-2 pt-1">
          {op.kind === "check_in" && (() => {
            const roomsReady = op.items.every((it) => it.roomId || rooms[it.id]);
            const docsBlocked = op.docsPending && (op.isFabHotels || !canManage);
            return (
              <Button size="sm" disabled={busy || !roomsReady || docsBlocked} onClick={() => run({ rooms, overrideDocs: op.docsPending && canManage && !op.isFabHotels })}>
                {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
                {op.docsPending ? (op.isFabHotels ? "Upload Guest ID First" : "Check In (skip ID)") : "Confirm Check-In"}
              </Button>
            );
          })()}
          {op.kind === "check_out" && !op.blocker && (op.balance > 0 ? permittedModes.map((x) => (
            <Button key={x} size="sm" disabled={busy || modesLoading} onClick={() => run({ settleMode: x })}>Pay {inr(op.balance)} {x} & Check Out</Button>
          )) : (
            <Button size="sm" disabled={busy} onClick={() => run({})}>{busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Confirm Check-Out</Button>
          ))}
          {op.kind === "payment" && (
            <Button size="sm" disabled={busy || modesLoading || !mode || !modeAllowed || !(Number(amount) > 0) || (Boolean(op.needsScreenshot) && mode.trim().toLowerCase() !== "cash")} onClick={() => void run({ amount: Number(amount), mode, utr })}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Confirm {amount ? inr(Number(amount)) : ""} Payment
            </Button>
          )}
          {op.kind === "guest_id_doc" && (
            <Button
              size="sm"
              disabled={busy || !op.imageData}
              onClick={async () => {
                if (docSide === "front" && op.imageData) {
                  setBusy(true);
                  setIdVerifyError(null);
                  try {
                    const res = await verifyFabIdFn({ data: { bookingId: op.bookingId, imageData: op.imageData } });
                    if (!res.matched) {
                      setIdVerifyFailure(res);
                      return;
                    }
                  } catch (e: any) {
                    setIdVerifyError(e?.message ?? "ID verification failed");
                    return;
                  } finally {
                    setBusy(false);
                  }
                }
                void run({ docType, docNumber, guestName: docGuestName, address: docAddress, side: docSide });
              }}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Attach to Booking
            </Button>
          )}
          {op.kind === "room_shift" && (
            <Button size="sm" disabled={busy || !(shiftRoomId || op.toRoomId)} onClick={() => run({ targetRoomId: shiftRoomId || op.toRoomId || undefined })}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Confirm Shift
            </Button>
          )}
          {op.kind === "extend_stay" && (
            <Button size="sm" disabled={busy} onClick={() => run({})}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Confirm Extension
            </Button>
          )}
          {op.kind === "folio_charge" && (
            <Button size="sm" disabled={busy} onClick={() => run({})}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Post Charge
            </Button>
          )}
          {op.kind === "apply_discount" && (
            <Button size="sm" disabled={busy} onClick={() => run({})}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Apply Discount
            </Button>
          )}
          {op.kind === "security_deposit_op" && (
            <Button size="sm" disabled={busy} onClick={() => run({ mode })}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Confirm Process
            </Button>
          )}
          {op.kind === "housekeeping_status" && (
            <Button size="sm" disabled={busy} onClick={() => run({})}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Update Room
            </Button>
          )}
          {op.kind === "cancel_booking" && (
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => run({ reason: cancelReason })}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}{op.isNoShow ? "Confirm No-Show" : "Confirm Cancel"}
            </Button>
          )}
          {op.kind === "whatsapp_share" && (
            <Button size="sm" disabled={busy} onClick={() => run({})}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Open WhatsApp
            </Button>
          )}
          {op.kind === "food_order" && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => run({
                bookingItemId: foodItemId || op.bookingItemId || null,
                roomNumber: foodRoomNumber || op.room_number || null,
              })}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Confirm Food Order &amp; Post to Folio
            </Button>
          )}
          {op.kind === "fabhotels_rate_update" && (
            <>
              <Button size="sm" disabled={busy} onClick={() => run({})}>
                {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Save to PMS
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  if (typeof window !== "undefined") window.open(op.waUrl, "_blank", "noopener");
                }}
              >
                WhatsApp Pratibha
              </Button>
              {idVerifyError && (
                <div className="text-xs text-destructive">{idVerifyError}</div>
              )}
            </>
          )}
          {op.kind === "base_rate_update" && (
            <Button size="sm" disabled={busy} onClick={() => run({})}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Update Base Rates
            </Button>
          )}
          {op.kind === "date_rate_override" && (
            <Button size="sm" disabled={busy} onClick={() => run({})}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Apply Date Overrides
            </Button>
          )}
          {op.kind === "restore_booking" && (
            <Button size="sm" disabled={busy} onClick={() => run({})}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Restore Booking
            </Button>
          )}
          {op.kind === "room_maintenance" && (
            <Button size="sm" disabled={busy || !adminReason.trim()} onClick={() => run({ reason: adminReason.trim() })}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Block Room
            </Button>
          )}
          {op.kind === "force_check_in" && (() => {
            const roomsReady = op.items.every((it) => it.roomId || rooms[it.id]);
            const fabBlocked = op.isFabHotels && op.docsPending;
            return (
              <Button size="sm" disabled={busy || !roomsReady || fabBlocked || !adminReason.trim()} onClick={() => run({ rooms, reason: adminReason.trim() })}>
                {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Force Check-In
              </Button>
            );
          })()}
          {op.kind === "override_checkout" && (
            <Button size="sm" disabled={busy || Boolean(op.hardBlocker) || !adminReason.trim()} onClick={() => run({ reason: adminReason.trim() })}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Override &amp; Check Out
            </Button>
          )}
          {op.kind === "attendance_register" && op.imageData && (
            <div className="w-full flex items-center gap-2 pb-1">
              <img src={op.imageData} alt="Attendance register preview" className="h-10 w-10 rounded object-cover border border-border" />
              <span className="text-xs text-muted-foreground">Ready to scan &amp; review</span>
            </div>
          )}
          {op.kind === "attendance_register" && (
            <Button
              size="sm"
              disabled={busy || !op.imageData}
              onClick={() => onReviewAttendanceRegister?.(op.imageData)}
            >
              Review &amp; Mark Attendance
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={onDismiss}>Cancel</Button>
        </div>
      )}
    </div>
  );
}

function phoneToDisplay(p: string) {
  return p.replace(/\D/g, "").slice(-10);
}

/** Open Copilot from anywhere, optionally targeting a booking. */
export function openCopilot(booking?: { id: string; label: string }) {
  window.dispatchEvent(new CustomEvent("heos-copilot-open", { detail: booking }));
}

const LANGS: { key: CopilotLang; label: string }[] = [
  { key: "en-IN", label: "EN" },
  { key: "te-IN", label: "తె" },
  { key: "hi-IN", label: "हि" },
];
const PILLS = ["Book for Ravi 9876543210 tomorrow for 2 nights", "Update price to 2000 per night", "Add late checkout at 3pm", "Check in Ravi", "Record 2000 UPI for Ravi", "Check out room 204"];
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** Track the visible area (shrinks when the mobile keyboard opens). */
function useVisualHeight() {
  const [h, setH] = useState<number | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const on = () => setH(vv.height);
    on();
    vv.addEventListener("resize", on);
    vv.addEventListener("scroll", on);
    return () => { vv.removeEventListener("resize", on); vv.removeEventListener("scroll", on); };
  }, []);
  return h;
}

function UpdateCard({ m, onConfirm, onDismiss, onOpen }: { m: CopilotMessage; onConfirm: () => Promise<void>; onDismiss: () => void; onOpen: () => void }) {
  const [busy, setBusy] = useState(false);
  const u = m.update!;
  return (
    <div className="mt-2 rounded-xl border border-border bg-card p-3 text-sm space-y-1.5">
      <div className="font-display text-base">{u.guest_name}</div>
      {u.phone && <div className="text-muted-foreground">{u.phone}</div>}
      <div className="text-xs text-muted-foreground">{u.label}</div>
      {u.changes.map((c) => (
        <div key={c.label}><span className="text-muted-foreground">{c.label}:</span> <s className="text-muted-foreground">{c.from}</s> → <b>{c.to}</b></div>
      ))}
      {u.newTotal != null && <div className="font-semibold text-gold">Total {inr(u.oldTotal)} → {inr(u.newTotal)} (incl. GST, before extras)</div>}
      {m.status === "applied" ? (
        <Link to="/bookings/$id" params={{ id: u.bookingId }} onClick={onOpen} className="inline-block text-primary underline text-sm">Open booking</Link>
      ) : m.status === "dismissed" ? (
        <div className="text-xs text-muted-foreground">Dismissed</div>
      ) : (
        <div className="flex gap-2 pt-1">
          <Button size="sm" disabled={busy} onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } }}>
            {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Confirm Update
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onDismiss}>Cancel</Button>
        </div>
      )}
    </div>
  );
}

export class CopilotErrorBoundary extends Component<
  { children: ReactNode; onReset: () => void },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[HEOS Copilot] Drawer render error:", error, info);
  }

  handleReset = () => {
    try { localStorage.removeItem(COPILOT_SESSION_KEY); } catch {}
    this.props.onReset();
    this.setState({ hasError: false });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex-1 min-h-0 p-4 flex items-center justify-center">
          <div className="w-full rounded-xl border border-destructive/40 bg-card p-5 text-center space-y-3">
            <div className="font-display text-base text-foreground">Copilot session encountered an error.</div>
            <p className="text-xs text-muted-foreground">
              Reset the chat session to clear stale preview data and continue without reloading.
            </p>
            <Button size="sm" onClick={this.handleReset}>
              <RotateCcw className="h-3.5 w-3.5 mr-1.5" /> Reset Copilot Chat
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AdvanceModeGuardNotice({ mode }: { mode: string }) {
  const { modes: permittedModes, isLoading } = usePaymentModes({ purpose: "collection" });
  if (isLoading || permittedModes.length === 0) return null;
  const allowed = permittedModes.some((x) => x.trim().toLowerCase() === mode.trim().toLowerCase());
  if (allowed) return null;
  return (
    <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
      {formatCopilotDisallowedModeMessage(mode, permittedModes)}
    </div>
  );
}

export function PreviewCard({ m, onConfirm, onDismiss, onOpen, onAttachPayment }: { m: CopilotMessage; onConfirm: (opts?: { allowZeroAdvanceFallback?: boolean; superAdminConfirmNoScreenshot?: boolean }) => Promise<void>; onDismiss: () => void; onOpen: () => void; onAttachPayment?: () => void }) {
  const { user } = useAuth();
  const isSuperAdmin = isSuperAdminPaymentEmail(user?.email);
  const { modes: permittedModes, isLoading: modesLoading } = usePaymentModes({ purpose: "collection" });
  const [busy, setBusy] = useState(false);
  const p = m.preview;
  if (!p) return null;
  const d = p.draft;
  const short = Boolean(p.shortage);
  const dups = Array.isArray(p.duplicates) ? p.duplicates : [];
  const legChecks = Array.isArray(p.legChecks) ? p.legChecks : [];
  const items = Array.isArray(p.items) ? p.items : [];
  const securityDeposit = p.securityDeposit ?? 0;
  const grandTotal = p.grandTotal ?? p.total ?? 0;
  const advancePaid = p.advancePaid ?? 0;
  const advanceModeDisallowed = Boolean(
    advancePaid > 0 &&
      !isSuperAdmin &&
      p.advanceMode &&
      !modesLoading &&
      permittedModes.length > 0 &&
      !permittedModes.some((x) => x.trim().toLowerCase() === p.advanceMode!.trim().toLowerCase()),
  );
  const balanceDue = p.balanceDue ?? Math.max(0, grandTotal - advancePaid);
  const isGroup = (items?.length ?? 0) > 1 || (d?.rooms ?? 0) > 1 || securityDeposit > 0;
  return (
    <div className="mt-2 rounded-xl border border-border bg-card p-3 text-sm space-y-1.5">
      <div className="font-display text-base">{d?.guest_name ?? "Guest"}</div>
      <div className="text-muted-foreground">+91 {d?.phone ?? ""}</div>
      <div>{d?.check_in} → {d?.check_out} · {isDayUse(d?.check_in ?? "", d?.check_out ?? "") ? <span className="text-gold">Day-Use / Transit</span> : <>{p.nights ?? 1} night{(p.nights ?? 1) === 1 ? "" : "s"}</>}</div>
      {isDayUse(d?.check_in ?? "", d?.check_out ?? "") && <div className="text-muted-foreground">{d?.expected_arrival_time ? `${d.expected_arrival_time} → ` : "Departure "}{d?.expected_departure_time}</div>}
      {legChecks.length > 1 ? (
        <div className="space-y-1 rounded-lg border border-border/60 bg-secondary/20 p-2 text-xs">
          {legChecks.map((leg, i) => (
            <div key={i} className="flex items-center justify-between gap-2">
              <span>{leg.check_in} → {leg.check_out} · {leg.rooms}× {leg.room_type} ({leg.adults_per_room}/rm)</span>
              <span className={leg.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}>
                {leg.available} free
              </span>
            </div>
          ))}
        </div>
      ) : (
        <>
          <div>{d?.room_type ?? "Room"} × {d?.rooms ?? 1}{d ? ` · ${formatGuestParty(d)}` : ""}</div>
          <div className={short ? "text-destructive text-xs" : "text-muted-foreground text-xs"}>{p.available ?? 0} {d?.room_type ?? "Room"} available</div>
        </>
      )}
      <div className="text-xs text-muted-foreground">Stay Tariff {inr(p.total ?? 0)} (GST {inr(p.taxes ?? 0)}){(p.discount ?? 0) > 0 ? ` · Discount ${inr(p.discount ?? 0)}` : ""}</div>
      {((d?.pet_size && d.pet_size !== "none") || (d?.extra_bed ?? 0) > 0 || (d?.extra_adults ?? 0) > 0 || d?.early_check_in || d?.late_check_out || d?.breakfast_included) && (
        <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
          {d?.breakfast_included && (
            <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-600 dark:text-emerald-400 font-medium">
              Breakfast Included
            </span>
          )}
          {d?.pet_size && d.pet_size !== "none" && (
            <span className="rounded border border-gold/30 bg-gold-soft/20 px-1.5 py-0.5 text-gold">Pet ({d.pet_size})</span>
          )}
          {(d?.extra_bed ?? 0) > 0 && (
            <span className="rounded border border-border px-1.5 py-0.5">Extra Bed × {d?.extra_bed}</span>
          )}
          {(d?.extra_adults ?? 0) > 0 && (
            <span className="rounded border border-border px-1.5 py-0.5">Extra Adults × {d?.extra_adults}</span>
          )}
          {d?.early_check_in && (
            <span className="rounded border border-border px-1.5 py-0.5">Early Check-In</span>
          )}
          {d?.late_check_out && (
            <span className="rounded border border-border px-1.5 py-0.5">Late Check-Out</span>
          )}
        </div>
      )}
      {securityDeposit > 0 && (
        <div className="text-xs text-muted-foreground">Refundable Deposit (0% GST): {inr(securityDeposit)}</div>
      )}
      <div className="font-semibold text-gold">Grand Total Payable {inr(grandTotal)}</div>
      {advancePaid > 0 && (
        <div className="text-xs text-muted-foreground">
          Advance {inr(advancePaid)}{p.advanceMode ? ` (${p.advanceMode})` : ""} · <span className="text-foreground font-medium">Balance Due {inr(balanceDue)}</span>
        </div>
      )}
      {advancePaid > 0 && !p.advanceVerification?.exempt && p.advanceMode && m.status !== "created" && m.status !== "dismissed" && (
        <AdvanceModeGuardNotice mode={p.advanceMode} />
      )}
      {p.advanceVerification?.advisoryWarning && (
        <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-300">
          ⚠️ {p.advanceVerification.advisoryWarning}
        </div>
      )}
      {p.needsPaymentScreenshot && m.status !== "created" && m.status !== "dismissed" && (
        <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-300 space-y-1">
          <div className="font-medium">Payment screenshot required to record ₹{advancePaid.toLocaleString("en-IN")} advance</div>
          <div>Attach the receipt in chat or proceed with ₹0 advance and full balance due.</div>
        </div>
      )}
      {dups.length > 0 && m.status !== "created" && m.status !== "dismissed" && (
        <div role="alert" className="rounded-lg border border-gold/50 bg-gold/10 p-2 text-xs space-y-1">
          <div className="font-semibold text-gold">Guest already has an active stay for overlapping dates</div>
          {dups.map((b) => (
            <div key={b.id} className="flex items-center justify-between gap-2">
              <span>#{b.booking_reference ?? b.id.slice(0, 8)} · {b.check_in} → {b.check_out}{b.rooms?.length ? ` · Room ${b.rooms.join(", ")}` : ""}</span>
              <Link to="/bookings/$id" params={{ id: b.id }} onClick={onOpen} className="shrink-0 text-primary underline">View Booking</Link>
            </div>
          ))}
        </div>
      )}
      {m.status === "created" && m.bookingId ? (
        <Link to="/bookings/$id" params={{ id: m.bookingId }} onClick={onOpen} className="inline-block text-primary underline text-sm">Open booking</Link>
      ) : m.status === "dismissed" ? (
        <div className="text-xs text-muted-foreground">Dismissed</div>
      ) : (
        <div className="flex flex-wrap gap-2 pt-1">
          {p.needsPaymentScreenshot || advanceModeDisallowed ? (
            isSuperAdmin ? (
              <>
                <Button size="sm" disabled={busy || short} onClick={() => onAttachPayment?.()}>
                  <Paperclip className="h-3.5 w-3.5 mr-1" />
                  Add Attachment
                </Button>
                <Button size="sm" variant="outline" disabled={busy || short} onClick={async () => { setBusy(true); try { await onConfirm({ superAdminConfirmNoScreenshot: true }); } finally { setBusy(false); } }}>
                  {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
                  Proceed without Attachment
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" disabled={busy || short} onClick={() => onAttachPayment?.()}>
                  <Paperclip className="h-3.5 w-3.5 mr-1" />
                  Add Attachment
                </Button>
                <Button size="sm" variant="outline" disabled={busy || short} onClick={async () => { setBusy(true); try { await onConfirm({ allowZeroAdvanceFallback: true }); } finally { setBusy(false); } }}>
                  {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
                  Continue without Payment (₹0 Advance)
                </Button>
              </>
            )
          ) : (
            <Button size="sm" disabled={busy || short} onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } }}>
              {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
              {dups.length ? "Proceed Anyway & Create" : isGroup ? "Confirm & Create Group Booking" : "Confirm & Create"}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={onDismiss}>Cancel</Button>
        </div>
      )}
    </div>
  );
}

export function CopilotDrawer() {
  const lift = useBottomBarLift();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const { activePropertyId, activeProperty } = useProperty();
  const c = useCopilotChat();
  const staff = useCurrentStaff();
  const qc = useQueryClient();
  const endRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [registerScanOpen, setRegisterScanOpen] = useState(false);
  const [registerScanImage, setRegisterScanImage] = useState<string | null>(null);
  const [isCompressing, setIsCompressing] = useState(false);
  const vh = useVisualHeight();
  const [showRecent, setShowRecent] = useState(false);
  const recent = useQuery({
    queryKey: ["copilot-recent", activePropertyId],
    queryFn: () => listRecentBookings(activePropertyId),
    enabled: open && showRecent,
  });
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail as { id: string; label: string } | undefined;
      if (d) c.setActiveBooking(d.id, d.label);
      setOpen(true);
    };
    window.addEventListener("heos-copilot-open", on);
    return () => window.removeEventListener("heos-copilot-open", on);
  }, [c.setActiveBooking]);

  const adjustHeight = () => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), 180)}px`;
  };
  useEffect(() => { adjustHeight(); }, [draft]);

  const updateIsNearBottom = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    setIsNearBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= 120);
  };

  const toEnd = (behavior: ScrollBehavior = "auto") => {
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior });
    } else {
      endRef.current?.scrollIntoView({ behavior, block: "end" });
    }
    setIsNearBottom(true);
  };

  useEffect(() => {
    if (!open) return;
    setIsNearBottom(true);
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => toEnd("auto"));
    });
    const timer = window.setTimeout(() => toEnd("auto"), 120);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !isNearBottom) return;
    toEnd("auto");
  }, [c.messages, c.interim, c.thinking]);

  const processImageFile = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      toast.error("Please choose a valid image file.");
      return;
    }
    setIsCompressing(true);
    try {
      const wantsRegisterRes = /\b(attendance|register|muster)\b/i.test(draft);
      const dataUrl = wantsRegisterRes
        ? await fileToRegisterScanDataUrl(file)
        : await fileToCopilotDataUrl(file);
      if (dataUrl.startsWith("data:image/")) {
        setAttachedImage(dataUrl);
      } else {
        toast.error("Could not prepare that image.");
      }
    } catch {
      toast.error("Could not process image.");
    } finally {
      setIsCompressing(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith("image/")) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          void processImageFile(file);
          break;
        }
      }
    }
  };

  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const editState = getLastUserMessageEditState(c.messages, c.thinking);

  useEffect(() => {
    if (!editState.canEdit && editingMsgId) {
      setEditingMsgId(null);
      setEditingText("");
    }
  }, [editState.canEdit, editingMsgId]);

  const submitInlineEdit = async () => {
    if (!editState.canEdit || !editingMsgId) return;
    const ok = await c.editLastUserMessage(editingText);
    if (ok) {
      setEditingMsgId(null);
      setEditingText("");
    }
  };

  const send = (t = draft, img: string | null = attachedImage) => {
    const cleanText = t.trim();
    if ((!cleanText && !img) || c.thinking || isCompressing) return;
    setIsNearBottom(true);
    void c.sendMessage(t, img);
    setDraft("");
    setAttachedImage(null);
    if (inputRef.current) inputRef.current.style.height = "auto";
  };

  const toggleMic = () => {
    if (c.listening) {
      c.stopListening();
      return;
    }
    const baseText = draft.trim();
    const ok = c.startListening((text) => {
      if (text) {
        setDraft(baseText ? `${baseText} ${text}` : text);
        adjustHeight();
      }
    });
    if (!ok) {
      toast.error("Voice input isn't supported in this browser. Try Chrome.");
    }
  };

  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isVoiceAiConsole = pathname.startsWith("/operations/voice-ai");

  return (
    <>
      <button
        aria-label="Open HEOS Copilot"
        onClick={() => setOpen(true)}
        style={{ bottom: lift ? "calc(5.5rem + env(safe-area-inset-bottom))" : "calc(1.25rem + env(safe-area-inset-bottom))" }}
        className={`fixed ${isVoiceAiConsole ? "right-4 md:right-auto md:left-[17rem]" : "left-4 md:left-[17rem]"} z-40 transition-[bottom] h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-lg flex items-center justify-center hover:scale-105 transition`}
      >
        <BotMessageSquare className="h-6 w-6" />
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="right"
          onOpenAutoFocus={(e) => e.preventDefault()}
          style={vh ? { height: vh, top: window.visualViewport?.offsetTop ?? 0 } : undefined}
          className="w-full sm:max-w-md flex flex-col p-0 gap-0 h-[100dvh]"
        >
          <SheetHeader className="p-4 border-b border-border shrink-0">
            <SheetTitle className="font-display flex items-center justify-between gap-2">
              <span className="flex items-center gap-2"><BotMessageSquare className="h-5 w-5 text-gold" /> HEOS Copilot</span>
              <span className="text-[11px] font-sans font-normal rounded-full border border-gold/40 bg-gold-soft px-2 py-0.5 text-gold truncate max-w-[160px]">
                {activeProperty?.name ?? "Hotel Excella"}
              </span>
            </SheetTitle>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {LANGS.map((l) => (
                <button key={l.key} onClick={() => c.setLang(l.key)}
                  className={`h-9 px-2.5 rounded-full text-xs border inline-flex items-center ${c.lang === l.key ? "bg-primary text-primary-foreground border-primary" : "border-border text-muted-foreground"}`}>
                  {l.label}
                </button>
              ))}
              <Button size="icon" variant="ghost" className="ml-auto h-9 w-9 p-2" aria-label={c.voiceOn ? "Mute voice replies" : "Speak replies"}
                onClick={() => { if (c.voiceOn) window.speechSynthesis?.cancel(); c.setVoiceOn(!c.voiceOn); }}>
                {c.voiceOn ? <Volume2 className="h-4 w-4 text-gold" /> : <VolumeX className="h-4 w-4" />}
              </Button>
              <Button size="sm" variant={showRecent ? "secondary" : "ghost"} className="h-9 text-xs px-2.5" onClick={() => setShowRecent(!showRecent)}>
                <History className="h-3.5 w-3.5 mr-1" /> Recent
              </Button>
              <Button size="sm" variant="ghost" className="h-9 text-xs px-2.5" onClick={c.clearSession}>
                <RotateCcw className="h-3.5 w-3.5 mr-1" /> New Session
              </Button>
            </div>
            {c.active && <div className="text-xs text-muted-foreground pt-1 truncate">Working on: <span className="text-foreground">{c.active.label}</span></div>}
            {showRecent && (
              <div className="mt-2 max-h-64 overflow-y-auto space-y-1.5 text-left">
                {recent.isLoading && <div className="text-xs text-muted-foreground flex items-center gap-2"><Loader2 className="h-3 w-3 animate-spin" /> Loading…</div>}
                {recent.data?.map((b) => (
                  <button key={b.id} onClick={() => { c.setActiveBooking(b.id, bookingLabel(b)); setShowRecent(false); toast.success(`Now working on ${b.guest_name}`); }}
                    className={`w-full text-left rounded-lg border px-3 py-2 hover:bg-muted ${c.active?.id === b.id ? "border-gold" : "border-border"}`}>
                    <div className="text-sm font-medium flex justify-between gap-2"><span className="truncate">{b.guest_name}</span><span>{inr(Number(b.amount) || 0)}</span></div>
                    <div className="text-xs text-muted-foreground">{String(b.check_in).slice(0, 10)} → {String(b.check_out).slice(0, 10)}{b.room_details ? ` · ${b.room_details}` : ""} · {b.status}</div>
                  </button>
                ))}
                {recent.data?.length === 0 && <div className="text-xs text-muted-foreground">No bookings yet.</div>}
              </div>
            )}
          </SheetHeader>

          <CopilotErrorBoundary onReset={c.clearSession}>
          <div className="relative flex-1 min-h-0 flex flex-col">
            <div ref={scrollContainerRef} onScroll={updateIsNearBottom} className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col">
              <div className="mt-auto space-y-3">
              {c.messages.length === 0 && (
                <div className="text-sm text-muted-foreground">
                  <p className="mb-3">Type or tap the mic and speak in English, Telugu or Hindi. Give guest name, mobile, check-in and check-out.</p>
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => { setOpen(false); openWhatsAppPitch(); }} className="px-3 py-1.5 rounded-full border border-primary/50 text-primary text-xs hover:bg-muted text-left">Share Welcome Pitch</button>
                    {PILLS.map((p) => (
                      <button key={p} onClick={() => send(p, null)} className="px-3 py-1.5 rounded-full border border-border text-xs hover:bg-muted text-left">{p}</button>
                    ))}
                  </div>
                </div>
              )}
              {c.messages.map((m, idx) => {
                const isLastUser = m.role === "user" && m.id === editState.lastUserMessageId;
                const isEditingThis = isLastUser && editingMsgId === m.id;
                const hasFollowingAssistant = c.messages.slice(idx + 1).some((x) => x.role === "assistant");
                return (
                <div key={m.id} className={m.role === "user" ? "flex flex-col items-end gap-1" : ""}>
                  <div className={m.role === "user"
                    ? "max-w-[85%] rounded-2xl rounded-br-sm bg-primary text-primary-foreground px-3 py-2 text-sm"
                    : "max-w-[95%] text-sm text-foreground"}>
                    {m.image && (
                      <div className="mb-2 overflow-hidden rounded-lg border border-primary-foreground/20">
                        <img src={m.image} alt="User attachment" className="max-h-48 max-w-full rounded object-cover" />
                      </div>
                    )}
                    {isEditingThis ? (
                      <div className="space-y-2 min-w-[220px]">
                        <Textarea
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              void submitInlineEdit();
                            } else if (e.key === "Escape") {
                              setEditingMsgId(null);
                              setEditingText("");
                            }
                          }}
                          rows={2}
                          className="min-h-[54px] bg-background text-foreground text-sm"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs text-primary-foreground/90 hover:bg-primary-foreground/15"
                            onClick={() => {
                              setEditingMsgId(null);
                              setEditingText("");
                            }}
                          >
                            Cancel
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            className="h-7 px-2.5 text-xs bg-gold text-charcoal hover:bg-gold/90"
                            disabled={!editingText.trim() && !m.image}
                            onClick={() => void submitInlineEdit()}
                          >
                            Save &amp; Send
                          </Button>
                        </div>
                      </div>
                    ) : (
                      m.text && <span>{m.text}</span>
                    )}
                    {m.role === "assistant" && m.text && (
                      <button aria-label="Listen" onClick={() => c.speak(m.text)} className="ml-1.5 inline-flex items-center gap-1 align-middle text-xs text-muted-foreground hover:text-gold">
                        <Volume2 className="h-3.5 w-3.5" /> Listen
                      </button>
                    )}
                    {m.preview && (
                      <PreviewCard
                        m={m}
                        onDismiss={() => c.dismissPreview(m.id)}
                        onOpen={() => setOpen(false)}
                        onAttachPayment={() => fileInputRef.current?.click()}
                        onConfirm={async (opts) => {
                          try {
                            await c.confirmPreview(m.id, opts);
                            qc.invalidateQueries();
                            toast.success("Booking created");
                          } catch (e: any) { toast.error(e?.message ?? "Could not create booking"); }
                        }}
                      />
                    )}
                    {m.update && (
                      <UpdateCard
                        m={m}
                        onDismiss={() => c.dismissPreview(m.id)}
                        onOpen={() => setOpen(false)}
                        onConfirm={async () => {
                          try { await c.confirmUpdate(m.id); toast.success("Booking updated"); }
                          catch (e: any) { toast.error(e?.message ?? "Could not update booking"); }
                        }}
                      />
                    )}
                    {m.stay && (
                      <StayCard
                        m={m}
                        onReviewAttendanceRegister={(imgData) => {
                          setRegisterScanImage(imgData);
                          setRegisterScanOpen(true);
                        }}
                        onDismiss={() => c.dismissPreview(m.id)}
                        onOpen={() => setOpen(false)}
                        onConfirm={async (o) => {
                          try { await c.confirmStay(m.id, { ...o, collectedBy: staff.name || "Front Desk" }); toast.success("Done"); }
                          catch (e: any) { toast.error(e?.message ?? "Could not complete that"); }
                        }}
                      />
                    )}
                    {m.bookingId && !m.preview && !m.update && !m.stay && (
                      <Link to="/bookings/$id" params={{ id: m.bookingId }} onClick={() => setOpen(false)} className="mt-1 inline-block text-primary underline text-xs">Open folio</Link>
                    )}
                    {m.matches && (
                      <div className="mt-2 space-y-1.5">
                        {m.matches.map((b) => (
                          <button key={b.id} disabled={m.status === "applied"} onClick={() => void c.pickMatch(m.id, b)}
                            className="w-full text-left rounded-lg border border-border bg-card px-3 py-2 hover:bg-muted disabled:opacity-80">
                            <div className="font-medium">{b.guest_name} <span className="text-xs text-muted-foreground">{b.booking_reference}</span></div>
                            <div className="text-xs text-muted-foreground">{b.phone ?? "No phone"} · {String(b.check_in).slice(0, 10)} → {String(b.check_out).slice(0, 10)}{b.roomNumbers?.length ? ` · Room ${b.roomNumbers.join(", ")}` : ""} · {b.status}</div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {isLastUser && !isEditingThis && (
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground pr-1">
                      {m.stopped && !hasFollowingAssistant && (
                        <span className="italic">Stopped</span>
                      )}
                      <button
                        type="button"
                        aria-label="Edit message"
                        title={editState.disabledReason ?? "Edit & resend"}
                        disabled={!editState.canEdit}
                        onClick={() => {
                          if (!editState.canEdit) return;
                          setEditingMsgId(m.id);
                          setEditingText(m.text);
                        }}
                        className="inline-flex items-center gap-1 hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Pencil className="h-3 w-3" /> Edit
                      </button>
                    </div>
                  )}
                </div>
                );
              })}
              {c.thinking && <div className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Thinking…</div>}
              {c.interim && c.interim !== draft && <div className="flex justify-end"><div className="max-w-[85%] rounded-2xl px-3 py-2 text-sm border border-dashed border-border text-muted-foreground">{c.interim}…</div></div>}
              <div ref={endRef} />
            </div>
            </div>
            {!isNearBottom && c.messages.length > 0 && (
              <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center z-10">
                <button
                  type="button"
                  onClick={() => toEnd("smooth")}
                  aria-label="Scroll to latest message"
                  title="Scroll to bottom"
                  className="pointer-events-auto h-9 w-9 rounded-full bg-card/95 border border-border shadow-md hover:border-gold/60 text-foreground flex items-center justify-center transition-all hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/50"
                >
                  <ArrowDown className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-border p-3 shrink-0 bg-card/60 backdrop-blur-sm">
            {/* Unified Lovable-Style Inset Chat Card */}
            <div className="relative rounded-2xl border border-border/80 bg-background/95 dark:bg-card/90 shadow-sm focus-within:border-gold/60 focus-within:ring-1 focus-within:ring-gold/40 transition-all p-2.5 flex flex-col gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void processImageFile(file);
                  e.target.value = "";
                }}
              />

              {attachedImage && (
                <div className="relative inline-flex items-center gap-2 self-start rounded-xl border border-border/80 bg-muted/60 p-1.5 pr-3 text-xs shadow-2xs">
                  <img
                    src={attachedImage}
                    alt="Attached"
                    className="h-12 w-12 rounded-lg object-cover border border-border/60"
                  />
                  <div className="flex flex-col text-left">
                    <span className="font-medium text-foreground">Attached Photo</span>
                    <span className="text-[11px] text-muted-foreground">Ready to analyze</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAttachedImage(null)}
                    className="ml-2 rounded-full p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                    aria-label="Remove photo"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <Textarea
                ref={inputRef}
                rows={1}
                value={draft}
                placeholder={
                  c.listening
                    ? "Listening... speak now in English, Telugu or Hindi"
                    : attachedImage
                      ? "Add optional note (or tap Send)..."
                      : "Ask HEOS or paste photo..."
                }
                onFocus={() => setTimeout(() => toEnd(), 300)}
                onChange={(e) => {
                  setDraft(e.target.value);
                  adjustHeight();
                }}
                onPaste={handlePaste}
                onKeyDown={(e) => {
                  const isTouch = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
                  if (e.key === "Enter" && !e.shiftKey && !isTouch) {
                    e.preventDefault();
                    send();
                  }
                }}
                className="w-full border-0 shadow-none focus-visible:ring-0 focus:outline-none p-1 bg-transparent resize-none text-sm leading-relaxed placeholder:text-muted-foreground/60 min-h-[44px] max-h-[180px] overflow-y-auto"
              />

              <div className="flex items-center justify-between pt-1 border-t border-border/40">
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isCompressing || c.thinking}
                    aria-label="Attach photo or document"
                    title="Attach image or take photo"
                  >
                    {isCompressing ? <Loader2 className="h-4 w-4 animate-spin text-gold" /> : <Plus className="h-4 w-4" />}
                  </Button>

                  {c.listening && (
                    <span className="flex items-center gap-1.5 text-xs text-destructive font-medium animate-pulse px-2 py-0.5 rounded-full bg-destructive/10">
                      <span className="h-2 w-2 rounded-full bg-destructive animate-ping" />
                      Listening...
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="icon"
                    variant={c.listening ? "destructive" : "ghost"}
                    className={`h-8 w-8 rounded-lg transition-colors ${
                      c.listening
                        ? "bg-destructive text-destructive-foreground animate-pulse"
                        : "text-muted-foreground hover:text-foreground hover:bg-muted"
                    }`}
                    onClick={toggleMic}
                    aria-label={c.listening ? "Stop recording" : "Speak"}
                    title={c.listening ? "Stop recording" : "Speak"}
                  >
                    {c.listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  </Button>

                  {c.thinking ? (
                    <Button
                      type="button"
                      size="icon"
                      variant="destructive"
                      className="h-8 w-8 rounded-lg shadow-2xs transition-all"
                      onClick={() => c.stopThinking()}
                      aria-label="Stop generating"
                      title="Stop"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="icon"
                      className="h-8 w-8 rounded-lg bg-gold hover:bg-gold/90 text-primary-foreground disabled:opacity-40 shadow-2xs transition-all"
                      onClick={() => send()}
                      disabled={(!draft.trim() && !attachedImage) || isCompressing}
                      aria-label="Send message"
                      title="Send (Enter)"
                    >
                      <Send className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </div>
          </CopilotErrorBoundary>
        </SheetContent>
      </Sheet>
      {registerScanOpen && (
        <AttendanceRegisterScanDialog
          open={registerScanOpen}
          onOpenChange={setRegisterScanOpen}
          propertyId={activePropertyId}
          propertyName={activeProperty?.name || activePropertyId}
          initialImageData={registerScanImage}
        />
      )}
    </>
  );
}

/** Lift the trigger when the page shows a fixed bottom action bar (e.g. Quick Booking). */
function useBottomBarLift() {
  const [lift, setLift] = useState(false);
  useEffect(() => {
    const check = () => {
      const bars = Array.from(document.querySelectorAll<HTMLElement>("main .fixed.bottom-0, main .fixed.inset-x-0.bottom-0"));
      setLift(bars.some((el) => el.offsetParent !== null || getComputedStyle(el).display !== "none"));
    };
    check();
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);
  return lift;
}
