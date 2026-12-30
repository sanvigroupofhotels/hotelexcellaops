import { useState } from "react";
import { ChevronDown, CreditCard, Lock, MessageCircle, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WhatsAppIcon } from "@/components/whatsapp-booking/whatsapp-icon";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fmtINR } from "@/lib/pricing";
import type { planWhatsAppRooms } from "@/lib/whatsapp-booking-selection";

export function BookingStepCheckout({
  hotelName,
  name,
  phone,
  roomsReq,
  estimate,
  showPrice,
  onlinePayEnabled,
  receptionWa,
  enquiryRef,
  whatsappPreviewMessage,
  busyMode,
  captureError,
  error,
  loading,
  onChangeName,
  onChangePhone,
  onPayOnline,
  onWhatsAppQuote,
  consentAnalytics,
  onConsentChange,
  promoInput = "",
  promoBusy = false,
  promoError = "",
  appliedPromo = null,
  publicPromos = [],
  onChangePromoInput,
  onApplyPromo,
  onRemovePromo,
}: {
  hotelName: string;
  name: string;
  phone: string;
  roomsReq: number;
  estimate: ReturnType<typeof planWhatsAppRooms> | null;
  showPrice: boolean;
  onlinePayEnabled: boolean;
  receptionWa: string;
  enquiryRef: string;
  whatsappPreviewMessage: string;
  busyMode: "pay" | "whatsapp" | null;
  captureError: string;
  error: string;
  loading: boolean;
  onChangeName: (v: string) => void;
  onChangePhone: (v: string) => void;
  onPayOnline: () => void;
  onWhatsAppQuote: () => void;
  consentAnalytics?: boolean | null;
  onConsentChange?: (granted: boolean) => void;
  promoInput?: string;
  promoBusy?: boolean;
  promoError?: string;
  appliedPromo?: { code: string; label: string; discountAmount: number; netTotal: number } | null;
  publicPromos?: Array<{ code: string; discountType: "percent" | "fixed"; discountValue: number }>;
  onChangePromoInput?: (v: string) => void;
  onApplyPromo?: (code?: string) => void;
  onRemovePromo?: () => void;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const digits = phone.replace(/\D/g, "");
  const phoneReady = digits.length >= 10;
  const busy = busyMode !== null;

  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-serif text-lg font-medium text-[#1C1B18]">3. Guest Details & Checkout</h3>
        <p className="text-xs text-[#1C1B18]/65">
          Enter your WhatsApp mobile number to reveal instant pricing & direct booking options.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div className="space-y-1.5">
          <Label htmlFor="guest-full-name" className="text-xs font-medium text-[#1C1B18]/80">
            Full name
          </Label>
          <Input
            id="guest-full-name"
            value={name}
            onChange={(e) => onChangeName(e.target.value)}
            autoComplete="name"
            placeholder="Your full name"
            className="h-11 bg-[#FBF9F6] border-[#ddd6ca] text-[#1C1B18] placeholder:text-[#1C1B18]/40 focus-visible:ring-[#CFA459]"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="guest-mobile" className="text-xs font-medium text-[#1C1B18]/80">
            WhatsApp mobile number
          </Label>
          <div className="flex items-center rounded-md border border-[#ddd6ca] bg-[#FBF9F6] focus-within:ring-2 focus-within:ring-[#CFA459]">
            <span className="px-3 text-xs font-semibold text-[#7A5814] border-r border-[#ddd6ca] select-none">
              +91
            </span>
            <Input
              id="guest-mobile"
              value={phone}
              onChange={(e) => onChangePhone(e.target.value)}
              inputMode="tel"
              placeholder="10-digit mobile"
              className="h-11 border-0 bg-transparent text-[#1C1B18] placeholder:text-[#1C1B18]/40 focus-visible:ring-0"
            />
          </div>
          {phone.length > 0 && !phoneReady && (
            <p className="text-[11px] text-[#7A5814]">Enter 10 digits to unmask tariff & proceed.</p>
          )}
        </div>
      </div>

      {estimate && !showPrice && (
        <div className="flex items-center gap-2 rounded-xl border border-[#CFA459]/40 bg-[#FBF9F6] px-3.5 py-2.5 text-xs text-[#7A5814]">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>Enter your 10-digit mobile number above to unmask your stay total & instant booking options.</span>
        </div>
      )}

      {onConsentChange && (
        <div className="rounded-lg border border-[#eae6df] bg-[#FBF9F6] px-3 py-2 text-[11px] text-[#1C1B18]/75 flex flex-wrap items-center justify-between gap-2">
          <span>
            {consentAnalytics === true
              ? "Analytics cookies enabled for direct-booking insights."
              : consentAnalytics === false
                ? "Analytics cookies declined."
                : "Allow analytics cookies to help improve direct bookings?"}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onConsentChange(true)}
              className={`px-2 py-0.5 rounded border text-[11px] ${consentAnalytics === true ? "bg-[#1C1B18] text-white border-[#1C1B18]" : "border-[#d8d1c5] bg-white"}`}
            >
              Allow
            </button>
            <button
              type="button"
              onClick={() => onConsentChange(false)}
              className={`px-2 py-0.5 rounded border text-[11px] ${consentAnalytics === false ? "bg-[#1C1B18] text-white border-[#1C1B18]" : "border-[#d8d1c5] bg-white"}`}
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {captureError && (
        <p className="text-xs text-rose-700" role="alert">
          {captureError}
        </p>
      )}

      {estimate && showPrice && (
        <div
          className="rounded-xl border border-[#CFA459]/60 bg-[#fcf8f0] p-4 space-y-2.5 text-sm"
          aria-label="Booking estimate"
        >
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[#e3d7be]">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#7A5814]">Tariff Breakdown</span>
            <span className="rounded-md bg-white border border-[#e3d7be] px-2 py-0.5 font-mono text-[11px] text-[#1C1B18]">
              {enquiryRef}
            </span>
          </div>

          <div className="flex justify-between gap-2">
            <span className="break-words">
              Base room tariff · {roomsReq} {roomsReq === 1 ? "room" : "rooms"}
            </span>
            <span className="font-medium tabular-nums shrink-0">{fmtINR(estimate.pricing.mainStayCharges)}</span>
          </div>

          {estimate.pricing.additionalLineItems.map((line) => (
            <div key={line.label} className="flex justify-between gap-3">
              <span className="break-words">{line.label}</span>
              <span className="shrink-0 tabular-nums">{fmtINR(line.value)}</span>
            </div>
          ))}

          <div className="flex justify-between gap-2 text-[#1C1B18]/65 text-xs">
            <span className="break-words">Taxable base tariff</span>
            <span className="tabular-nums shrink-0">{fmtINR(estimate.pricing.subtotal)}</span>
          </div>

          <div className="flex justify-between gap-2 text-[#1C1B18]/65 text-xs">
            <span className="break-words">GST ({Math.round(estimate.pricing.taxRate * 100)}%) included</span>
            <span className="tabular-nums shrink-0">{fmtINR(estimate.pricing.taxes)}</span>
          </div>

          {estimate.pricing.securityDeposit > 0 && (
            <div className="flex justify-between gap-2 text-[#1C1B18]/65 text-xs">
              <span className="break-words">Security deposit (refundable, 0% GST)</span>
              <span className="tabular-nums shrink-0">{fmtINR(estimate.pricing.securityDeposit)}</span>
            </div>
          )}

          {appliedPromo && (
            <div className="flex justify-between gap-2 text-[#0F7A53] font-medium">
              <span className="break-words">Promo ({appliedPromo.code})</span>
              <span className="tabular-nums shrink-0">-{fmtINR(appliedPromo.discountAmount)}</span>
            </div>
          )}

          <div className="pt-2 border-t border-[#e3d7be] flex justify-between gap-2 text-base font-semibold text-[#1C1B18]">
            <span className="break-words">Total payable (incl. GST)</span>
            <span className="tabular-nums shrink-0">
              {appliedPromo ? fmtINR(appliedPromo.netTotal) : fmtINR(estimate.pricing.grandTotal)}
            </span>
          </div>

          {onChangePromoInput && onApplyPromo && onRemovePromo && (
            <div className="lg:hidden pt-1.5 border-t border-[#e3d7be]/70 space-y-1.5">
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={promoInput}
                  onChange={(e) => onChangePromoInput(e.target.value.toUpperCase())}
                  placeholder="Promo code"
                  aria-label="Promo code"
                  className="flex-1 min-w-0 rounded-lg border border-[#d8d1c5] bg-white px-2.5 py-1.5 text-xs font-mono uppercase text-[#1C1B18]"
                />
                {appliedPromo ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onRemovePromo}
                    className="h-8 px-2.5 text-xs border-[#d8d1c5]"
                  >
                    Remove
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={promoBusy || !promoInput.trim()}
                    onClick={() => onApplyPromo()}
                    className="h-8 px-3 text-xs border-[#CFA459] text-[#7A5814]"
                  >
                    {promoBusy ? "…" : "Apply"}
                  </Button>
                )}
              </div>
              {promoError && <p className="text-[11px] text-red-700">{promoError}</p>}
              {appliedPromo && (
                <p className="text-[11px] text-[#0F7A53]">{appliedPromo.label} applied!</p>
              )}
              {!appliedPromo && publicPromos.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {publicPromos.map((p) => (
                    <button
                      key={p.code}
                      type="button"
                      disabled={promoBusy}
                      onClick={() => onApplyPromo(p.code)}
                      className="inline-flex items-center gap-1 rounded-full border border-[#CFA459]/60 bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#7A5814] hover:bg-[#fcf8f0]"
                    >
                      <span className="font-mono font-semibold">{p.code}</span>
                      <span>
                        · {p.discountType === "percent" ? `${p.discountValue}% off` : `₹${p.discountValue} off`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Reviewable WhatsApp Message Preview */}
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setPreviewOpen((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#7A5814] hover:underline"
            >
              <span>{previewOpen ? "Hide" : "Preview"} WhatsApp enquiry message</span>
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${previewOpen ? "rotate-180" : ""}`} />
            </button>
            {previewOpen && (
              <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-[#e3d7be] bg-white p-3 font-sans text-[11px] leading-relaxed text-[#1C1B18]/85">
                {whatsappPreviewMessage}
              </pre>
            )}
          </div>
        </div>
      )}

      {error && (
        <p className="text-sm text-rose-700" role="alert">
          {error}
        </p>
      )}

      {/* Primary Checkout Action */}
      <div className="space-y-2.5 pt-1">
        {!receptionWa && !loading && (
          <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
            WhatsApp reservation contact is not configured yet for {hotelName}.
          </p>
        )}

        {onlinePayEnabled ? (
          <Button
            type="button"
            onClick={onPayOnline}
            disabled={busy || loading || !estimate || !showPrice}
            className="w-full h-auto min-h-[50px] py-3 px-4 rounded-xl bg-[#1C1B18] hover:bg-[#312f2a] text-[#FBF9F6] text-sm font-semibold shadow-md transition-colors whitespace-normal text-center leading-snug break-words"
          >
            <CreditCard className="h-4 w-4 mr-2 shrink-0 text-[#CFA459]" />
            <span>{busyMode === "pay" ? "Preparing secure checkout\u2026" : "Pay Online & Confirm Instantly"}</span>
          </Button>
        ) : (
          <Button
            type="button"
            onClick={onWhatsAppQuote}
            disabled={busy || loading || !estimate || !receptionWa}
            className="w-full h-auto min-h-[50px] py-3 px-4 rounded-xl bg-[#0F7A53] hover:bg-[#0c6343] text-white text-sm font-semibold shadow-md transition-colors whitespace-normal text-center leading-snug break-words"
          >
            <MessageCircle className="h-4 w-4 mr-2 shrink-0 inline" />
            {busyMode === "whatsapp" ? (
              <span>Opening WhatsApp{"\u2026"}</span>
            ) : (
              <span>Confirm Booking on WhatsApp</span>
            )}
          </Button>
        )}

        <p className="flex items-center justify-center gap-1.5 text-[11px] text-[#1C1B18]/60 text-center">
          <ShieldCheck className="h-3.5 w-3.5 text-[#7A5814] shrink-0" />
          <span>Zero middleman fees · Instant confirmation on payment</span>
        </p>

        {onlinePayEnabled && receptionWa && (
          <div className="pt-2 text-center flex flex-col items-center justify-center gap-1">
            <span className="text-xs text-[#1C1B18]/70">
              Have questions or concerns ?
            </span>
            <button
              type="button"
              onClick={onWhatsAppQuote}
              disabled={busy || loading || !estimate}
              className="inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-[#0F7A53] hover:text-[#0a5338] underline-offset-4 hover:underline transition-colors disabled:opacity-50"
            >
              <WhatsAppIcon className="h-4 w-4 shrink-0 text-[#25D366]" />
              <span>
                {busyMode === "whatsapp"
                  ? "Opening WhatsApp\u2026"
                  : "Chat with us on WhatsApp"}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
