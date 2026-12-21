import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { classifyMenuItemDiet, resolveMenuImageUrl } from "@/lib/food-ordering-core";
import { FssaiBadge } from "./dining-category-nav";
import type { PublicMenuItem } from "./dining-dish-card";

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export function DishPhotoDialog({
  item,
  open,
  onClose,
}: {
  item: PublicMenuItem | null;
  open: boolean;
  onClose: () => void;
}) {
  if (!item) return null;
  const diet = classifyMenuItemDiet(item.dietary_type, item.name);
  const badgeType = diet === "non_veg" ? "non_veg" : "veg";
  const imgUrl = resolveMenuImageUrl(item.image_url);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg border-[#EAE6DF] bg-[#FBF9F6] text-[#1E1B19] p-4 sm:p-6">
        <DialogHeader className="space-y-2 text-left">
          {imgUrl && (
            <div className="aspect-video w-full overflow-hidden rounded-xl border border-[#EAE6DF] bg-white">
              <img src={imgUrl} alt={item.name} className="h-full w-full object-cover" />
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
              {inr(Number(item.guest_price ?? 0))}
            </span>
          </div>
          {item.description ? (
            <DialogDescription className="text-xs sm:text-sm leading-relaxed text-[#1E1B19]/75">
              {item.description}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">
              {item.name} — {inr(Number(item.guest_price ?? 0))}
            </DialogDescription>
          )}
        </DialogHeader>
      </DialogContent>
    </Dialog>
  );
}
