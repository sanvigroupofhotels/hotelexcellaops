import { useEffect, useState } from "react";
import { Minus, Plus, SlidersHorizontal, UtensilsCrossed } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { classifyMenuItemDiet, resolveMenuImageUrl } from "@/lib/food-ordering-core";
import { FssaiBadge } from "./dining-category-nav";
import type { PublicMenuItem } from "./dining-dish-card";

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export function DishPhotoDialog({
  item,
  open,
  qty = 0,
  outOfStock = false,
  onClose,
  onInstantAdd,
  onUpdateQty,
  onCustomize,
}: {
  item: PublicMenuItem | null;
  open: boolean;
  qty?: number;
  outOfStock?: boolean;
  onClose: () => void;
  onInstantAdd?: () => void;
  onUpdateQty?: (delta: number) => void;
  onCustomize?: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [item?.id, open]);

  if (!item) return null;
  const diet = classifyMenuItemDiet(item.dietary_type, item.name);
  const badgeType = diet === "non_veg" ? "non_veg" : "veg";
  const imgUrl = !imgFailed ? resolveMenuImageUrl(item.image_url) : "";
  const unitPrice = Number(item.guest_price ?? 0);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg border-[#EAE6DF] bg-[#FBF9F6] text-[#1E1B19] p-4 sm:p-6">
        <DialogHeader className="space-y-2 text-left">
          {imgUrl ? (
            <div className="aspect-video w-full overflow-hidden rounded-xl border border-[#EAE6DF] bg-white">
              <img
                src={imgUrl}
                alt={item.name}
                onError={() => setImgFailed(true)}
                className="h-full w-full object-cover"
              />
            </div>
          ) : (
            <div className="aspect-video w-full grid place-items-center rounded-xl border border-[#EAE6DF] bg-white text-[#7B5802]/45">
              <UtensilsCrossed className="h-10 w-10" />
            </div>
          )}
          <div className="flex items-start justify-between gap-3 pt-1">
            <div className="flex items-start gap-2 min-w-0">
              <div className="pt-1">
                <FssaiBadge type={badgeType} />
              </div>
              <DialogTitle className="font-serif text-xl font-bold leading-snug text-[#1E1B19]">
                {item.name}
              </DialogTitle>
            </div>
            <span className="shrink-0 text-base font-bold tabular-nums text-[#7B5802]">
              {inr(unitPrice)}
            </span>
          </div>
          {item.description ? (
            <DialogDescription className="text-xs sm:text-sm leading-relaxed text-[#1E1B19]/75">
              {item.description}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">
              {item.name} — {inr(unitPrice)}
            </DialogDescription>
          )}
        </DialogHeader>

        {(onInstantAdd || onUpdateQty) && (
          <div className="flex items-center justify-between gap-2.5 pt-3 border-t border-[#EAE6DF]">
            {onCustomize && !outOfStock && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onClose();
                  onCustomize();
                }}
                className="min-h-[42px] rounded-xl border-[#EAE6DF] bg-white text-xs font-semibold text-[#1E1B19] hover:border-[#D0A54E]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5 text-[#7B5802]" />
                Customise
              </Button>
            )}

            {outOfStock ? (
              <span className="ml-auto rounded-xl border border-[#EAE6DF] bg-white px-4 py-2.5 text-xs font-semibold text-[#1E1B19]/50">
                Unavailable
              </span>
            ) : qty > 0 && onUpdateQty ? (
              <div className="ml-auto inline-flex items-center rounded-xl border border-[#D0A54E] bg-[#1E1B19] text-[#FBF9F6]">
                <button
                  type="button"
                  onClick={() => onUpdateQty(-1)}
                  aria-label={`Decrease ${item.name}`}
                  className="grid h-10 w-10 place-items-center"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span className="w-8 text-center text-sm font-bold tabular-nums">{qty}</span>
                <button
                  type="button"
                  onClick={() => onUpdateQty(1)}
                  aria-label={`Increase ${item.name}`}
                  className="grid h-10 w-10 place-items-center"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <Button
                type="button"
                onClick={() => {
                  onInstantAdd?.();
                  onClose();
                }}
                className="flex-1 min-h-[42px] rounded-xl bg-[#1E1B19] hover:bg-[#312d2a] text-[#FBF9F6] text-xs sm:text-sm font-semibold"
              >
                <Plus className="h-4 w-4 mr-1.5 text-[#D0A54E]" />
                Add to Order · {inr(unitPrice)}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
