import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtINR } from "@/lib/pricing";

export function BookingMobileDock({
  step,
  nights,
  roomsReq,
  showPrice,
  grandTotal,
  primaryLabel,
  primaryDisabled,
  onPrimaryClick,
}: {
  step: 1 | 2 | 3;
  nights: number;
  roomsReq: number;
  showPrice: boolean;
  grandTotal?: number;
  primaryLabel: string;
  primaryDisabled?: boolean;
  onPrimaryClick: () => void;
}) {
  return (
    <div
      className="lg:hidden fixed inset-x-0 bottom-0 z-40 border-t border-[#eae6df] bg-white/95 backdrop-blur-md px-4 pt-2.5 shadow-[0_-4px_20px_rgba(0,0,0,0.08)]"
      style={{ paddingBottom: "max(0.85rem, env(safe-area-inset-bottom, 0px))" }}
    >
      <div className="mx-auto max-w-xl space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-[#1C1B18]/75">
            Step {step} of 3 · {nights} {nights === 1 ? "Night" : "Nights"}
            {roomsReq > 0 ? ` · ${roomsReq} ${roomsReq === 1 ? "Room" : "Rooms"}` : ""}
          </span>
          {showPrice && grandTotal != null && grandTotal > 0 && (
            <span className="font-semibold tabular-nums text-[#1C1B18]">
              {fmtINR(grandTotal)} <span className="text-[10px] font-normal text-[#1C1B18]/60">incl. GST</span>
            </span>
          )}
        </div>
        <Button
          type="button"
          onClick={onPrimaryClick}
          disabled={primaryDisabled}
          className="w-full h-auto min-h-[46px] py-2.5 px-4 rounded-xl bg-[#0F7A53] hover:bg-[#0c6343] text-white text-sm font-semibold shadow-sm whitespace-normal text-center leading-snug"
        >
          <span>{primaryLabel}</span>
          <ArrowRight className="h-4 w-4 ml-1.5" />
        </Button>
      </div>
    </div>
  );
}
