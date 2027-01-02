import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  COPILOT_ADMIN_REQUIRED_MESSAGE,
  copilotParse,
  isCopilotAdminOnlyOpKind,
  markCopilotInteractionBookingRef,
  type CopilotDraft,
  type CopilotActive,
  type CopilotUpdate,
  type CopilotOp,
} from "@/lib/copilot.functions";
import {
  buildBaseRateUpdatePreview,
  buildCancelPreview,
  buildCheckInPreview,
  buildCheckOutPreview,
  buildDateRateOverridePreview,
  buildDepositOpPreview,
  buildDiscountPreview,
  buildExtendStayPreview,
  buildFabHotelsRateUpdatePreview,
  buildFolioChargePreview,
  buildFoodOrderPreview,
  buildForceCheckInPreview,
  buildGuestIdPreview,
  buildHousekeepingPreview,
  buildOverrideCheckoutPreview,
  buildPaymentPreview,
  buildRestoreBookingPreview,
  buildRoomMaintenancePreview,
  buildRoomShiftPreview,
  buildWhatsAppSharePreview,
  dataUrlToFile,
  executeStayOp,
  type CopilotStayOp,
} from "@/lib/copilot-stay-ops";
import { attachGuestDocumentSide } from "@/lib/guest-documents-api";
import { buildUpdatePreview, applyCopilotUpdate, findCopilotMatches, bookingLabel, type CopilotMatch, type CopilotUpdatePreview } from "@/lib/copilot-update";
import { useQueryClient } from "@tanstack/react-query";
import { buildCopilotPreview, createCopilotBooking, parseBookingText, type CopilotPreview } from "@/lib/copilot-booking";
import { toLocalYMD } from "@/lib/utils";
import { resolveConcretePropertyId, useProperty } from "@/context/property-context";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { cleanVoiceTranscript } from "@/lib/copilot-voice-cleanup";
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { usePaymentModes } from "@/hooks/use-payment-modes";
import { extractPaymentDetails } from "@/lib/payment-ocr.functions";
import {
  COPILOT_MISSING_SCREENSHOT_PROMPT,
  verifyCopilotPaymentScreenshot,
} from "@/lib/copilot-payment-verification";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";

export type WalkInAttachedDoc = {
  docType: string;
  docNumber?: string | null;
  guestName?: string | null;
  address?: string | null;
  side?: "front" | "back";
  imageData: string;
};

export type CopilotPreviewWithDoc = CopilotPreview & { attachedIdDoc?: WalkInAttachedDoc | null };

export type CopilotLang = "en-IN" | "te-IN" | "hi-IN";
export type CopilotFoodOrderResult = {
  order: {
    id: string;
    order_reference: string;
    room_number: string | null;
    guest_name: string;
    total: number;
    folio_charge_id: string | null;
    notes: string | null;
    created_at?: string;
  } | null;
  kots: Array<{
    id: string;
    kitchen_id: string;
    kot_reference: string;
    order_reference: string;
    vendor_total?: number;
  }>;
  kitchens: Array<{
    id: string;
    name: string;
    kitchen_type: "in_house" | "third_party";
    whatsapp_phone: string;
  }>;
};

export type CopilotMessage = {
  id: string; role: "user" | "assistant"; text: string; image?: string | null; at: number;
  preview?: CopilotPreviewWithDoc; bookingId?: string; status?: "pending" | "created" | "dismissed" | "applied";
  update?: CopilotUpdatePreview; matches?: CopilotMatch[]; pendingUpdate?: CopilotUpdate;
  stay?: CopilotStayOp; pendingOp?: CopilotOp;
  foodOrderResult?: CopilotFoodOrderResult;
  stopped?: boolean;
  actionCompleted?: boolean;
  snapshot?: { draft: CopilotDraft | null; active: CopilotActive };
};

export interface LastUserEditState {
  lastUserMessageId: string | null;
  canEdit: boolean;
  disabledReason: string | null;
}

/**
 * Computes whether the latest user message in `messages` is eligible for
 * inline Edit & Resend. Earlier user messages are never editable.
 */
export function getLastUserMessageEditState(
  messages: CopilotMessage[],
  thinking: boolean,
): LastUserEditState {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx === -1) {
    return { lastUserMessageId: null, canEdit: false, disabledReason: null };
  }
  const lastUser = messages[lastUserIdx];
  if (thinking) {
    return {
      lastUserMessageId: lastUser.id,
      canEdit: false,
      disabledReason: "Stop processing first",
    };
  }
  const after = messages.slice(lastUserIdx + 1);
  const confirmed = after.some(
    (m) =>
      m.actionCompleted === true ||
      m.status === "created" ||
      (m.status === "applied" &&
        Boolean(m.preview || m.update || m.stay || m.matches || m.foodOrderResult)),
  );
  if (confirmed) {
    return {
      lastUserMessageId: lastUser.id,
      canEdit: false,
      disabledReason: "Action already confirmed for this message",
    };
  }
  return { lastUserMessageId: lastUser.id, canEdit: true, disabledReason: null };
}

export const COPILOT_SESSION_KEY = "heos-copilot-session-v1";

