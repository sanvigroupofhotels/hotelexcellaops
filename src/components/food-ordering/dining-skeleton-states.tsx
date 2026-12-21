import { Phone, RefreshCw, SearchX, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

export function DiningSkeletonState() {
  return (
    <div className="min-h-screen bg-[#FBF9F6] text-[#1E1B19]">
      <div className="border-b border-[#EAE6DF] bg-white h-16 px-4 flex items-center justify-between">
        <div className="h-6 w-40 rounded-lg bg-[#EAE6DF] animate-pulse" />
        <div className="h-8 w-24 rounded-full bg-[#EAE6DF] animate-pulse" />
      </div>
      <div className="mx-auto max-w-6xl px-4 md:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-2xl border border-[#EAE6DF] bg-white p-4 animate-pulse" />
          ))}
        </div>
        <div className="hidden lg:block lg:col-span-4 h-72 rounded-2xl border border-[#EAE6DF] bg-white animate-pulse" />
      </div>
    </div>
  );
}

export function DiningEmptySearchState({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <div className="rounded-2xl border border-[#EAE6DF] bg-white p-8 text-center space-y-3">
      <div className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-[#FBF9F6] text-[#7B5802]">
        <SearchX className="h-5 w-5" />
      </div>
      <h3 className="font-serif text-xl font-medium text-[#1E1B19]">No matching dishes found</h3>
      <p className="text-xs text-[#1E1B19]/65">
        Try clearing your search or switching dietary filters to view the full kitchen menu.
      </p>
      <Button
        type="button"
        variant="outline"
        onClick={onClearFilters}
        className="border-[#D0A54E] text-[#7B5802] hover:bg-[#FBF9F6]"
      >
        Clear Filters
      </Button>
    </div>
  );
}

export function DiningErrorState({
  phone,
  onRetry,
}: {
  phone?: string | null;
  onRetry: () => void;
}) {
  const cleanTel = (phone ?? "").replace(/[^+\d]/g, "");
  return (
    <div className="min-h-screen bg-[#FBF9F6] flex items-center justify-center p-6">
      <div className="rounded-2xl border border-[#EAE6DF] bg-white max-w-md w-full p-6 text-center space-y-4 shadow-sm">
        <div className="mx-auto h-12 w-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center">
          <XCircle className="h-6 w-6 text-rose-600" />
        </div>
        <div className="space-y-1">
          <h1 className="font-serif text-xl font-semibold text-[#1E1B19]">Unable to Load Dining Menu</h1>
          <p className="text-xs text-[#1E1B19]/65">
            We had trouble reaching the kitchen menu due to a network drop. Please try again.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 justify-center">
          <Button type="button" onClick={onRetry} className="bg-[#1E1B19] text-[#FBF9F6]">
            <RefreshCw className="h-4 w-4 mr-1.5" /> Retry
          </Button>
          {cleanTel && (
            <Button asChild variant="outline" className="border-[#EAE6DF]">
              <a href={`tel:${cleanTel}`}>
                <Phone className="h-4 w-4 mr-1.5 text-[#7B5802]" /> Call Desk
              </a>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
