import { ArrowRight, Minus, Plus, ShoppingBag, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PublicMenuItem } from "./dining-dish-card";

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export interface CartEntry {
  item: PublicMenuItem;
  qty: number;
  notes?: string;
}

export function DiningMobileCartDock({
  totalCount,
  grandTotal,
  onOpenCheckout,
}: {
  totalCount: number;
  grandTotal: number;
  onOpenCheckout: () => void;
}) {
  if (totalCount === 0) return null;

  return (
    <div
      className="lg:hidden fixed inset-x-0 bottom-0 z-40 px-4 pt-2 bg-gradient-to-t from-[#FBF9F6] via-[#FBF9F6]/95 to-transparent"
      style={{ paddingBottom: "max(0.85rem, env(safe-area-inset-bottom, 0px))" }}
    >
      <button
        type="button"
        onClick={onOpenCheckout}
        className="w-full min-h-[52px] rounded-2xl bg-[#1E1B19] text-[#FBF9F6] px-4 py-3 shadow-xl flex items-center justify-between gap-3 hover:bg-[#312d2a] transition-colors"
      >
        <span className="flex items-center gap-2 text-sm font-semibold">
          <ShoppingBag className="h-4 w-4 text-[#D0A54E]" />
          <span>
            {totalCount} {totalCount === 1 ? "Item" : "Items"} · {inr(grandTotal)}
          </span>
        </span>
        <span className="inline-flex items-center gap-1 text-sm font-bold text-[#D0A54E]">
          View Order <ArrowRight className="h-4 w-4" />
        </span>
      </button>
    </div>
  );
}

export function DiningDesktopCartTray({
  cartLines,
  subtotal,
  taxes,
  grandTotal,
  foodTaxPercent,
  roomNumber,
  onUpdateQty,
  onCustomizeItem,
  onOpenCheckout,
}: {
  cartLines: CartEntry[];
  subtotal: number;
  taxes: number;
  grandTotal: number;
  foodTaxPercent: number;
  roomNumber: string;
  onUpdateQty: (itemId: string, delta: number) => void;
  onCustomizeItem: (item: PublicMenuItem) => void;
  onOpenCheckout: () => void;
}) {
  return (
    <aside className="hidden lg:block lg:col-span-4 lg:sticky lg:top-44">
      <div className="rounded-2xl border border-[#EAE6DF] bg-white p-5 shadow-sm space-y-4">
        <div className="flex items-center justify-between border-b border-[#EAE6DF] pb-3">
          <div>
            <h2 className="font-serif text-xl font-semibold text-[#1E1B19]">Your Tray</h2>
            <p className="text-xs text-[#1E1B19]/60">
              {roomNumber ? `Delivering to Room ${roomNumber}` : "In-Room Dining Order"}
            </p>
          </div>
          <ShoppingBag className="h-5 w-5 text-[#7B5802]" />
        </div>

        {cartLines.length === 0 ? (
          <div className="py-8 text-center space-y-2">
            <p className="text-sm font-medium text-[#1E1B19]/70">Your tray is empty</p>
            <p className="text-xs text-[#1E1B19]/50">Tap + ADD on any dish to begin your room service order.</p>
          </div>
        ) : (
          <>
            <div className="max-h-[42vh] overflow-y-auto space-y-3 pr-1">
              {cartLines.map(({ item, qty, notes }) => (
                <div key={item.id} className="flex items-start justify-between gap-2 pb-2.5 border-b border-[#EAE6DF]/70 last:border-0">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-[#1E1B19] leading-snug">{item.name}</p>
                    {notes && <p className="text-[11px] text-[#7B5802] mt-0.5">{notes}</p>}
                    <button
                      type="button"
                      onClick={() => onCustomizeItem(item)}
                      className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-[#1E1B19]/60 hover:text-[#7B5802]"
                    >
                      <SlidersHorizontal className="h-2.5 w-2.5" /> {notes ? "Edit note" : "Add note"}
                    </button>
                  </div>

                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <div className="inline-flex items-center rounded-lg border border-[#EAE6DF] bg-[#FBF9F6]">
                      <button
                        type="button"
                        onClick={() => onUpdateQty(item.id, -1)}
                        aria-label={`Decrease ${item.name}`}
                        className="grid h-7 w-7 place-items-center text-[#1E1B19]"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-5 text-center text-xs font-semibold tabular-nums">{qty}</span>
                      <button
                        type="button"
                        onClick={() => onUpdateQty(item.id, 1)}
                        aria-label={`Increase ${item.name}`}
                        className="grid h-7 w-7 place-items-center text-[#1E1B19]"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                    <span className="text-xs font-semibold tabular-nums text-[#1E1B19]">
                      {inr(Number(item.guest_price ?? 0) * qty)}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-1.5 border-t border-[#EAE6DF] pt-3 text-xs">
              <div className="flex justify-between text-[#1E1B19]/70">
                <span>Subtotal</span>
                <span className="tabular-nums">{inr(subtotal)}</span>
              </div>
              <div className="flex justify-between text-[#1E1B19]/70">
                <span>GST ({foodTaxPercent}%)</span>
                <span className="tabular-nums">{inr(taxes)}</span>
              </div>
              <div className="flex justify-between text-sm font-bold text-[#1E1B19] pt-1">
                <span>Grand Total</span>
                <span className="tabular-nums">{inr(grandTotal)}</span>
              </div>
            </div>

            <Button
              type="button"
              onClick={onOpenCheckout}
              className="w-full min-h-[46px] rounded-xl bg-[#1E1B19] hover:bg-[#312d2a] text-[#FBF9F6] text-sm font-semibold"
            >
              Proceed to Place Order <ArrowRight className="h-4 w-4 ml-1.5 text-[#D0A54E]" />
            </Button>
          </>
        )}
      </div>
    </aside>
  );
}
