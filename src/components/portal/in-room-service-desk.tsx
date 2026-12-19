import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  CheckCircle2,
  Clock,
  Droplets,
  Info,
  Loader2,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  Phone,
  Send,
  Sparkles,
  Thermometer,
  Tv,
  UtensilsCrossed,
  Volume2,
  VolumeX,
  Wifi,
  Wrench,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  GUEST_SERVICE_CATALOG,
  type RoomGuideNotes,
} from "@/lib/guest-service-desk";
import { submitRoomServiceRequest } from "@/lib/portal.functions";
import { guestConciergeTurn } from "@/lib/guest-concierge.functions";
import { GuestStayFeedback } from "@/components/portal/guest-stay-feedback";
import {
  CONCIERGE_LANGS,
  speakConciergeReply,
  stopConciergeSpeech,
  useConciergeVoice,
  type ConciergeLang,
} from "@/lib/voice-speech";

interface Props {
  propertyId: string;
  roomToken: string;
  roomNumber: string;
  roomType?: string;
  guideNotes?: RoomGuideNotes | null;
  receptionPhone?: string | null;
}

interface ChatEntry {
  id: string;
  role: "guest" | "assistant";
  text: string;
  statuses?: { label: string; status: string; slaLabel: string | null }[];
  foodMenuUrl?: string | null;
  pendingConfirmation?: {
    itemKey: string;
    label: string;
    quantity: number;
    department: string;
    slaMinutes: number;
    note: string | null;
  } | null;
}

