import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { MealSection } from "@/lib/food-ordering-core";

export interface MealSectionTab {
  key: "all" | MealSection;
  label: string;
  count: number;
}

export function FssaiBadge({ type }: { type: "veg" | "non_veg" }) {
  if (type === "veg") {
    return (
      <span
        aria-label="Pure Veg"
        title="Pure Veg"
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border-[1.5px] border-[#15803D] bg-white"
      >
        <span className="h-2 w-2 rounded-full bg-[#15803D]" />
      </span>
    );
  }
  return (
    <span
      aria-label="Non-Veg"
      title="Non-Veg"
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border-[1.5px] border-[#B91C1C] bg-white"
    >
      <span
        className="h-0 w-0 border-x-[4px] border-x-transparent border-b-[7px] border-b-[#B91C1C]"
        aria-hidden="true"
      />
    </span>
  );
}

export function DiningCategoryNav({
  categories,
  selectedCategory,
  mealSection = "all",
  mealSectionTabs = [],
  onChangeMealSection,
  dietFilter,
  totalItemsCount,
  vegCount,
  nonVegCount,
  queryText,
  onChangeQuery,
  onChangeDietFilter,
  onSelectCategory,
}: {
  categories: string[];
  selectedCategory: string;
  mealSection?: "all" | MealSection;
  mealSectionTabs?: MealSectionTab[];
  onChangeMealSection?: (val: "all" | MealSection) => void;
  dietFilter: "all" | "veg" | "non_veg";
  totalItemsCount: number;
  vegCount: number;
  nonVegCount: number;
  queryText: string;
  onChangeQuery: (val: string) => void;
  onChangeDietFilter: (val: "all" | "veg" | "non_veg") => void;
  onSelectCategory: (cat: string) => void;
}) {
  return (
    <div className="sticky top-16 z-20 border-b border-[#EAE6DF] bg-[#FBF9F6]/95 backdrop-blur-md">
      <div className="mx-auto max-w-6xl px-4 md:px-6 py-3 space-y-2.5">
        {mealSectionTabs.length > 0 && onChangeMealSection && (
          <div
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
            role="group"
            aria-label="Meal sections"
          >
            {mealSectionTabs.map((tab) => {
              const active = mealSection === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => onChangeMealSection(tab.key)}
                  className={`shrink-0 min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-semibold transition whitespace-nowrap ${
                    active
                      ? "border-[#D0A54E] bg-[#1E1B19] text-[#FBF9F6] shadow-xs"
                      : "border-[#EAE6DF] bg-white text-[#1E1B19]/80 hover:border-[#D0A54E]"
                  }`}
                >
                  {tab.label} ({tab.count})
                </button>
              );
            })}
          </div>
        )}

        {/* Search + Dietary Filter Row */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#1E1B19]/45" />
            <Input
              value={queryText}
              onChange={(e) => onChangeQuery(e.target.value)}
              placeholder="Search biryani, starters, curries, beverages..."
              aria-label="Search menu"
              className="h-10 pl-9 pr-8 bg-white border-[#EAE6DF] text-base md:text-sm text-[#1E1B19] placeholder:text-[#1E1B19]/45 focus-visible:ring-[#D0A54E]"
            />
            {queryText && (
              <button
                type="button"
                onClick={() => onChangeQuery("")}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#1E1B19]/50 hover:text-[#1E1B19]"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0" role="group" aria-label="Dietary filter">
            <button
              type="button"
              onClick={() => onChangeDietFilter("all")}
              className={`min-h-[36px] rounded-full border px-3 py-1 text-xs font-semibold transition ${
                dietFilter === "all"
                  ? "border-[#1E1B19] bg-[#1E1B19] text-[#FBF9F6]"
                  : "border-[#EAE6DF] bg-white text-[#1E1B19]/75 hover:border-[#D0A54E]"
              }`}
            >
              All ({totalItemsCount})
            </button>
            <button
              type="button"
              onClick={() => onChangeDietFilter(dietFilter === "veg" ? "all" : "veg")}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition ${
                dietFilter === "veg"
                  ? "border-[#15803D] bg-[#15803D]/10 text-[#15803D]"
                  : "border-[#EAE6DF] bg-white text-[#1E1B19]/75 hover:border-[#15803D]"
              }`}
            >
              <FssaiBadge type="veg" />
              <span>Pure Veg ({vegCount})</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeDietFilter(dietFilter === "non_veg" ? "all" : "non_veg")}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition ${
                dietFilter === "non_veg"
                  ? "border-[#B91C1C] bg-[#B91C1C]/10 text-[#B91C1C]"
                  : "border-[#EAE6DF] bg-white text-[#1E1B19]/75 hover:border-[#B91C1C]"
              }`}
            >
              <FssaiBadge type="non_veg" />
              <span>Non-Veg ({nonVegCount})</span>
            </button>
          </div>
        </div>

        {/* Horizontal Category Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
          {categories.map((cat) => {
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => onSelectCategory(cat)}
                className={`shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "border-[#7B5802] bg-[#1E1B19] text-[#FBF9F6]"
                    : "border-[#EAE6DF] bg-white text-[#1E1B19]/75 hover:border-[#D0A54E] hover:text-[#1E1B19]"
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
