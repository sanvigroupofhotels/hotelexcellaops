import { useEffect } from "react";
import { Loader2, Minus, Plus, Receipt, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PhoneField } from "@/components/phone-field";
import { classifyMenuItemDiet, FOOD_SAC_CODE } from "@/lib/food-ordering-core";
import { FssaiBadge } from "./dining-category-nav";
import type { PublicMenuItem } from "./dining-dish-card";
import type { CartEntry } from "./dining-cart-dock";

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export function DiningCheckoutSheet({
  open,
  cartLines,
  subtotal,
  taxes,
  grandTotal,
  foodTaxPercent,
  guestName,
  phone,
  roomNumber,
  multiRooms,
  notes,
  submitting,
  upsellItems = [],
  onAddUpsell,
  onChangeGuestName,
  onChangePhone,
  onChangeRoomNumber,
  onChangeNotes,
  onUpdateQty,
  onSubmit,
  onClose,
}: {
  open: boolean;
  cartLines: CartEntry[];
  subtotal: number;
  taxes: number;
  grandTotal: number;
  foodTaxPercent: number;
  guestName: string;
  phone: string;
  roomNumber: string;
  multiRooms: string[];
  notes: string;
  submitting: boolean;
  upsellItems?: PublicMenuItem[];
  onAddUpsell?: (item: PublicMenuItem) => void;
  onChangeGuestName: (v: string) => void;
  onChangePhone: (v: string) => void;
  onChangeRoomNumber: (v: string) => void;
  onChangeNotes: (v: string) => void;
  onUpdateQty: (itemId: string, delta: number) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (open) toast.dismiss();
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 sm:p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Review and place food order"
    >
      <form
        onSubmit={onSubmit}
        className="w-full sm:max-w-lg max-h-[92vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-[#EAE6DF] bg-[#FBF9F6] text-[#1E1B19] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[#EAE6DF] bg-white px-5 py-4 shrink-0">
          <div>
            <h2 className="font-serif text-xl font-semibold text-[#1E1B19]">Confirm Room Order</h2>
            <p className="text-xs text-[#1E1B19]/60">Review dishes, room & guest details</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close checkout"
            className="grid h-8 w-8 place-items-center rounded-full border border-[#EAE6DF] bg-[#FBF9F6] text-[#1E1B19] hover:bg-[#1E1B19] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Itemized Cart */}
          <div className="rounded-2xl border border-[#EAE6DF] bg-white p-4 space-y-3">
            {cartLines.map(({ item, qty, notes: itemNote }) => (
              <div key={item.id} className="flex items-start justify-between gap-3 border-b border-[#EAE6DF]/70 pb-2.5 last:border-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-[#1E1B19]">{item.name}</p>
                  {itemNote && <p className="text-[11px] text-[#7B5802] mt-0.5">{itemNote}</p>}
                  <p className="text-[11px] text-[#1E1B19]/55 tabular-nums">
                    {inr(Number(item.guest_price ?? 0))} × {qty}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="inline-flex items-center rounded-lg border border-[#EAE6DF] bg-[#FBF9F6]">
                    <button
                      type="button"
                      onClick={() => onUpdateQty(item.id, -1)}
                      aria-label={`Decrease ${item.name}`}
                      className="grid h-7 w-7 place-items-center"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="w-5 text-center text-xs font-semibold tabular-nums">{qty}</span>
                    <button
                      type="button"
                      onClick={() => onUpdateQty(item.id, 1)}
                      aria-label={`Increase ${item.name}`}
                      className="grid h-7 w-7 place-items-center"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                  <span className="w-16 text-right text-xs font-semibold tabular-nums">
                    {inr(Number(item.guest_price ?? 0) * qty)}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* Frequently Paired With Upsells */}
          {upsellItems.length > 0 && onAddUpsell && (
            <div className="rounded-2xl border border-[#D0A54E]/40 bg-white p-3.5 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#7B5802]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Frequently Paired With</span>
              </div>
              <div className="flex gap-2.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                {upsellItems.map((u) => {
                  const badge = classifyMenuItemDiet(u.dietary_type, u.name) === "non_veg" ? "non_veg" : "veg";
                  return (
                    <div
                      key={u.id}
                      className="shrink-0 w-44 rounded-xl border border-[#EAE6DF] bg-[#FBF9F6] p-2.5 flex flex-col justify-between gap-2"
                    >
                      <div className="flex items-start gap-1.5">
                        <div className="pt-0.5">
                          <FssaiBadge type={badge} />
                        </div>
                        <p className="text-xs font-medium text-[#1E1B19] line-clamp-2 leading-snug">
                          {u.name}
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold tabular-nums text-[#1E1B19]">
                          {inr(Number(u.guest_price ?? 0))}
                        </span>
                        <button
                          type="button"
                          onClick={() => onAddUpsell(u)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#D0A54E] bg-white px-2.5 py-1 text-[11px] font-bold text-[#7B5802] hover:bg-[#1E1B19] hover:text-[#FBF9F6] hover:border-[#1E1B19] transition-colors"
                        >
                          <Plus className="h-3 w-3" /> Add
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Guest & Room Form */}
          <div className="rounded-2xl border border-[#EAE6DF] bg-white p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="checkout-room" className="text-xs font-medium text-[#1E1B19]/80">
                  Room Number
                </Label>
                {multiRooms.length > 1 ? (
                  <select
                    id="checkout-room"
                    value={roomNumber}
                    onChange={(e) => onChangeRoomNumber(e.target.value)}
                    className="h-10 w-full rounded-md border border-[#EAE6DF] bg-[#FBF9F6] px-3 text-sm text-[#1E1B19]"
                  >
                    {multiRooms.map((r) => (
                      <option key={r} value={r}>
                        Room {r}
                      </option>
                    ))}
                    <option value="">Walk-in / Lobby</option>
                  </select>
                ) : (
                  <Input
                    id="checkout-room"
                    value={roomNumber}
                    onChange={(e) => onChangeRoomNumber(e.target.value)}
                    placeholder="e.g. 201 (or leave blank for lobby)"
                    className="h-10 bg-[#FBF9F6] border-[#EAE6DF] text-sm text-[#1E1B19]"
                  />
                )}
              </div>

              <div className="space-y-1">
                <Label htmlFor="checkout-guest-name" className="text-xs font-medium text-[#1E1B19]/80">
                  Guest Name
                </Label>
                <Input
                  id="checkout-guest-name"
                  required
                  value={guestName}
                  onChange={(e) => onChangeGuestName(e.target.value)}
                  placeholder="Your full name"
                  className="h-10 bg-[#FBF9F6] border-[#EAE6DF] text-sm text-[#1E1B19]"
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-xs font-medium text-[#1E1B19]/80">Mobile Number (for order updates)</Label>
              <PhoneField value={phone} onChange={onChangePhone} />
            </div>

            <div className="space-y-1">
              <Label htmlFor="checkout-notes" className="text-xs font-medium text-[#1E1B19]/80">
                Overall Kitchen / Delivery Notes (Optional)
              </Label>
              <Textarea
                id="checkout-notes"
                value={notes}
                onChange={(e) => onChangeNotes(e.target.value)}
                rows={2}
                placeholder="e.g. Extra plates, cutlery, ring doorbell once"
                className="bg-[#FBF9F6] border-[#EAE6DF] text-sm text-[#1E1B19]"
              />
            </div>
          </div>

          {/* Bill Breakdown */}
          <div className="rounded-2xl border border-[#D0A54E]/50 bg-[#fcf8f0] p-4 space-y-2 text-xs">
            <div className="flex justify-between text-[#1E1B19]/75">
              <span>Taxable Subtotal</span>
              <span className="tabular-nums font-medium">{inr(subtotal)}</span>
            </div>
            <div className="flex justify-between text-[#1E1B19]/75">
              <span>
                GST ({foodTaxPercent}%, SAC {FOOD_SAC_CODE})
              </span>
              <span className="tabular-nums font-medium">{inr(taxes)}</span>
            </div>
            <div className="border-t border-[#e3d7be] pt-2 flex justify-between text-sm font-bold text-[#1E1B19]">
              <span>Grand Total</span>
              <span className="tabular-nums">{inr(grandTotal)}</span>
            </div>
            {roomNumber.trim() && (
              <p className="flex items-center gap-1.5 pt-1 text-[11px] font-medium text-[#7B5802]">
                <Receipt className="h-3.5 w-3.5 shrink-0" />
                <span>Will be billed automatically to Room {roomNumber.trim()} folio at checkout.</span>
              </p>
            )}
          </div>
        </div>

        <div
          className="border-t border-[#EAE6DF] bg-white px-5 py-3.5 shrink-0"
          style={{ paddingBottom: "max(0.85rem, env(safe-area-inset-bottom, 0px))" }}
        >
          <Button
            type="submit"
            disabled={submitting || cartLines.length === 0}
            className="w-full min-h-[48px] rounded-xl bg-[#1E1B19] hover:bg-[#312d2a] text-[#FBF9F6] text-sm font-semibold"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Sending to Kitchen…
              </>
            ) : (
              `Place Order · ${inr(grandTotal)}`
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