/** Return the localStorage session key isolated per active property. */
export function copilotSessionKey(propertyId?: string | null): string {
  const id = (propertyId ?? "").trim();
  return !id || id === "hotel-excella" ? COPILOT_SESSION_KEY : `${COPILOT_SESSION_KEY}:${id}`;
}

function makeId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Sanitize a hydrated Copilot message so pre-upgrade or partial `localStorage`
 * drafts never trigger runtime render crashes (e.g. missing `legChecks`, `items`, or `rooms`).
 */
export function sanitizeCopilotMessage(raw: unknown): CopilotMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, any>;
  if (typeof m.id !== "string" || (m.role !== "user" && m.role !== "assistant")) return null;
  const preview = m.preview && typeof m.preview === "object"
    ? ({
        ...m.preview,
        items: Array.isArray(m.preview.items) ? m.preview.items : [],
        legChecks: Array.isArray(m.preview.legChecks) ? m.preview.legChecks : [],
        duplicates: Array.isArray(m.preview.duplicates)
          ? m.preview.duplicates.map((b: any) => (b && typeof b === "object" ? { ...b, rooms: Array.isArray(b.rooms) ? b.rooms : [] } : b)).filter(Boolean)
          : [],
        securityDeposit: Number(m.preview.securityDeposit) || 0,
        grandTotal: Number(m.preview.grandTotal ?? m.preview.total) || 0,
        advancePaid: Number(m.preview.advancePaid) || 0,
        balanceDue: Number(m.preview.balanceDue) || 0,
        discount: Number(m.preview.discount) || 0,
        taxes: Number(m.preview.taxes) || 0,
        total: Number(m.preview.total) || 0,
        nights: Number(m.preview.nights) || 1,
      } as CopilotPreview)
    : undefined;
  return {
    ...(m as CopilotMessage),
    text: typeof m.text === "string" ? m.text : "",
    image: typeof m.image === "string" && m.image.startsWith("data:image/") ? m.image : undefined,
    at: typeof m.at === "number" ? m.at : Date.now(),
    preview,
    stopped: typeof m.stopped === "boolean" ? m.stopped : undefined,
    actionCompleted: typeof m.actionCompleted === "boolean" ? m.actionCompleted : undefined,
    snapshot:
      m.snapshot && typeof m.snapshot === "object"
        ? { draft: m.snapshot.draft ?? null, active: m.snapshot.active ?? null }
        : undefined,
  };
}

export type HydratedCopilotSession = {
  messages: CopilotMessage[];
  lang?: CopilotLang;
  draft?: CopilotDraft | null;
  active?: CopilotActive;
  voiceOn?: boolean;
};

/**
 * Safely parse and sanitize persisted Copilot session state from `localStorage`.
 * Clears corrupted JSON instead of crashing the app.
 */
export function loadCopilotSession(
  storage?: Pick<Storage, "getItem" | "removeItem"> | null,
  propertyId?: string | null,
): HydratedCopilotSession {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return { messages: [] };
  const key = copilotSessionKey(propertyId);
  try {
    const raw = store.getItem(key);
    if (!raw) return { messages: [] };
    const s = JSON.parse(raw);
    if (!s || typeof s !== "object") {
      try { store.removeItem(key); } catch {}
      return { messages: [] };
    }
    const messages = Array.isArray(s.messages)
      ? s.messages.map(sanitizeCopilotMessage).filter((m: CopilotMessage | null): m is CopilotMessage => m !== null)
      : [];
    return {
      messages,
      lang: s.lang,
      draft: s.draft ?? null,
      active: s.active ?? null,
      voiceOn: typeof s.voiceOn === "boolean" ? s.voiceOn : undefined,
    };
  } catch {
    try { store.removeItem(key); } catch {}
    return { messages: [] };
  }
}

