import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { copilotParse, type CopilotDraft, type CopilotActive, type CopilotUpdate, type CopilotOp } from "@/lib/copilot.functions";
import { buildCheckInPreview, buildCheckOutPreview, buildPaymentPreview, executeStayOp, type CopilotStayOp } from "@/lib/copilot-stay-ops";
import { buildUpdatePreview, applyCopilotUpdate, findCopilotMatches, bookingLabel, type CopilotMatch, type CopilotUpdatePreview } from "@/lib/copilot-update";
import { useQueryClient } from "@tanstack/react-query";
import { buildCopilotPreview, createCopilotBooking, parseBookingText, type CopilotPreview } from "@/lib/copilot-booking";
import { toLocalYMD } from "@/lib/utils";

export type CopilotLang = "en-IN" | "te-IN" | "hi-IN";
export type CopilotMessage = {
  id: string; role: "user" | "assistant"; text: string; at: number;
  preview?: CopilotPreview; bookingId?: string; status?: "pending" | "created" | "dismissed" | "applied";
  update?: CopilotUpdatePreview; matches?: CopilotMatch[]; pendingUpdate?: CopilotUpdate;
  stay?: CopilotStayOp; pendingOp?: CopilotOp;
};

export const COPILOT_SESSION_KEY = "heos-copilot-session-v1";
const KEY = COPILOT_SESSION_KEY;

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
    at: typeof m.at === "number" ? m.at : Date.now(),
    preview,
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
): HydratedCopilotSession {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return { messages: [] };
  try {
    const raw = store.getItem(KEY);
    if (!raw) return { messages: [] };
    const s = JSON.parse(raw);
    if (!s || typeof s !== "object") {
      try { store.removeItem(KEY); } catch {}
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
    try { store.removeItem(KEY); } catch {}
    return { messages: [] };
  }
}

/** Single active conversation, stored in this browser only. */
export function useCopilotChat() {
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
  const [voiceOn, setVoiceOn] = useState(false);
  const langRef = useRef(lang); langRef.current = lang;
  const voiceRef = useRef(voiceOn); voiceRef.current = voiceOn;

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
    const s = loadCopilotSession();
    if (s.messages.length > 0) setMessages(s.messages);
    if (s.lang) setLang(s.lang);
    if (s.draft !== undefined) setDraft(s.draft);
    if (s.active !== undefined) setActive(s.active);
    if (typeof s.voiceOn === "boolean") setVoiceOn(s.voiceOn);
    loaded.current = true;
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    try { localStorage.setItem(KEY, JSON.stringify({ messages, lang, draft, active, voiceOn })); } catch {}
  }, [messages, lang, draft, active, voiceOn]);

  const push = (m: Omit<CopilotMessage, "id" | "at">) => {
    setMessages((prev) => [...prev, { ...m, id: makeId(), at: Date.now() }]);
    if (m.role === "assistant" && voiceRef.current) speak(m.text);
  };

  const sendMessage = useCallback(async (text: string) => {
    const t = text.trim();
    if (!t || thinking) return;
    const user: CopilotMessage = { id: makeId(), role: "user", text: t, at: Date.now() };
    const history = [...messages, user].map((m) => ({ role: m.role, text: m.text }));
    setMessages((m) => [...m, user]);
    setThinking(true);
    try {
      const r: any = await parse({ data: { turns: history, today: toLocalYMD(), draft, active } });
      if (r.query) {
        const { answerCopilotQuery } = await import("@/lib/copilot-queries");
        const a = await answerCopilotQuery(r.query);
        if (a.bookingId && a.label) setActive({ id: a.bookingId, label: a.label });
        push({ role: "assistant", text: a.text, bookingId: a.bookingId, status: a.bookingId ? "applied" : undefined });
        return;
      }
      if (r.op) { await runOp(r.op, r.reply); return; }
      if (r.intent === "update" && r.update) {
        await runUpdate(r.update, r.reply);
        return;
      }
      const localParsed = parseBookingText(t, { today: toLocalYMD() });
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
            security_deposit: r.draft.security_deposit ?? localParsed.security_deposit ?? 0,
            advance_paid: r.draft.advance_paid ?? localParsed.advance_paid ?? 0,
            advance_mode: r.draft.advance_mode ?? localParsed.advance_mode ?? null,
          }
        : null;
      setDraft(mergedDraft);
      const isReady = !!(r.ready || (mergedDraft?.guest_name && mergedDraft?.phone?.length === 10 && mergedDraft?.legs?.length));
      let preview: CopilotPreview | undefined;
      if (isReady && mergedDraft) {
        try { preview = await buildCopilotPreview(mergedDraft); } catch (e: any) {
          push({ role: "assistant", text: `Couldn't check availability: ${e?.message ?? e}` });
        }
      }
      const dupNote = preview?.duplicates?.length ? " Note: an active booking already exists for this guest on overlapping dates. You can review it or proceed anyway." : "";
      push({ role: "assistant", text: (r.reply || (preview ? "Here's the booking. Tap Confirm to create." : "Okay.")) + dupNote, preview, status: preview ? "pending" : undefined });
    } catch (e: any) {
      push({ role: "assistant", text: `Sorry, something went wrong: ${e?.message ?? "try again"}` });
    } finally {
      setThinking(false);
    }
  }, [messages, draft, active, thinking, parse]);

  /** Resolve target booking, then show an update preview card. */
  const runUpdate = async (u: CopilotUpdate, reply?: string) => {
    let id = active?.id ?? null;
    if (u.target) {
      const m = await findCopilotMatches(u.target);
      if (m.length === 0) { push({ role: "assistant", text: `I couldn't find an open booking for "${u.target}".` }); return; }
      if (m.length > 1) { push({ role: "assistant", text: "Which booking? Tap one:", matches: m, pendingUpdate: u }); return; }
      id = m[0].id;
    }
    if (!id) { push({ role: "assistant", text: "Which booking should I change? Tell me the guest name or mobile number." }); return; }
    try {
      const pv = await buildUpdatePreview(id, u);
      setActive({ id, label: pv.label });
      push({ role: "assistant", text: reply || "Here are the changes. Tap Confirm to apply.", update: pv, status: "pending" });
    } catch (e: any) { push({ role: "assistant", text: e?.message ?? "Couldn't prepare that change." }); }
  };

  const opPreview = async (id: string, o: CopilotOp, reply?: string) => {
    try {
      const op = o.kind === "check_in" ? await buildCheckInPreview(id) : o.kind === "check_out" ? await buildCheckOutPreview(id) : await buildPaymentPreview(id, o.amount ?? null, o.mode ?? null, o.utr ?? null);
      setActive({ id, label: op.label });
      push({ role: "assistant", text: reply || "Please review and confirm.", stay: op, status: "pending" });
    } catch (e: any) { push({ role: "assistant", text: e?.message ?? "Couldn't prepare that." }); }
  };

  /** Resolve target booking for check-in / check-out / payment. */
  const runOp = async (o: CopilotOp, reply?: string) => {
    let id = active?.id ?? null;
    if (o.target) {
      const m = await findCopilotMatches(o.target);
      if (m.length === 0) { push({ role: "assistant", text: `I couldn't find an open booking for "${o.target}".` }); return; }
      if (m.length > 1) { push({ role: "assistant", text: "Which booking? Tap one:", matches: m, pendingOp: o }); return; }
      id = m[0].id;
    }
    if (!id) { push({ role: "assistant", text: "Which booking? Tell me the guest name, room or mobile number." }); return; }
    await opPreview(id, o, reply);
  };

  const confirmStay = useCallback(async (msgId: string, opts: { collectedBy: string; rooms?: Record<string, string>; overrideDocs?: boolean; settleMode?: string }) => {
    const msg = messages.find((m) => m.id === msgId);
    if (!msg?.stay) return;
    await executeStayOp(msg.stay, opts, qc);
    setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, status: "applied", bookingId: msg.stay!.bookingId } : m)));
    const s = msg.stay;
    push({ role: "assistant", text: s.kind === "check_in" ? `${s.guest_name} is checked in.` : s.kind === "check_out" ? `${s.guest_name} is checked out.` : `Payment recorded for ${s.guest_name}.` });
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

  const confirmPreview = useCallback(async (id: string) => {
    const msg = messages.find((m) => m.id === id);
    if (!msg?.preview) return;
    const b = await createCopilotBooking(msg.preview);
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, status: "created", bookingId: b.id } : m)));
    setDraft(null);
    setActive({ id: b.id, label: bookingLabel(b as any) });
    push({ role: "assistant", text: `Booking created for ${b.guest_name}. You can now ask me to change its rate, early check-in, late checkout or dates.` });
    return b;
  }, [messages]);

  const dismissPreview = useCallback((id: string) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, status: "dismissed" } : m)));
  }, []);

  const clearSession = useCallback(() => {
    try { localStorage.removeItem(KEY); } catch {}
    setMessages([]);
    setDraft(null);
    setActive(null);
  }, []);

  const speechSupported =
    typeof window !== "undefined" &&
    !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  const startListening = useCallback((onFinal: (t: string) => void) => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return false;
    const rec = new SR();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    let finalText = "";
    rec.onresult = (e: any) => {
      let inter = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else inter += r[0].transcript;
      }
      setInterim(finalText + inter);
    };
    rec.onend = () => {
      setListening(false);
      setInterim("");
      if (finalText.trim()) onFinal(finalText.trim());
    };
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    rec.start();
    setListening(true);
    return true;
  }, [lang]);

  const stopListening = useCallback(() => recRef.current?.stop(), []);

  const setActiveBooking = useCallback((id: string, label: string) => setActive({ id, label }), []);

  return { active, setActiveBooking, voiceOn, setVoiceOn, speak, messages, lang, setLang, listening, thinking, interim, sendMessage, confirmPreview, dismissPreview, confirmUpdate, confirmStay, pickMatch, clearSession, speechSupported, startListening, stopListening };
}
