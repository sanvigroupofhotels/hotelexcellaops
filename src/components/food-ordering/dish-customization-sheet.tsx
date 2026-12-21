import { useEffect, useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { classifyMenuItemDiet, resolveMenuImageUrl } from "@/lib/food-ordering-core";
import {
  formatDishNoteWithSpice,
  parseDishNoteAndSpice,
  SPICE_LEVELS,
  type SpiceLevel,
} from "@/lib/food-ordering-dining";
import { FssaiBadge } from "./dining-category-nav";
import type { PublicMenuItem } from "./dining-dish-card";

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export function DishCustomizationSheet({
  item,
  initialQty,
  initialRawNote,
  onClose,
  onSave,
}: {
  item: PublicMenuItem | null;
  initialQty: number;
  initialRawNote?: string;
  onClose: () => void;
  onSave: (qty: number, formattedNote: string) => void;
}) {
  const [qty, setQty] = useState(Math.max(1, initialQty));
  const [spice, setSpice] = useState<SpiceLevel | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!item) return;
    setQty(Math.max(1, initialQty || 1));
    const parsed = parseDishNoteAndSpice(initialRawNote);
    setSpice(parsed.spice);
    setNote(parsed.note);
  }, [item, initialQty, initialRawNote]);

  if (!item) return null;

  const diet = classifyMenuItemDiet(item.dietary_type, item.name);
  const imgUrl = resolveMenuImageUrl(item.image_url);
  const unitPrice = Number(item.guest_price ?? 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 sm:p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={`Customise ${item.name}`}
    >
      <div className="w-full sm:max-w-md max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-[#EAE6DF] bg-[#FBF9F6] text-[#1E1B19] shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 border-b border-[#EAE6DF] bg-white px-5 py-4 shrink-0">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="pt-1">
              <FssaiBadge type={diet === "non_veg" ? "non_veg" : "veg"} />
            </div>
            <div className="min-w-0">
              <h3 className="font-serif text-lg font-semibold leading-snug text-[#1E1B19]">{item.name}</h3>
              <p className="text-xs font-semibold text-[#7B5802] tabular-nums">{inr(unitPrice)}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close customisation"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-[#EAE6DF] bg-[#FBF9F6] text-[#1E1B19] hover:bg-[#1E1B19] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {imgUrl && (
            <div className="aspect-[16/9] w-full overflow-hidden rounded-xl border border-[#EAE6DF] bg-white">
              <img src={imgUrl} alt={item.name} className="h-full w-full object-cover" />
            </div>
          )}

          {item.description && <p className="text-xs text-[#1E1B19]/70 leading-relaxed">{item.description}</p>}

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#7B5802]">Spice Preference (Optional)</p>
            <div className="grid grid-cols-3 gap-2">
              {SPICE_LEVELS.map((level) => {
                const active = spice === level;
                return (
                  <button
                    key={level}
                    type="button"
                    onClick={() => setSpice(active ? null : level)}
                    className={`min-h-[38px] rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      active
                        ? "border-[#1E1B19] bg-[#1E1B19] text-[#FBF9F6]"
                        : "border-[#EAE6DF] bg-white text-[#1E1B19]/80 hover:border-[#D0A54E]"
                    }`}
                  >
                    {level}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="dish-kitchen-note" className="block text-xs font-semibold uppercase tracking-wider text-[#7B5802]">
              Cooking Instructions
            </label>
            <Textarea
              id="dish-kitchen-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={200}
              placeholder="e.g. Less oil, no onions, extra green chilies"
              className="bg-white border-[#EAE6DF] text-sm text-[#1E1B19] placeholder:text-[#1E1B19]/45 focus-visible:ring-[#D0A54E]"
            />
          </div>
        </div>

        <div
          className="border-t border-[#EAE6DF] bg-white px-5 py-3.5 flex items-center justify-between gap-3 shrink-0"
          style={{ paddingBottom: "max(0.85rem, env(safe-area-inset-bottom, 0px))" }}
        >
          <div className="inline-flex items-center rounded-xl border border-[#EAE6DF] bg-[#FBF9F6]">
            <button
              type="button"
              onClick={() => setQty((q) => Math.max(1, q - 1))}
              aria-label="Decrease quantity"
              className="grid h-10 w-10 place-items-center text-[#1E1B19]"
            >
              <Minus className="h-4 w-4" />
            </button>
            <output className="w-8 text-center text-sm font-bold tabular-nums">{qty}</output>
            <button
              type="button"
              onClick={() => setQty((q) => Math.min(20, q + 1))}
              aria-label="Increase quantity"
              className="grid h-10 w-10 place-items-center text-[#1E1B19]"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>

          <Button
            type="button"
            onClick={() => onSave(qty, formatDishNoteWithSpice(spice, note))}
            className="flex-1 min-h-[44px] rounded-xl bg-[#1E1B19] hover:bg-[#312d2a] text-[#FBF9F6] text-sm font-semibold"
          >
            {initialQty > 0 ? "Update Dish in Cart" : "Add to Order"} · {inr(unitPrice * qty)}
          </Button>
        </div>
      </div>
    </div>
  );
}
