import { useState } from "react";
import { Expand, Minus, Plus, SlidersHorizontal, UtensilsCrossed } from "lucide-react";
import { classifyMenuItemDiet, resolveMenuImageUrl, type MenuItemRow } from "@/lib/food-ordering-core";
import { FssaiBadge } from "./dining-category-nav";
import { DishPhotoDialog } from "./dish-photo-dialog";

export type PublicMenuItem = Omit<MenuItemRow, "vendor_price">;

const SPICY_PATTERN =
  /\b(spicy|hot|chili|chilli|pepper|peppery|mirchi|peri\s*peri|schezwan|szechuan|vindaloo|madras|gongura|andhra|chettinad|guntur|65)\b/i;

export function isSpicyDish(item: Pick<PublicMenuItem, "name" | "description" | "category">): boolean {
  const hay = `${item.name ?? ""} ${item.description ?? ""} ${item.category ?? ""}`;
  return SPICY_PATTERN.test(hay);
}

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export function DiningDishCard({
  item,
  qty,
  note,
  onInstantAdd,
  onUpdateQty,
  onCustomize,
}: {
  item: PublicMenuItem;
  qty: number;
  note?: string;
  onInstantAdd: () => void;
  onUpdateQty: (delta: number) => void;
  onCustomize: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const diet = classifyMenuItemDiet(item.dietary_type, item.name);
  const badgeType = diet === "non_veg" ? "non_veg" : "veg";
  const imgUrl = !imgFailed ? resolveMenuImageUrl(item.image_url) : "";
  const outOfStock = !item.in_stock;

  return (
    <article
      className={`rounded-2xl border bg-white p-3.5 sm:p-4 shadow-sm transition-all flex gap-3.5 justify-between ${
        qty > 0 ? "border-[#D0A54E] ring-1 ring-[#D0A54E]/25" : "border-[#EAE6DF] hover:border-[#D0A54E]/60"
      } ${outOfStock ? "opacity-60" : ""}`}
    >
      <div className="min-w-0 flex-1 flex flex-col justify-between space-y-2">
        <div className="space-y-1">
          <div className="flex items-start gap-2">
            <div className="pt-1">
              <FssaiBadge type={badgeType} />
            </div>
            <h3 className="font-serif text-base sm:text-lg font-semibold leading-snug text-[#1E1B19]">
              {item.name}
            </h3>
            {isSpicyDish(item) && (
              <span
                title="Spicy"
                className="mt-0.5 inline-flex items-center gap-0.5 rounded-full border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 shrink-0"
              >
                🌶️ Spicy
              </span>
            )}
          </div>
          {item.description && (
            <p className="text-xs leading-relaxed text-[#1E1B19]/65 line-clamp-2">{item.description}</p>
          )}
          {note && (
            <p className="text-[11px] font-medium text-[#7B5802] bg-[#FBF9F6] border border-[#EAE6DF] rounded-md px-2 py-0.5 inline-block">
              {note}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-sm sm:text-base font-semibold tabular-nums text-[#1E1B19]">
            {inr(Number(item.guest_price ?? 0))}
          </span>

          {!imgUrl && !item.image_url && (
            <div className="flex items-center gap-2">
              <DishControls
                itemName={item.name}
                qty={qty}
                outOfStock={outOfStock}
                onInstantAdd={onInstantAdd}
                onUpdateQty={onUpdateQty}
                onCustomize={onCustomize}
              />
            </div>
          )}
        </div>
      </div>

      {!imgUrl && item.image_url && (
        <div className="flex flex-col items-center gap-2 shrink-0 w-24 sm:w-28">
          <div className="grid h-20 w-24 sm:h-24 sm:w-28 place-items-center rounded-xl border border-[#EAE6DF] bg-[#FBF9F6] text-[#7B5802]/45">
            <UtensilsCrossed className="h-6 w-6" />
          </div>
          <DishControls
            itemName={item.name}
            qty={qty}
            outOfStock={outOfStock}
            onInstantAdd={onInstantAdd}
            onUpdateQty={onUpdateQty}
            onCustomize={onCustomize}
          />
        </div>
      )}

      {imgUrl && (
        <div className="flex flex-col items-center gap-2 shrink-0 w-24 sm:w-28">
          <div
            role="button"
            tabIndex={0}
            aria-label={`View photo of ${item.name}`}
            onClick={() => setPhotoOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setPhotoOpen(true);
              }
            }}
            className="group relative h-20 w-24 sm:h-24 sm:w-28 overflow-hidden rounded-xl border border-[#EAE6DF] bg-[#FBF9F6] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D0A54E]"
          >
            <img
              src={imgUrl}
              alt={item.name}
              loading="lazy"
              onError={() => setImgFailed(true)}
              className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-200"
            />
            <span className="absolute bottom-1 right-1 grid h-5 w-5 place-items-center rounded-md bg-black/55 text-white opacity-80 group-hover:opacity-100 transition-opacity">
              <Expand className="h-3 w-3" />
            </span>
          </div>
          <DishControls
            itemName={item.name}
            qty={qty}
            outOfStock={outOfStock}
            onInstantAdd={onInstantAdd}
            onUpdateQty={onUpdateQty}
            onCustomize={onCustomize}
          />
        </div>
      )}

      <DishPhotoDialog
        item={item}
        open={photoOpen}
        qty={qty}
        outOfStock={outOfStock}
        onClose={() => setPhotoOpen(false)}
        onInstantAdd={onInstantAdd}
        onUpdateQty={onUpdateQty}
        onCustomize={onCustomize}
      />
    </article>
  );
}

function DishControls({
  itemName,
  qty,
  outOfStock,
  onInstantAdd,
  onUpdateQty,
  onCustomize,
}: {
  itemName: string;
  qty: number;
  outOfStock: boolean;
  onInstantAdd: () => void;
  onUpdateQty: (delta: number) => void;
  onCustomize: () => void;
}) {
  if (outOfStock) {
    return (
      <span className="rounded-lg border border-[#EAE6DF] bg-[#FBF9F6] px-2.5 py-1 text-[11px] font-medium text-[#1E1B19]/50">
        Unavailable
      </span>
    );
  }

  if (qty === 0) {
    return (
      <div className="flex flex-col items-center gap-1">
        <button
          type="button"
          onClick={onInstantAdd}
          aria-label={`Add ${itemName}`}
          className="min-h-[34px] min-w-[78px] rounded-xl border border-[#D0A54E] bg-white px-3 py-1 text-xs font-bold tracking-wide text-[#7B5802] shadow-xs hover:bg-[#1E1B19] hover:text-[#FBF9F6] hover:border-[#1E1B19] transition-colors"
        >
          + ADD
        </button>
        <button
          type="button"
          onClick={onCustomize}
          className="inline-flex items-center gap-1 text-[10px] font-medium text-[#1E1B19]/60 hover:text-[#7B5802]"
        >
          <SlidersHorizontal className="h-2.5 w-2.5" /> Customise
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-1">
      <div className="inline-flex items-center rounded-xl border border-[#1E1B19] bg-[#1E1B19] text-[#FBF9F6] shadow-xs">
        <button
          type="button"
          onClick={() => onUpdateQty(-1)}
          aria-label={`Decrease ${itemName}`}
          className="grid h-8 w-8 place-items-center hover:text-[#D0A54E]"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <output className="w-6 text-center text-xs font-bold tabular-nums">{qty}</output>
        <button
          type="button"
          onClick={() => onUpdateQty(1)}
          aria-label={`Increase ${itemName}`}
          className="grid h-8 w-8 place-items-center hover:text-[#D0A54E]"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      <button
        type="button"
        onClick={onCustomize}
        className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#7B5802] hover:underline"
      >
        <SlidersHorizontal className="h-2.5 w-2.5" /> Customise
      </button>
    </div>
  );
}
