import { CheckCircle2, Clock, MessageCircle, UtensilsCrossed, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export interface PlacedFoodOrder {
  id: string;
  order_reference: string;
  created_at: string;
  total: number;
  subtotal: number;
  taxes: number;
  room_number: string | null;
  folio_charge_id: string | null;
  guestWhatsappUrl: string | null;
  cancelled: boolean;
}

const TIMELINE_STEPS = [
  { key: "placed", label: "Order Placed" },
  { key: "accepted", label: "Kitchen Accepted" },
  { key: "preparing", label: "Preparing" },
  { key: "delivered", label: "Delivered" },
] as const;

export function DiningOrderTracking({
  order,
  cancelSecsLeft,
  cancelling,
  confirmCancelOpen,
  onPromptCancel,
  onDismissCancel,
  onConfirmCancel,
  onOrderMore,
}: {
  order: PlacedFoodOrder;
  cancelSecsLeft: number;
  cancelling: boolean;
  confirmCancelOpen: boolean;
  onPromptCancel: () => void;
  onDismissCancel: () => void;
  onConfirmCancel: () => void;
  onOrderMore: () => void;
}) {
  return (
    <div className="mx-auto max-w-xl px-4 py-8 space-y-5">
      <div className="rounded-2xl border border-[#EAE6DF] bg-white p-6 shadow-sm space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span
              className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${
                order.cancelled ? "bg-rose-100 text-rose-700" : "bg-[#15803D]/15 text-[#15803D]"
              }`}
            >
              {order.cancelled ? <XCircle className="h-6 w-6" /> : <CheckCircle2 className="h-6 w-6" />}
            </span>
            <div>
              <p className="font-mono text-xs font-bold text-[#7B5802]">#{order.order_reference}</p>
              <h2 className="font-serif text-2xl font-semibold text-[#1E1B19]">
                {order.cancelled ? "Order Cancelled" : "Order Sent to Kitchen"}
              </h2>
            </div>
          </div>

          {order.room_number && (
            <span className="rounded-full border border-[#D0A54E]/50 bg-[#FBF9F6] px-3 py-1 text-xs font-semibold text-[#1E1B19]">
              Room {order.room_number}
            </span>
          )}
        </div>

        {/* 4-Step Kitchen Progress Timeline */}
        {!order.cancelled && (
          <div className="rounded-xl border border-[#EAE6DF] bg-[#FBF9F6] p-4">
            <div className="grid grid-cols-4 gap-2 text-center">
              {TIMELINE_STEPS.map((step, idx) => {
                const active = idx === 0;
                return (
                  <div key={step.key} className="space-y-1.5">
                    <div
                      className={`mx-auto h-2.5 w-2.5 rounded-full ${
                        active ? "bg-[#15803D] ring-4 ring-[#15803D]/20" : "bg-[#EAE6DF]"
                      }`}
                    />
                    <p
                      className={`text-[11px] leading-tight font-medium ${
                        active ? "text-[#1E1B19] font-semibold" : "text-[#1E1B19]/50"
                      }`}
                    >
                      {step.label}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Total Summary */}
        <div className="rounded-xl border border-[#EAE6DF] bg-[#FBF9F6] p-4 space-y-1.5 text-xs">
          <div className="flex justify-between text-[#1E1B19]/75">
            <span>Subtotal</span>
            <span className="tabular-nums">{inr(order.subtotal)}</span>
          </div>
          <div className="flex justify-between text-[#1E1B19]/75">
            <span>GST</span>
            <span className="tabular-nums">{inr(order.taxes)}</span>
          </div>
          <div className="flex justify-between border-t border-[#EAE6DF] pt-1.5 text-sm font-bold text-[#1E1B19]">
            <span>{order.cancelled ? "Cancelled Total" : "Order Total"}</span>
            <span className="tabular-nums">{inr(order.total)}</span>
          </div>
        </div>

        {/* 120-Second Grace Cancellation Countdown */}
        {!order.cancelled && cancelSecsLeft > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs text-amber-900">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Clock className="h-3.5 w-3.5" />
                Grace cancellation window: <strong className="tabular-nums">{cancelSecsLeft}s</strong> left
              </span>
              {!confirmCancelOpen && (
                <button
                  type="button"
                  onClick={onPromptCancel}
                  className="font-semibold text-rose-700 hover:underline"
                >
                  Cancel Order
                </button>
              )}
            </div>

            {confirmCancelOpen && (
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-amber-200">
                <span className="text-[11px] text-amber-900">Cancel & reverse room folio charge?</span>
                <div className="flex items-center gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={onDismissCancel} disabled={cancelling}>
                    Keep
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={onConfirmCancel}
                    disabled={cancelling}
                  >
                    {cancelling ? "Cancelling…" : "Confirm Cancel"}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          {order.guestWhatsappUrl && !order.cancelled && (
            <Button
              asChild
              variant="outline"
              className="flex-1 min-h-[46px] rounded-xl border-[#15803D] text-[#15803D] hover:bg-[#15803D] hover:text-white font-semibold"
            >
              <a href={order.guestWhatsappUrl} target="_blank" rel="noreferrer">
                <MessageCircle className="h-4 w-4 mr-1.5" /> Share on WhatsApp
              </a>
            </Button>
          )}

          <Button
            type="button"
            onClick={onOrderMore}
            className="flex-1 min-h-[46px] rounded-xl bg-[#1E1B19] hover:bg-[#312d2a] text-[#FBF9F6] font-semibold"
          >
            <UtensilsCrossed className="h-4 w-4 mr-1.5 text-[#D0A54E]" /> Order More Food
          </Button>
        </div>
      </div>
    </div>
  );
}