/** Single active conversation, scoped & isolated per property in this browser. */
export function useCopilotChat() {
  const { activePropertyId, activeProperty } = useProperty();
  const roomCategories = usePropertyRoomTypes();
  const roomCategoryNames = roomCategories.map((c) => c.name);
  const sessionKey = copilotSessionKey(activePropertyId);
  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [draft, setDraft] = useState<CopilotDraft | null>(null);
  const [active, setActive] = useState<CopilotActive>(null);
  const qc = useQueryClient();
  const [lang, setLang] = useState<CopilotLang>("en-IN");
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [interim, setInterim] = useState("");
  const recRef = useRef<any>(null);
  const loaded = useRef(false);
  const parse = useServerFn(copilotParse);
  const markBookingRef = useServerFn(markCopilotInteractionBookingRef);
  const lastInteractionIdRef = useRef<string | null>(null);
  const extractOcrFn = useServerFn(extractPaymentDetails);
  const { user: authUser } = useAuth();
  const { canManage } = useUserRole();
  const { modes: permittedPaymentModes } = usePaymentModes({ purpose: "collection" });
  const [voiceOn, setVoiceOn] = useState(false);
  const langRef = useRef(lang); langRef.current = lang;
  const voiceRef = useRef(voiceOn); voiceRef.current = voiceOn;
  const messagesRef = useRef(messages); messagesRef.current = messages;
  const draftRef = useRef(draft); draftRef.current = draft;
  const activeRef = useRef(active); activeRef.current = active;
  const thinkingRef = useRef(thinking); thinkingRef.current = thinking;
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  /** Browser text-to-speech in the selected language. */
  const speak = useCallback((text: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window) || !text) return;
    const ss = window.speechSynthesis;
    ss.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/[*_#`]/g, ""));
    const l = langRef.current;
    u.lang = l;
    const v = ss.getVoices().find((x) => x.lang === l) ?? ss.getVoices().find((x) => x.lang.startsWith(l.slice(0, 2)));
    if (v) u.voice = v;
    ss.speak(u);
  }, []);

  useEffect(() => {
    loaded.current = false;
    const s = loadCopilotSession(undefined, activePropertyId);
    setMessages(s.messages);
    if (s.lang) setLang(s.lang);
    setDraft(s.draft ?? null);
    setActive(s.active ?? null);
    if (typeof s.voiceOn === "boolean") setVoiceOn(s.voiceOn);
    loaded.current = true;
  }, [activePropertyId]);

  useEffect(() => {
    if (!loaded.current) return;
    try { localStorage.setItem(sessionKey, JSON.stringify({ messages, lang, draft, active, voiceOn })); } catch {}
  }, [sessionKey, messages, lang, draft, active, voiceOn]);

  const push = (m: Omit<CopilotMessage, "id" | "at">) => {
    setMessages((prev) => [...prev, { ...m, id: makeId(), at: Date.now() }]);
    if (m.role === "assistant" && voiceRef.current) speak(m.text);
  };

  const stopThinking = useCallback(() => {
    requestIdRef.current += 1;
    try { abortControllerRef.current?.abort(); } catch {}
    abortControllerRef.current = null;
    setThinking(false);
    setMessages((prev) => {
      let lastUserIdx = -1;
      for (let i = prev.length - 1; i >= 0; i--) {
        if (prev[i].role === "user") {
          lastUserIdx = i;
          break;
        }
      }
      if (lastUserIdx === -1 || prev.slice(lastUserIdx + 1).some((m) => m.role === "assistant")) {
        return prev;
      }
      return prev.map((m, idx) => (idx === lastUserIdx ? { ...m, stopped: true } : m));
    });
  }, []);

  const sendMessage = useCallback(async (
    text: string,
    image?: string | null,
    override?: { baseMessages?: CopilotMessage[]; baseDraft?: CopilotDraft | null; baseActive?: CopilotActive },
  ) => {
    const t = text.trim();
    const img = typeof image === "string" && image.trim().startsWith("data:image/") ? image.trim() : null;
    if ((!t && !img) || (thinkingRef.current && !override)) return;
    const baseMessages = override?.baseMessages ?? messagesRef.current;
    const baseDraft = override !== undefined ? (override.baseDraft ?? null) : draftRef.current;
    const baseActive = override !== undefined ? (override.baseActive ?? null) : activeRef.current;
    const user: CopilotMessage = {
      id: makeId(),
      role: "user",
      text: t || (img ? "Attached photo" : ""),
      ...(img ? { image: img } : {}),
      at: Date.now(),
      snapshot: { draft: baseDraft, active: baseActive },
    };
    const history = [...baseMessages, user].map((m) => ({
      role: m.role,
      text: m.text,
      image: m.image ?? null,
    }));
    setMessages([...baseMessages, user]);
    setThinking(true);
    const myReqId = ++requestIdRef.current;
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    abortControllerRef.current = ac;
    const isStale = () => requestIdRef.current !== myReqId;
    const concretePropertyId = resolveConcretePropertyId(activePropertyId);
    try {
      const r: any = await parse({
        data: {
          turns: history,
          today: toLocalYMD(),
          draft: baseDraft,
          active: baseActive,
          property_id: concretePropertyId,
          property_name: activeProperty?.name ?? "Hotel Excella",
          booking_prefix: activeProperty?.booking_prefix ?? "HEXB-",
          room_categories: roomCategoryNames,
        },
      });
      if (isStale()) return;
      if (r?.interactionId) lastInteractionIdRef.current = String(r.interactionId);
      if (r.query) {
        const { answerCopilotQuery } = await import("@/lib/copilot-queries");
        const a = await answerCopilotQuery(r.query, concretePropertyId);
        if (isStale()) return;
        if (a.bookingId && a.label) setActive({ id: a.bookingId, label: a.label });
        push({
          role: "assistant",
          text: a.text,
          bookingId: a.bookingId,
          status: a.bookingId ? "applied" : undefined,
          actionCompleted: false,
        });
        return;
      }
      if (r.op) { await runOp(r.op, r.reply, img, isStale); return; }
      if (r.intent === "update" && r.update) {
        await runUpdate(r.update, r.reply, isStale);
        return;
      }
      const localParsed = parseBookingText(t, { today: toLocalYMD(), roomCategories: roomCategoryNames });
      const mergedDraft = r.draft
        ? {
            ...r.draft,
            ...(!r.draft.legs?.length && localParsed.legs?.length ? {
              legs: localParsed.legs,
              check_in: localParsed.check_in ?? r.draft.check_in,
              check_out: localParsed.check_out ?? r.draft.check_out,
              rooms: localParsed.rooms ?? r.draft.rooms,
              adults: localParsed.adults ?? r.draft.adults,
            } : {}),
            pet_size: (r.draft.pet_size && r.draft.pet_size !== "none") ? r.draft.pet_size : (localParsed.pet_size ?? "none"),
            extra_bed: r.draft.extra_bed ?? localParsed.extra_bed ?? 0,
            extra_adults: r.draft.extra_adults ?? localParsed.extra_adults ?? 0,
            early_check_in: r.draft.early_check_in ?? localParsed.early_check_in ?? false,
            early_check_in_slot: r.draft.early_check_in_slot ?? localParsed.early_check_in_slot ?? null,
            late_check_out: r.draft.late_check_out ?? localParsed.late_check_out ?? false,
            late_check_out_slot: r.draft.late_check_out_slot ?? localParsed.late_check_out_slot ?? null,
            expected_arrival_time: r.draft.expected_arrival_time ?? localParsed.expected_arrival_time ?? null,
            expected_departure_time: r.draft.expected_departure_time ?? localParsed.expected_departure_time ?? null,
            agreed_rate: (r.draft.agreed_rate != null && r.draft.agreed_rate > 0) ? r.draft.agreed_rate : (localParsed.agreed_rate ?? r.draft.agreed_rate ?? 0),
            agreed_total: (r.draft.agreed_total != null && r.draft.agreed_total > 0) ? r.draft.agreed_total : (localParsed.agreed_total ?? r.draft.agreed_total ?? null),
            gst_included: r.draft.gst_included ?? localParsed.gst_included ?? true,
            security_deposit: r.draft.security_deposit ?? localParsed.security_deposit ?? 0,
            advance_paid: r.draft.advance_paid ?? localParsed.advance_paid ?? 0,
            advance_mode: r.draft.advance_mode ?? localParsed.advance_mode ?? null,
          }
        : null;
      if (isStale()) return;
      setDraft(mergedDraft);
      const isReady = !!(r.ready || (mergedDraft?.guest_name && mergedDraft?.phone?.length === 10 && (mergedDraft?.legs?.length || (mergedDraft?.check_in && mergedDraft?.check_out && (mergedDraft?.agreed_total != null || mergedDraft?.agreed_rate != null)))));
      let preview: CopilotPreviewWithDoc | undefined;
      let extraReplyNote = "";
      if (isReady && mergedDraft) {
        try {
          const built = await buildCopilotPreview(mergedDraft, {
            propertyId: concretePropertyId,
            roomCategories: roomCategoryNames,
          });
          if (isStale()) return;
          let nextPreview: CopilotPreviewWithDoc = img && mergedDraft.doc_type
            ? {
                ...built,
                attachedIdDoc: {
                  docType: mergedDraft.doc_type,
                  docNumber: mergedDraft.doc_number ?? null,
                  guestName: mergedDraft.guest_name ?? null,
                  address: mergedDraft.address ?? null,
                  side: mergedDraft.doc_side ?? "front",
                  imageData: img,
                },
              }
            : built;

          if (built.advancePaid > 0 && !mergedDraft.doc_type) {
            const verifyRes = await verifyCopilotPaymentScreenshot({
              imageData: img ?? null,
              paymentMode: built.advanceMode ?? "UPI",
              expectedAmount: built.advancePaid,
              propertyId: concretePropertyId,
              userEmail: authUser?.email ?? null,
              extractOcr: ({ imageData }) => extractOcrFn({ data: { imageData } }) as any,
            });
            if (isStale()) return;
            if (verifyRes.needsScreenshot) {
              nextPreview = {
                ...nextPreview,
                needsPaymentScreenshot: true,
                attachedPaymentImage: null,
                advanceVerification: verifyRes,
              };
              extraReplyNote = ` ${verifyRes.promptMessage || COPILOT_MISSING_SCREENSHOT_PROMPT}`;
            } else {
              nextPreview = {
                ...nextPreview,
                needsPaymentScreenshot: false,
                attachedPaymentImage: img ?? null,
                advanceVerification: verifyRes,
              };
              if (verifyRes.advisoryWarning) {
                extraReplyNote = ` ⚠️ ${verifyRes.advisoryWarning}`;
              }
            }
          }

          preview = nextPreview;
        } catch (e: any) {
          if (isStale()) return;
          push({ role: "assistant", text: e?.message ?? `Couldn't verify booking: ${e}` });
          return;
        }
      }
      if (isStale()) return;
      const dupNote = preview?.duplicates?.length ? " Note: an active booking already exists for this guest on overlapping dates. You can review it or proceed anyway." : "";
      push({ role: "assistant", text: (r.reply || (preview ? "Here's the booking. Tap Confirm to create." : "Okay.")) + extraReplyNote + dupNote, preview, status: preview ? "pending" : undefined });
    } catch (e: any) {
      if (isStale()) return;
      push({ role: "assistant", text: `Sorry, something went wrong: ${e?.message ?? "try again"}` });
    } finally {
      if (requestIdRef.current === myReqId) {
        setThinking(false);
        abortControllerRef.current = null;
      }
    }
  }, [parse, extractOcrFn, authUser?.email, activePropertyId, activeProperty?.name, activeProperty?.booking_prefix, roomCategoryNames.join("|")]);

  const editLastUserMessage = useCallback(async (newText: string) => {
    const state = getLastUserMessageEditState(messagesRef.current, thinkingRef.current);
    if (!state.canEdit || !state.lastUserMessageId) return false;
    const idx = messagesRef.current.findIndex((m) => m.id === state.lastUserMessageId);
    if (idx === -1) return false;
    const target = messagesRef.current[idx];
    const trimmed = newText.trim();
    if (!trimmed && !target.image) return false;
    const priorMessages = messagesRef.current.slice(0, idx);
    const restoredDraft = target.snapshot ? target.snapshot.draft : null;
    const restoredActive = target.snapshot ? target.snapshot.active : null;
    setDraft(restoredDraft);
    setActive(restoredActive);
    await sendMessage(trimmed, target.image ?? null, {
      baseMessages: priorMessages,
      baseDraft: restoredDraft,
      baseActive: restoredActive,
    });
    return true;
  }, [sendMessage]);

  /** Resolve target booking, then show an update preview card. */
  const runUpdate = async (u: CopilotUpdate, reply?: string, isStale?: () => boolean) => {
    let id = active?.id ?? null;
    const concreteProp = activePropertyId !== "all" ? activePropertyId : undefined;
    if (u.target) {
      const m = await findCopilotMatches(u.target, concreteProp);
      if (isStale?.()) return;
      if (m.length === 0) { push({ role: "assistant", text: `I couldn't find an open booking for "${u.target}".` }); return; }
      if (m.length > 1) { push({ role: "assistant", text: "Which booking? Tap one:", matches: m, pendingUpdate: u }); return; }
      id = m[0].id;
    }
    if (!id) { push({ role: "assistant", text: "Which booking should I change? Tell me the guest name or mobile number." }); return; }
    try {
      const pv = await buildUpdatePreview(id, u);
      if (isStale?.()) return;
      setActive({ id, label: pv.label });
      push({ role: "assistant", text: reply || "Here are the changes. Tap Confirm to apply.", update: pv, status: "pending" });
    } catch (e: any) {
      if (isStale?.()) return;
      push({ role: "assistant", text: e?.message ?? "Couldn't prepare that change." });
    }
  };

  const opPreview = async (id: string, o: CopilotOp, reply?: string, imageData?: string | null, isStale?: () => boolean) => {
    try {
      let op: CopilotStayOp;
      switch (o.kind) {
        case "check_in":
          op = await buildCheckInPreview(id);
          break;
        case "check_out":
          op = await buildCheckOutPreview(id);
          break;
        case "payment": {
          if (activePropertyId === "all") {
            throw new Error("Please select a specific property before recording a payment.");
          }
          const payImg = o.image_data ?? imageData ?? null;
          const verification = await verifyCopilotPaymentScreenshot({
            imageData: payImg,
            paymentMode: o.mode ?? "UPI",
            expectedAmount: Number(o.amount ?? 0),
            propertyId: activePropertyId,
            userEmail: authUser?.email ?? null,
            extractOcr: ({ imageData }) => extractOcrFn({ data: { imageData } }) as any,
          });
          op = await buildPaymentPreview(
            id,
            o.amount ?? null,
            o.mode ?? null,
            o.utr ?? null,
            payImg,
            verification,
          );
          if (verification.needsScreenshot && !isSuperAdminPaymentEmail(authUser?.email)) {
            reply = verification.promptMessage || COPILOT_MISSING_SCREENSHOT_PROMPT;
          } else if (verification.advisoryWarning) {
            reply = `${reply || "Please review and confirm."} ⚠️ ${verification.advisoryWarning}`;
          }
          break;
        }
        case "guest_id_doc":
          op = await buildGuestIdPreview(id, {
            doc_type: o.doc_type,
            doc_number: o.doc_number,
            guest_name: o.guest_name,
            address: o.address,
            side: o.side,
            imageData: o.image_data ?? imageData ?? null,
          });
          break;
        case "room_shift":
          op = await buildRoomShiftPreview(id, {
            targetRoom: o.target_room,
            currentRoom: o.current_room,
            propertyId: activePropertyId !== "all" ? activePropertyId : undefined,
          });
          break;
        case "extend_stay":
          op = await buildExtendStayPreview(id, { additionalNights: o.additional_nights, newCheckoutDate: o.new_checkout_date });
          break;
        case "folio_charge":
          op = await buildFolioChargePreview(id, { amount: o.amount, description: o.description, category: o.category });
          break;
        case "apply_discount":
          op = await buildDiscountPreview(id, { discountAmount: o.discount_amount, discountPercent: o.discount_percent });
          break;
        case "security_deposit_op":
          op = await buildDepositOpPreview(id, { action: o.action, amount: o.amount, mode: o.mode, reason: o.reason });
          break;
        case "cancel_booking":
          op = await buildCancelPreview(id, { reason: o.reason, isNoShow: o.is_no_show });
          break;
        case "whatsapp_share":
          op = await buildWhatsAppSharePreview(id, { shareType: o.share_type, amount: o.amount });
          break;
        case "housekeeping_status":
          if (activePropertyId === "all") {
            throw new Error("Please select a specific property before updating room housekeeping status.");
          }
          op = await buildHousekeepingPreview(o.room_number, o.status, activePropertyId);
          break;
        case "attendance_register":
          if (activePropertyId === "all") {
            throw new Error("Please select a specific hotel property before scanning an attendance register.");
          }
          op = {
            kind: "attendance_register",
            bookingId: "",
            guest_name: "Staff Attendance Register",
            label: activeProperty?.name ? `Property: ${activeProperty.name}` : `Property: ${activePropertyId}`,
            imageData: o.image_data ?? imageData ?? null,
          };
          break;
          break;
        case "food_order":
          if (activePropertyId === "all") {
            throw new Error("Please select a specific property before creating a food order.");
          }
          op = await buildFoodOrderPreview(id, {
            roomNumber: o.room_number,
            items: o.items,
            notes: o.notes,
            propertyId: activePropertyId,
          });
          break;
        case "fabhotels_rate_update":
          if (activePropertyId === "all") {
            throw new Error("Please select a specific property before updating FabHotels rates.");
          }
          op = await buildFabHotelsRateUpdatePreview(o, activePropertyId);
          break;
        case "base_rate_update":
          if (activePropertyId === "all") {
            throw new Error("Please select a specific property before updating base rates.");
          }
          op = await buildBaseRateUpdatePreview(o, activePropertyId);
          break;
        case "date_rate_override":
          if (activePropertyId === "all") {
            throw new Error("Please select a specific property before updating date rate overrides.");
          }
          op = await buildDateRateOverridePreview(o, activePropertyId);
          break;
        case "restore_booking":
          if (activePropertyId === "all") {
            throw new Error("Please select a specific property before restoring a booking.");
          }
          op = await buildRestoreBookingPreview(o.target ?? "", activePropertyId);
          break;
        case "room_maintenance":
          if (activePropertyId === "all") {
            throw new Error("Please select a specific property before blocking or unblocking a room.");
          }
          op = await buildRoomMaintenancePreview(o, activePropertyId);
          break;
        case "force_check_in":
          op = await buildForceCheckInPreview(id, o.reason);
          break;
        case "override_checkout":
          op = await buildOverrideCheckoutPreview(id, o.reason);
          break;
      }
      if (isStale?.()) return;
      if (op.bookingId) {
        setActive({ id: op.bookingId, label: op.label });
      }
      push({ role: "assistant", text: reply || "Please review and confirm.", stay: op, status: "pending" });
    } catch (e: any) {
      if (isStale?.()) return;
      push({ role: "assistant", text: e?.message ?? "Couldn't prepare that." });
    }
  };

  /** Resolve target booking (or room for housekeeping) before showing Action Preview Card. */
  const runOp = async (o: CopilotOp, reply?: string, imageData?: string | null, isStale?: () => boolean) => {
    if (isCopilotAdminOnlyOpKind(o.kind) && !canManage) {
      push({ role: "assistant", text: COPILOT_ADMIN_REQUIRED_MESSAGE });
      return;
    }
    if (
      o.kind === "housekeeping_status" ||
      o.kind === "fabhotels_rate_update" ||
      o.kind === "base_rate_update" ||
      o.kind === "date_rate_override" ||
      o.kind === "restore_booking" ||
      o.kind === "room_maintenance" ||
      o.kind === "attendance_register"
    ) {
      await opPreview("", o, reply, imageData, isStale);
      return;
    }
    const opWithImg: CopilotOp =
      o.kind === "payment" || o.kind === "guest_id_doc"
        ? { ...o, image_data: o.image_data ?? imageData ?? null }
        : o.kind === "food_order"
          ? { ...o, target: o.target ?? (o.room_number ? `Room ${o.room_number}` : null) }
          : o;
    let id = active?.id ?? null;
    if (opWithImg.target) {
      const m = await findCopilotMatches(
        opWithImg.target,
        activePropertyId !== "all" ? activePropertyId : undefined,
      );
      if (isStale?.()) return;
      if (m.length === 0) { push({ role: "assistant", text: `I couldn't find an open booking for "${opWithImg.target}".` }); return; }
      if (m.length > 1) { push({ role: "assistant", text: "Which booking? Tap one:", matches: m, pendingOp: opWithImg }); return; }
      id = m[0].id;
    }
    if (!id) { push({ role: "assistant", text: "Which booking? Tell me the guest name, room or mobile number." }); return; }
    await opPreview(id, opWithImg, reply, imageData, isStale);
  };

  const confirmStay = useCallback(async (
    msgId: string,
    opts: {
      collectedBy: string;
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
      bookingItemId?: string | null;
      roomNumber?: string | null;
    },
  ) => {
    const msg = messages.find((m) => m.id === msgId);
    if (!msg?.stay) return;
    const opRes = await executeStayOp(
      msg.stay,
      { ...opts, userEmail: authUser?.email ?? null, permittedModes: permittedPaymentModes },
      qc,
    );
    const foodOrderResult = (opRes as any)?.foodOrderResult as CopilotFoodOrderResult | undefined;
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              status: "applied",
              bookingId: msg.stay!.bookingId ?? undefined,
              ...(foodOrderResult ? { foodOrderResult } : {}),
            }
          : m,
      ),
    );
    const s = msg.stay;
    const summaryByKind: Record<CopilotStayOp["kind"], string> = {
      check_in: `${s.guest_name} is checked in.`,
      check_out: `${s.guest_name} is checked out.`,
      payment: `Payment recorded for ${s.guest_name}.`,
      guest_id_doc: s.kind === "guest_id_doc"
        ? `Attached ${opts.docType || s.doc_type} (${opts.side || s.side}) for ${opts.guestName || s.guest_name}.`
        : "Guest ID attached.",
      room_shift: s.kind === "room_shift"
        ? `Shifted ${s.guest_name} to Room ${s.options.find((o) => o.id === (opts.targetRoomId ?? s.toRoomId))?.room_number ?? s.toRoomNumber ?? "assigned"}.`
        : "Room shifted.",
      extend_stay: s.kind === "extend_stay" ? `Stay updated for ${s.guest_name} through ${s.newCheckOut}.` : "Stay updated.",
      folio_charge: s.kind === "folio_charge" ? `Posted ₹${s.amount.toLocaleString("en-IN")} (${s.description}) to ${s.guest_name}'s folio.` : "Charge posted.",
      apply_discount: s.kind === "apply_discount" ? `Applied ₹${s.newDiscount.toLocaleString("en-IN")} discount for ${s.guest_name}.` : "Discount applied.",
      security_deposit_op: s.kind === "security_deposit_op"
        ? `${s.action === "claim" ? "Claimed incidentals" : "Refunded security deposit"} (₹${s.amount.toLocaleString("en-IN")}) for ${s.guest_name}.`
        : "Security deposit processed.",
      housekeeping_status: s.kind === "housekeeping_status" ? `Room ${s.roomNumber} marked ${s.nextStatusLabel}.` : "Housekeeping updated.",
      cancel_booking: s.kind === "cancel_booking" ? `${s.guest_name}'s booking marked ${s.isNoShow ? "No-Show" : "Cancelled"}.` : "Booking cancelled.",
      whatsapp_share: `Prepared WhatsApp dispatch for ${s.guest_name}.`,
      food_order: s.kind === "food_order" ? `Food order posted to folio for ${s.guest_name} (Room ${s.room_number || "—"}) · ₹${Math.round(s.total)}.` : "Food order posted.",
      fabhotels_rate_update: s.kind === "fabhotels_rate_update" ? `Saved FabHotels tariff for ${s.room_type} (${s.start_date} → ${s.end_date}).` : "FabHotels tariff updated.",
      base_rate_update: s.kind === "base_rate_update" ? `Updated base rates for ${s.room_type}.` : "Base rates updated.",
      date_rate_override: s.kind === "date_rate_override" ? `Applied ₹${s.rate.toLocaleString("en-IN")} rate override for ${s.room_type}.` : "Date rate override applied.",
      restore_booking: `Restored booking for ${s.guest_name} from Recycle Bin.`,
      room_maintenance: s.kind === "room_maintenance" ? `Blocked Room ${s.roomNumber} (${s.start_date} → ${s.end_date}) for maintenance.` : "Room blocked for maintenance.",
      force_check_in: `${s.guest_name} checked in (Force Check-In audited).`,
      override_checkout: `${s.guest_name} checked out (Balance-due override audited).`,
      attendance_register: "Attendance register updated.",
    };
    push({ role: "assistant", text: summaryByKind[s.kind] });
  }, [messages, qc]);

  const pickMatch = useCallback(async (msgId: string, b: CopilotMatch) => {
    const msg = messages.find((m) => m.id === msgId);
    setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, matches: [b], status: "applied" } : m)));
    setActive({ id: b.id, label: bookingLabel(b) });
    if (msg?.pendingOp) { setThinking(true); try { await opPreview(b.id, msg.pendingOp); } finally { setThinking(false); } return; }
    if (!msg?.pendingUpdate) return;
    setThinking(true);
    try {
      const pv = await buildUpdatePreview(b.id, { ...msg.pendingUpdate, target: null });
      push({ role: "assistant", text: "Here are the changes. Tap Confirm to apply.", update: pv, status: "pending" });
    } catch (e: any) { push({ role: "assistant", text: e?.message ?? "Couldn't prepare that change." }); }
    finally { setThinking(false); }
  }, [messages]);

  const confirmUpdate = useCallback(async (id: string) => {
    const msg = messages.find((m) => m.id === id);
    if (!msg?.update) return;
    await applyCopilotUpdate(msg.update, qc);
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, status: "applied", bookingId: msg.update!.bookingId } : m)));
    push({ role: "assistant", text: `Updated ${msg.update.guest_name}'s booking.` });
  }, [messages, qc]);

  const confirmPreview = useCallback(async (id: string, opts?: { allowZeroAdvanceFallback?: boolean; superAdminConfirmNoScreenshot?: boolean }) => {
    const msg = messages.find((m) => m.id === id);
    if (!msg?.preview) return;
    const effectivePreview: CopilotPreviewWithDoc = opts?.allowZeroAdvanceFallback
      ? {
          ...msg.preview,
          advancePaid: 0,
          balanceDue: msg.preview.grandTotal ?? msg.preview.total ?? 0,
          needsPaymentScreenshot: false,
        }
      : opts?.superAdminConfirmNoScreenshot
        ? {
            ...msg.preview,
            needsPaymentScreenshot: false,
            advanceVerification: undefined,
          }
        : msg.preview;
    const b = await createCopilotBooking(effectivePreview, {
      allowZeroAdvanceFallback: opts?.allowZeroAdvanceFallback,
      superAdminConfirmNoScreenshot: opts?.superAdminConfirmNoScreenshot,
      userEmail: authUser?.email ?? null,
      creatorUsername: (authUser?.user_metadata as any)?.username ?? null,
      permittedModes: permittedPaymentModes,
      extractOcr: ({ imageData }) => extractOcrFn({ data: { imageData } }) as any,
    });
    if (b?.booking_reference && lastInteractionIdRef.current) {
      const iid = lastInteractionIdRef.current;
      lastInteractionIdRef.current = null;
      void markBookingRef({ data: { interaction_id: iid, booking_reference: b.booking_reference } }).catch(() => {});
    }
    let docAttachedNote = "";
    const idDoc = msg.preview.attachedIdDoc;
    if (idDoc?.imageData && b?.id) {
      try {
        const side = idDoc.side === "back" ? "back" : "front";
        const file = dataUrlToFile(idDoc.imageData, `walkin-${side}.jpg`);
        const notes = [
          idDoc.guestName && `Name: ${idDoc.guestName}`,
          idDoc.docNumber && `ID: ${idDoc.docNumber}`,
          idDoc.address && `Address: ${idDoc.address}`,
        ]
          .filter(Boolean)
          .join(" | ");
        await attachGuestDocumentSide({
          bookingId: b.id,
          customerId: (b as any).customer_id ?? null,
          docType: idDoc.docType || "Aadhaar",
          side,
          file,
          notes: notes || undefined,
          uploadedByName: "Front Desk",
          source: "copilot",
        });
        docAttachedNote = ` Attached ${idDoc.docType || "ID"} (${side}).`;
      } catch {
        docAttachedNote = " (ID upload skipped — please attach from Guest Documents.)";
      }
    }
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, status: "created", bookingId: b.id } : m)));
    setDraft(null);
    setActive({ id: b.id, label: bookingLabel(b as any) });
    push({ role: "assistant", text: `Booking created for ${b.guest_name}.${docAttachedNote} You can now ask me to change its rate, early check-in, late checkout or dates.` });
    return b;
  }, [messages]);

  const dismissPreview = useCallback((id: string) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, status: "dismissed" } : m)));
  }, []);

  const clearSession = useCallback(() => {
    try { localStorage.removeItem(sessionKey); } catch {}
    setMessages([]);
    setDraft(null);
    setActive(null);
  }, [sessionKey]);

  const speechSupported =
    typeof window !== "undefined" &&
    !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  const startListening = useCallback(
    (onUpdate: (transcript: string, isFinal: boolean) => void) => {
      const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SR) return false;
      try {
        if (recRef.current) {
          recRef.current.abort();
        }
      } catch {}

      const rec = new SR();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = false;
      let accumulatedFinal = "";

      rec.onresult = (e: any) => {
        let interimText = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          const transcript = r[0]?.transcript || "";
          if (r.isFinal) {
            accumulatedFinal += (accumulatedFinal ? " " : "") + transcript.trim();
          } else {
            interimText += (interimText ? " " : "") + transcript.trim();
          }
        }
        const rawCombined = `${accumulatedFinal} ${interimText}`.trim();
        const sanitized = cleanVoiceTranscript(rawCombined);
        setInterim(sanitized);
        onUpdate(sanitized, false);
      };

      rec.onend = () => {
        setListening(false);
        setInterim("");
        const sanitizedFinal = cleanVoiceTranscript(accumulatedFinal);
        if (sanitizedFinal) {
          onUpdate(sanitizedFinal, true);
        }
      };

      rec.onerror = () => {
        setListening(false);
        setInterim("");
      };

      recRef.current = rec;
      rec.start();
      setListening(true);
      return true;
    },
    [lang],
  );

  const stopListening = useCallback(() => recRef.current?.stop(), []);

  const setActiveBooking = useCallback((id: string, label: string) => setActive({ id, label }), []);

  return { active, setActiveBooking, voiceOn, setVoiceOn, speak, messages, lang, setLang, listening, thinking, interim, sendMessage, stopThinking, editLastUserMessage, confirmPreview, dismissPreview, confirmUpdate, confirmStay, pickMatch, clearSession, speechSupported, startListening, stopListening };
}