export function InRoomServiceDesk({
  propertyId,
  roomToken,
  roomNumber,
  roomType,
  guideNotes,
  receptionPhone,
}: Props) {
  const submitFn = useServerFn(submitRoomServiceRequest);
  const conciergeFn = useServerFn(guestConciergeTurn);

  const [note, setNote] = useState("");
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const [checkoutConfirmOpen, setCheckoutConfirmOpen] = useState(false);
  const [lateCheckoutOpen, setLateCheckoutOpen] = useState(false);
  const [lateCheckoutTime, setLateCheckoutTime] = useState("1:00 PM");
  const [lateCheckoutCustomTime, setLateCheckoutCustomTime] = useState("");
  const [lateCheckoutNote, setLateCheckoutNote] = useState("");
  const confirmingRef = useRef(false);
  const foodMenuHref = `/order-food?property=${encodeURIComponent(propertyId)}&room=${encodeURIComponent(roomNumber)}&source=room_qr`;
  const [lastSubmitted, setLastSubmitted] = useState<{
    label: string;
    department: string;
    slaMinutes: number;
  } | null>(null);

  // Multilingual Voice & Chat Concierge (session/component state only)
  const [lang, setLang] = useState<ConciergeLang>("en-IN");
  const [voiceReplyOn, setVoiceReplyOn] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [messages, setMessages] = useState<ChatEntry[]>([
    {
      id: "welcome",
      role: "assistant",
      text: `Hello! Ask me about Room ${roomNumber} (Wi-Fi, AC, hot water), request amenities, or check your request status.`,
    },
  ]);

  const voice = useConciergeVoice(lang);

  const handleRequest = async (
    key: string,
    quantity = 1,
    customNote?: string | null,
    requestSource: "guest_qr" | "guest_chat" | "guest_voice" = "guest_qr",
    priority: "normal" | "high" | "urgent" = "normal",
  ) => {
    if (confirmingRef.current) return;
    confirmingRef.current = true;
    setSubmittingKey(key);
    try {
      const res = (await submitFn({
        data: {
          roomToken,
          itemKey: key,
          quantity,
          notes: (customNote ?? note).trim() || undefined,
          requestSource,
          priority,
        },
      })) as { ok: boolean; label: string; department: string; slaMinutes: number };
      setLastSubmitted({
        label: res.label,
        department: res.department,
        slaMinutes: res.slaMinutes,
      });
      if (!customNote) setNote("");
      toast.success(`${res.label} sent to ${res.department} (ETA ~${res.slaMinutes} min)`);
      return res;
    } catch (e: any) {
      toast.error(e?.message ?? "Could not submit service request");
      return null;
    } finally {
      setSubmittingKey(null);
      confirmingRef.current = false;
    }
  };

  const sendConciergeMessage = async (rawText: string, viaVoice = false) => {
    const clean = rawText.trim();
    if (!clean || chatBusy) return;
    const guestMsg: ChatEntry = { id: `g-${Date.now()}`, role: "guest", text: clean };
    setMessages((prev) => [...prev, guestMsg]);
    setChatInput("");
    setChatBusy(true);
    try {
      const res = (await conciergeFn({
        data: { roomToken, message: clean, lang },
      })) as {
        reply: string;
        statuses?: { label: string; status: string; slaLabel: string | null }[];
        foodMenuUrl?: string | null;
        pendingConfirmation?: ChatEntry["pendingConfirmation"];
      };
      const assistantMsg: ChatEntry = {
        id: `a-${Date.now()}`,
        role: "assistant",
        text: res.reply,
        statuses: res.statuses,
        foodMenuUrl: res.foodMenuUrl ?? null,
        pendingConfirmation: res.pendingConfirmation
          ? { ...res.pendingConfirmation, note: viaVoice ? clean : res.pendingConfirmation.note }
          : null,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      if (voiceReplyOn) speakConciergeReply(res.reply, lang);
    } catch (e: any) {
      const fallbackText =
        e?.message || "I couldn't reach the assistant right now. You can use the 1-tap options below.";
      setMessages((prev) => [
        ...prev,
        { id: `a-err-${Date.now()}`, role: "assistant", text: fallbackText },
      ]);
    } finally {
      setChatBusy(false);
    }
  };

  const hasGuide = Boolean(
    guideNotes &&
      (guideNotes.wifi_ssid ||
        guideNotes.wifi_password ||
        guideNotes.tv_instructions ||
        guideNotes.ac_notes ||
        guideNotes.hot_water ||
        guideNotes.checkout_note ||
        guideNotes.custom_notes),
  );

  const hkItems = GUEST_SERVICE_CATALOG.filter((i) => i.department === "Housekeeping");
  const maintItems = GUEST_SERVICE_CATALOG.filter((i) => i.department === "Maintenance");

  return (
    <div className="space-y-4">
      {/* 1. Multilingual Guest Voice & Chat Concierge */}
      <Card className="p-5 space-y-3 border-gold/40">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-gold" /> Room {roomNumber} AI Concierge
            </h3>
            <p className="text-[11px] text-muted-foreground">
              Speak or type in English, తెలుగు, or हिन्दी.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {CONCIERGE_LANGS.map((l) => (
              <button
                key={l.value}
                type="button"
                onClick={() => setLang(l.value)}
                className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors ${
                  lang === l.value
                    ? "bg-gold text-charcoal border-gold"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {l.label}
              </button>
            ))}
            <button
              type="button"
              aria-label={voiceReplyOn ? "Mute spoken replies" : "Speak replies aloud"}
              onClick={() => {
                const next = !voiceReplyOn;
                setVoiceReplyOn(next);
                if (!next) stopConciergeSpeech();
              }}
              className={`p-1.5 rounded border text-xs ${
                voiceReplyOn ? "border-gold text-gold" : "border-border text-muted-foreground"
              }`}
              title={voiceReplyOn ? "Spoken replies on" : "Spoken replies off"}
            >
              {voiceReplyOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        <div className="max-h-64 overflow-y-auto space-y-2 rounded-md border border-border/60 bg-secondary/20 p-3">
          {messages.map((m) => (
            <div key={m.id} className={m.role === "guest" ? "flex justify-end" : "flex justify-start"}>
              <div
                className={`max-w-[88%] rounded-xl px-3 py-2 text-xs space-y-2 ${
                  m.role === "guest"
                    ? "bg-primary text-primary-foreground"
                    : "bg-card border border-border text-foreground"
                }`}
              >
                <div className="whitespace-pre-line">{m.text}</div>

                {m.statuses && m.statuses.length > 0 && (
                  <div className="space-y-1 pt-1 border-t border-border/50">
                    {m.statuses.map((s, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium">{s.label}</span>
                        <span className="text-muted-foreground">
                          {s.status}{s.slaLabel ? ` · ${s.slaLabel}` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {m.foodMenuUrl && (
                  <div className="pt-1">
                    <a
                      href={m.foodMenuUrl}
                      className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-medium gold-gradient text-charcoal hover:opacity-90"
                    >
                      <UtensilsCrossed className="h-3 w-3" /> Open Food Menu (Room {roomNumber})
                    </a>
                  </div>
                )}

                {m.pendingConfirmation && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      disabled={submittingKey !== null}
                      onClick={async () => {
                        const pc = m.pendingConfirmation!;
                        const ok = await handleRequest(
                          pc.itemKey,
                          pc.quantity,
                          pc.note,
                          voiceReplyOn ? "guest_voice" : "guest_chat",
                        );
                        if (ok) {
                          setMessages((prev) =>
                            prev.map((x) =>
                              x.id === m.id
                                ? {
                                    ...x,
                                    pendingConfirmation: null,
                                    text: `Confirmed! ${ok.label} sent to ${ok.department} (Target: ${ok.slaMinutes} min).`,
                                  }
                                : x,
                            ),
                          );
                        }
                      }}
                      className="h-7 px-2.5 text-[11px] gold-gradient text-charcoal"
                    >
                      {submittingKey ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : null}
                      Confirm &amp; Send
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-[11px]"
                      onClick={() =>
                        setMessages((prev) =>
                          prev.map((x) => (x.id === m.id ? { ...x, pendingConfirmation: null } : x)),
                        )
                      }
                    >
                      Cancel
                    </Button>
                  </div>
                )}
              </div>
            </div>
          ))}
          {chatBusy && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-gold" /> Thinking…
            </div>
          )}
        </div>

        {voice.listening && (
          <div className="text-[11px] text-gold flex items-center gap-1.5">
            <Loader2 className="h-3 w-3 animate-spin" /> Listening ({lang})… {voice.interim}
          </div>
        )}
        {voice.micError && (
          <div className="text-[11px] text-amber-500">{voice.micError}</div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendConciergeMessage(chatInput, false);
          }}
          className="flex items-center gap-2"
        >
          <Input
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder="Ask about Wi-Fi, request towels, or check status…"
            className="text-xs flex-1"
            disabled={chatBusy}
          />
          {voice.supported && (
            <Button
              type="button"
              size="icon"
              variant={voice.listening ? "destructive" : "outline"}
              onClick={() => {
                if (voice.listening) {
                  voice.stopListening();
                } else {
                  voice.startListening((transcript) => {
                    void sendConciergeMessage(transcript, true);
                  });
                }
              }}
              aria-label={voice.listening ? "Stop voice input" : "Start voice input"}
              title={voice.listening ? "Stop listening" : "Speak request"}
            >
              {voice.listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </Button>
          )}
          <Button type="submit" size="icon" disabled={chatBusy || !chatInput.trim()} className="gold-gradient text-charcoal">
            <Send className="h-4 w-4" />
          </Button>
        </form>
        {receptionPhone && (
          <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
            <Phone className="h-3 w-3 text-gold" /> Need Reception?{" "}
            <a href={`tel:${receptionPhone}`} className="underline text-gold">{receptionPhone}</a>
          </div>
        )}
      </Card>

      {/* 2. Room Guide */}
      {hasGuide && guideNotes && (
        <Card className="p-5 space-y-3 border-gold/30">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-base flex items-center gap-2">
              <Info className="h-4 w-4 text-gold" /> Room {roomNumber} Guide
            </h3>
            {roomType && (
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
                {roomType}
              </span>
            )}
          </div>
          <div className="grid sm:grid-cols-2 gap-2.5 text-xs">
            {(guideNotes.wifi_ssid || guideNotes.wifi_password) && (
              <div className="rounded-md border border-border bg-secondary/30 p-2.5 space-y-0.5">
                <div className="font-medium flex items-center gap-1.5 text-foreground">
                  <Wifi className="h-3.5 w-3.5 text-gold" /> Wi-Fi
                </div>
                {guideNotes.wifi_ssid && <div>Network: <span className="font-mono">{guideNotes.wifi_ssid}</span></div>}
                {guideNotes.wifi_password && <div>Password: <span className="font-mono">{guideNotes.wifi_password}</span></div>}
              </div>
            )}
            {guideNotes.tv_instructions && (
              <div className="rounded-md border border-border bg-secondary/30 p-2.5 space-y-0.5">
                <div className="font-medium flex items-center gap-1.5 text-foreground">
                  <Tv className="h-3.5 w-3.5 text-gold" /> TV &amp; Remote
                </div>
                <div className="text-muted-foreground">{guideNotes.tv_instructions}</div>
              </div>
            )}
            {guideNotes.ac_notes && (
              <div className="rounded-md border border-border bg-secondary/30 p-2.5 space-y-0.5">
                <div className="font-medium flex items-center gap-1.5 text-foreground">
                  <Thermometer className="h-3.5 w-3.5 text-gold" /> AC / Climate
                </div>
                <div className="text-muted-foreground">{guideNotes.ac_notes}</div>
              </div>
            )}
            {guideNotes.hot_water && (
              <div className="rounded-md border border-border bg-secondary/30 p-2.5 space-y-0.5">
                <div className="font-medium flex items-center gap-1.5 text-foreground">
                  <Droplets className="h-3.5 w-3.5 text-gold" /> Hot Water
                </div>
                <div className="text-muted-foreground">{guideNotes.hot_water}</div>
              </div>
            )}
          </div>
          {(guideNotes.checkout_note || guideNotes.custom_notes) && (
            <div className="text-xs text-muted-foreground border-t border-border/50 pt-2 space-y-1">
              {guideNotes.checkout_note && <div>Check-out: {guideNotes.checkout_note}</div>}
              {guideNotes.custom_notes && <div>{guideNotes.custom_notes}</div>}
            </div>
          )}
        </Card>
      )}

      {/* 3. One-Tap Quick Room Service Catalog (Zero-AI Reliable Fallback) */}
      <Card className="p-5 space-y-4">
        <div>
          <h3 className="font-display text-base flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-gold" /> Quick Room Service · Room {roomNumber}
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Tap any item below to send an instant request straight to our team.
          </p>
        </div>

        <Input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional note (e.g. please knock gently, 2 pillows)..."
          className="text-xs"
        />

        {lastSubmitted && (
          <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              <strong>{lastSubmitted.label}</strong> routed to{" "}
              <strong>{lastSubmitted.department}</strong> · Target response{" "}
              {lastSubmitted.slaMinutes} min.
            </span>
          </div>
        )}

        <div className="space-y-3">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2">
              Housekeeping &amp; Amenities
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {hkItems.map((item) => {
                const busy = submittingKey === item.key;
                return (
                  <Button
                    key={item.key}
                    type="button"
                    variant="outline"
                    disabled={submittingKey !== null}
                    onClick={() => void handleRequest(item.key, 1, null, "guest_qr")}
                    className="h-auto py-2.5 px-3 flex items-center justify-between gap-2 text-left hover:border-gold/60"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">{item.label}</div>
                      <div className="text-[10.5px] text-muted-foreground truncate">{item.description}</div>
                    </div>
                    <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Clock className="h-3 w-3 text-gold" />}
                      {item.slaMinutes}m
                    </span>
                  </Button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
              <UtensilsCrossed className="h-3 w-3 text-gold" /> In-Room Dining
            </div>
            <a
              href={foodMenuHref}
              className="flex items-center justify-between gap-3 rounded-md border border-gold/40 bg-gold-soft/15 px-3 py-2.5 text-left hover:border-gold hover:bg-gold-soft/25 transition-colors"
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-foreground">Order Food &amp; Beverages</div>
                <div className="text-[10.5px] text-muted-foreground">
                  Browse live kitchen menu · Room {roomNumber} pre-selected
                </div>
              </div>
              <span className="shrink-0 rounded-full px-2.5 py-1 text-[10.5px] font-medium gold-gradient text-charcoal">
                Open Menu
              </span>
            </a>
          </div>

          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
              <LogOut className="h-3 w-3 text-gold" /> Stay &amp; Check-out Actions
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={submittingKey !== null}
                onClick={() => setCheckoutConfirmOpen(true)}
                className="h-auto py-2.5 px-3 flex items-center justify-between gap-2 text-left hover:border-gold/60"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">Ready to Check Out</div>
                  <div className="text-[10.5px] text-muted-foreground truncate">
                    Notify Front Desk &amp; Housekeeping
                  </div>
                </div>
                <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                  <Clock className="h-3 w-3 text-gold" /> 15m
                </span>
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={submittingKey !== null}
                onClick={() => setLateCheckoutOpen(true)}
                className="h-auto py-2.5 px-3 flex items-center justify-between gap-2 text-left hover:border-gold/60"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">Inform Late Check-out</div>
                  <div className="text-[10.5px] text-muted-foreground truncate">
                    Request extended checkout time
                  </div>
                </div>
                <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                  <Clock className="h-3 w-3 text-gold" /> 15m
                </span>
              </Button>
            </div>
          </div>

          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
              <Wrench className="h-3 w-3" /> Maintenance &amp; Tech Support
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {maintItems.map((item) => {
                const busy = submittingKey === item.key;
                return (
                  <Button
                    key={item.key}
                    type="button"
                    variant="outline"
                    disabled={submittingKey !== null}
                    onClick={() => void handleRequest(item.key, 1, null, "guest_qr")}
                    className="h-auto py-2.5 px-3 flex items-center justify-between gap-2 text-left hover:border-gold/60"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">{item.label}</div>
                      <div className="text-[10.5px] text-muted-foreground truncate">{item.description}</div>
                    </div>
                    <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
                      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Clock className="h-3 w-3 text-gold" />}
                      {item.slaMinutes}m
                    </span>
                  </Button>
                );
              })}
            </div>
          </div>
        </div>
      </Card>

      {/* 4. In-Room Google Review Booster & Private Feedback Interceptor */}
      <GuestStayFeedback roomToken={roomToken} roomNumber={roomNumber} propertyId={propertyId} />

      <Dialog open={checkoutConfirmOpen} onOpenChange={setCheckoutConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-display">Ready to Check Out</DialogTitle>
            <DialogDescription>
              Checking out of Room {roomNumber}? We will notify Front Desk and Housekeeping to inspect the room and prepare your folio.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setCheckoutConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={submittingKey !== null}
              className="gold-gradient text-charcoal"
              onClick={async () => {
                const res = await handleRequest("ready_to_checkout", 1, `Guest ready to check out from Room ${roomNumber}`, "guest_qr", "urgent");
                if (res) setCheckoutConfirmOpen(false);
              }}
            >
              {submittingKey === "ready_to_checkout" ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : null}
              Confirm Check-out Notice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={lateCheckoutOpen} onOpenChange={setLateCheckoutOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-display">Inform Late Check-out</DialogTitle>
            <DialogDescription>
              Select your requested checkout time for Room {roomNumber}. Front Desk will confirm availability and any applicable extension charges.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="flex flex-wrap gap-2">
              {["12:00 PM", "1:00 PM", "2:00 PM", "3:00 PM", "Custom"].map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setLateCheckoutTime(opt)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                    lateCheckoutTime === opt
                      ? "bg-gold text-charcoal border-gold"
                      : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {opt}
                </button>
              ))}
            </div>
            {lateCheckoutTime === "Custom" && (
              <Input
                value={lateCheckoutCustomTime}
                onChange={(e) => setLateCheckoutCustomTime(e.target.value)}
                placeholder="Enter requested checkout time (e.g. 4:30 PM)"
                className="text-xs"
              />
            )}
            <Input
              value={lateCheckoutNote}
              onChange={(e) => setLateCheckoutNote(e.target.value)}
              placeholder="Optional note (e.g. flight at 7 PM)"
              className="text-xs"
            />
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setLateCheckoutOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={submittingKey !== null || (lateCheckoutTime === "Custom" && !lateCheckoutCustomTime.trim())}
              className="gold-gradient text-charcoal"
              onClick={async () => {
                const chosen = lateCheckoutTime === "Custom" ? lateCheckoutCustomTime.trim() : lateCheckoutTime;
                const fullNote = `Requested late checkout: ${chosen}${lateCheckoutNote.trim() ? ` — ${lateCheckoutNote.trim()}` : ""}`;
                const res = await handleRequest("late_checkout_request", 1, fullNote, "guest_qr", "urgent");
                if (res) {
                  setLateCheckoutOpen(false);
                  setLateCheckoutNote("");
                  setLateCheckoutCustomTime("");
                }
              }}
            >
              {submittingKey === "late_checkout_request" ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : null}
              Send Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
