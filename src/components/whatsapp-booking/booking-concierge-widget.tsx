import { useState, useRef, useEffect } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Sparkles, X, Send, Loader2, CreditCard, MessageCircle, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fmtINR } from "@/lib/pricing";
import {
  chatBookingConcierge,
  type ConciergeQuote,
  type ConciergeSelection,
  type ConciergeTurn,
} from "@/lib/booking-concierge.functions";
import { buildWhatsAppQuoteMessage } from "@/lib/booking-engine-catalog";
import { bookingTimingLabels } from "@/lib/whatsapp-booking-timing";
import { waLink } from "@/lib/quote-messages";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  quote?: ConciergeQuote | null;
  requires_phone?: boolean;
  handoff_whatsapp?: boolean;
}

const QUICK_PROMPTS = [
  "Check availability & prices",
  "Early check-in / late check-out",
  "Extra adult / child policy",
  "Book 2 rooms",
] as const;

export function BookingConciergeWidget({
  propertyId,
  hotelName,
  receptionWa,
  onlinePayEnabled,
  checkIn,
  checkOut,
  adults,
  children,
  guestName,
  guestPhone,
  selections,
  onUnlockPhone,
  onPayOnlineQuote,
}: {
  propertyId: string;
  hotelName: string;
  receptionWa: string;
  onlinePayEnabled: boolean;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  guestName: string;
  guestPhone: string;
  selections: ConciergeSelection[];
  onUnlockPhone: (phone: string, name?: string) => void;
  onPayOnlineQuote: (quote: ConciergeQuote) => void;
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [phoneInput, setPhoneInput] = useState(guestPhone);
  const [nameInput, setNameInput] = useState(guestName);
  const [busy, setBusy] = useState(false);
  const [sessionId] = useState(() => `web_${Math.random().toString(36).slice(2, 10)}`);
  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    {
      id: "welcome",
      role: "assistant",
      text: `Welcome to ${hotelName}! Ask in English, Telugu, or Hindi about rooms, amenities, or policies — or share your mobile number for an instant GST-inclusive quote.`,
    },
  ]);

  useEffect(() => {
    if (guestPhone && !phoneInput) setPhoneInput(guestPhone);
  }, [guestPhone, phoneInput]);

  useEffect(() => {
    if (guestName && !nameInput) setNameInput(guestName);
  }, [guestName, nameInput]);

  const sendFn = useServerFn(chatBookingConcierge);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [open, messages]);

  async function sendMessage(rawText: string, overridePhone?: string, overrideName?: string) {
    const text = rawText.trim();
    if (!text || busy) return;

    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: "user", text };
    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setInput("");
    setBusy(true);

    try {
      const turns: ConciergeTurn[] = nextMessages
        .filter((m) => m.id !== "welcome")
        .slice(-14)
        .map((m) => ({ role: m.role, text: m.text }));

      const res = await sendFn({
        data: {
          property_id: propertyId,
          session_id: sessionId,
          turns,
          context: {
            check_in: checkIn,
            check_out: checkOut,
            adults,
            children,
            guest_name: (overrideName ?? (nameInput || guestName)).trim() || null,
            phone: (overridePhone ?? (phoneInput || guestPhone)).trim() || null,
            selections,
          },
        },
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: "assistant",
          text: res.reply,
          quote: res.quote ?? null,
          requires_phone: res.requires_phone,
          handoff_whatsapp: res.handoff_whatsapp,
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: "assistant",
          text: "I couldn't reach live availability right now. Please try again or chat with Reception on WhatsApp.",
          handoff_whatsapp: true,
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  function buildQuoteWhatsAppHref(quote: ConciergeQuote): string {
    const timing = bookingTimingLabels(quote.early_slot ?? null, quote.late_slot ?? null);
    const digits = (quote.phone || phoneInput || guestPhone || "").replace(/\D/g, "").slice(-10);
    const msg = buildWhatsAppQuoteMessage({
      hotelName,
      enquiryRef: "CONCIERGE",
      guestName: quote.guest_name || nameInput || guestName || "Guest",
      phoneDigits: digits,
      checkIn: quote.check_in,
      checkOut: quote.check_out,
      roomSummary: quote.summary,
      adults: quote.adults,
      children: quote.children,
      extraAdults: 0,
      grandTotal: quote.grand_total,
      checkInTimingLabel: timing.checkIn,
      checkOutTimingLabel: timing.checkOut,
    });
    return waLink(receptionWa, msg);
  }

  return (
    <div className="fixed bottom-24 right-3 lg:bottom-6 lg:right-6 z-40 flex flex-col items-end">
      {open && (
        <div
          role="dialog"
          aria-label={`${hotelName} AI Sales Concierge`}
          className="mb-3 w-[calc(100vw-1.5rem)] max-w-[390px] max-h-[72dvh] flex flex-col rounded-2xl border border-[#CFA459]/50 bg-white shadow-2xl overflow-hidden text-[#1C1B18]"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 bg-[#1C1B18] px-4 py-3 text-[#FBF9F6]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#CFA459]/20 text-[#CFA459]">
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <p className="font-serif text-sm font-medium leading-tight truncate">
                  {hotelName} Concierge
                </p>
                <p className="text-[10px] text-[#FBF9F6]/70">
                  EN · తెలుగు · हिन्दी · Live Rates
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close AI Concierge"
              className="rounded-md p-1 text-[#FBF9F6]/75 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Messages */}
          <div
            ref={scrollRef}
            className="flex-1 overflow-y-auto bg-[#FBF9F6] p-3 space-y-2.5 text-xs"
          >
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}
              >
                <div
                  className={`max-w-[88%] rounded-xl px-3 py-2 leading-relaxed ${
                    m.role === "user"
                      ? "bg-[#1C1B18] text-[#FBF9F6]"
                      : "border border-[#eae6df] bg-white text-[#1C1B18]"
                  }`}
                >
                  {m.text}
                </div>

                {m.requires_phone && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const cleanPhone = phoneInput.trim();
                      if (!cleanPhone) return;
                      onUnlockPhone(cleanPhone, nameInput.trim() || undefined);
                      void sendMessage(
                        `Please share the exact quote for my number ${cleanPhone}`,
                        cleanPhone,
                        nameInput.trim() || undefined,
                      );
                    }}
                    className="mt-1.5 w-[90%] rounded-xl border border-[#CFA459]/50 bg-[#fcf8f0] p-3 space-y-2 text-[#1C1B18]"
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#7A5814]">
                      <Phone className="h-3.5 w-3.5" />
                      <span>Unlock Exact GST-Inclusive Quote</span>
                    </div>
                    <Input
                      type="tel"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder="10-digit mobile number *"
                      required
                      className="h-8 text-xs bg-white border-[#d8d1c5]"
                    />
                    <Input
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      placeholder="Your name (optional)"
                      className="h-8 text-xs bg-white border-[#d8d1c5]"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={busy || !phoneInput.trim()}
                      className="w-full h-8 rounded-lg bg-[#1C1B18] text-[#FBF9F6] hover:bg-[#1C1B18]/90 text-xs font-semibold"
                    >
                      Unlock Live Quote
                    </Button>
                  </form>
                )}

                {m.quote && (
                  <div className="mt-1.5 w-[90%] rounded-xl border border-[#CFA459]/50 bg-[#fcf8f0] p-3 space-y-2 text-[#1C1B18]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[11px] text-[#7A5814] uppercase tracking-wider">
                        Live Stay Quote
                      </span>
                      <span className="text-[11px] text-[#1C1B18]/70">
                        {m.quote.nights} {m.quote.nights === 1 ? "Night" : "Nights"}
                      </span>
                    </div>
                    <div className="text-xs font-medium">{m.quote.summary}</div>
                    <div className="text-[11px] text-[#1C1B18]/70">
                      {m.quote.check_in} → {m.quote.check_out} · {m.quote.adults} Adults
                      {m.quote.children > 0 ? `, ${m.quote.children} Children` : ""}
                    </div>
                    <div className="flex items-center justify-between border-t border-[#CFA459]/30 pt-2">
                      <span className="text-[11px] text-[#1C1B18]/75">Total (incl. GST)</span>
                      <span className="font-semibold text-sm tabular-nums">
                        {fmtINR(m.quote.grand_total)}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 pt-1">
                      {onlinePayEnabled && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => {
                            onPayOnlineQuote(m.quote!);
                            setOpen(false);
                          }}
                          className="w-full h-9 rounded-lg bg-[#1C1B18] text-[#FBF9F6] hover:bg-[#1C1B18]/90 text-xs font-semibold"
                        >
                          <CreditCard className="mr-1.5 h-3.5 w-3.5 text-[#CFA459]" />
                          <span>Pay Online</span>
                        </Button>
                      )}
                      {receptionWa && (
                        <a
                          href={buildQuoteWhatsAppHref(m.quote)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[#0F7A53]/40 bg-white px-3 text-xs font-semibold text-[#0F7A53] hover:bg-[#0F7A53]/5"
                        >
                          <MessageCircle className="h-3.5 w-3.5 text-[#25D366]" />
                          <span>Chat on WhatsApp</span>
                        </a>
                      )}
                    </div>
                  </div>
                )}

                {m.handoff_whatsapp && !m.quote && receptionWa && (
                  <a
                    href={waLink(
                      receptionWa,
                      `Hi ${hotelName} Reception, I need help booking ${checkIn} to ${checkOut}.`,
                    )}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg border border-[#0F7A53]/30 bg-white px-3 py-1.5 text-[11px] font-semibold text-[#0F7A53] hover:bg-[#0F7A53]/5"
                  >
                    <MessageCircle className="h-3.5 w-3.5 text-[#25D366]" />
                    Chat on WhatsApp
                  </a>
                )}
              </div>
            ))}

            {busy && (
              <div className="flex items-center gap-1.5 text-[11px] text-[#1C1B18]/60 px-1">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#CFA459]" />
                <span>Checking live rates &amp; availability…</span>
              </div>
            )}
          </div>

          {/* Quick Prompts */}
          <div className="flex flex-wrap gap-1.5 border-t border-[#eae6df] bg-white px-3 py-2">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={busy}
                onClick={() => void sendMessage(q)}
                className="rounded-full border border-[#d8d1c5] bg-[#FBF9F6] px-2.5 py-1 text-[10.5px] font-medium text-[#1C1B18]/80 hover:border-[#CFA459] hover:text-[#1C1B18] disabled:opacity-50"
              >
                {q}
              </button>
            ))}
          </div>

          {/* Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage(input);
            }}
            className="flex items-center gap-2 border-t border-[#eae6df] bg-white p-2.5"
          >
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask in English, Telugu, or Hindi…"
              disabled={busy}
              className="h-9 text-xs border-[#d8d1c5]"
            />
            <Button
              type="submit"
              size="icon"
              disabled={busy || !input.trim()}
              aria-label="Send message"
              className="h-9 w-9 shrink-0 bg-[#1C1B18] text-[#CFA459] hover:bg-[#1C1B18]/90"
            >
              <Send className="h-3.5 w-3.5" />
            </Button>
          </form>
        </div>
      )}

      {/* Compact Floating Launcher Button */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? "Minimize AI Concierge" : "Ask AI Concierge"}
        title={open ? "Close AI Concierge" : "Ask AI Concierge"}
        className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#CFA459]/60 bg-[#1C1B18] text-[#CFA459] shadow-lg hover:bg-[#1C1B18]/95 transition-transform hover:scale-105"
      >
        {open ? <X className="h-5 w-5" /> : <Sparkles className="h-5 w-5" />}
      </button>
    </div>
  );
}
