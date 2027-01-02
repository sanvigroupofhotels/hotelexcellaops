import { useEffect, useRef, useState, type RefObject } from "react";
import { CalendarDays, ChevronDown, Clock, Minus, Plus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EARLY_CHECK_IN_SLOTS, LATE_CHECK_OUT_SLOTS, type EarlyCheckInSlot, type LateCheckOutSlot } from "@/lib/mock-data";

export function StepperCounter({
  label,
  value,
  min = 0,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex items-center gap-2 shrink-0">
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="h-11 w-11 md:h-9 md:w-9 rounded-full border-[#d8d1c5] bg-white text-[#1C1B18] hover:bg-[#1C1B18] hover:text-white"
        aria-label={`Decrease ${label}`}
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      >
        <Minus className="h-4 w-4" />
      </Button>
      <output aria-label={`${label} count`} className="w-7 text-center tabular-nums font-semibold text-[#1C1B18]">
        {value}
      </output>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="h-11 w-11 md:h-9 md:w-9 rounded-full border-[#d8d1c5] bg-white text-[#1C1B18] hover:bg-[#1C1B18] hover:text-white"
        aria-label={`Increase ${label}`}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        <Plus className="h-4 w-4" />
      </Button>
    </div>
  );
}

function formatDisplayDate(val: string) {
  if (!val) return { day: "--", monthYear: "Select date" };
  const d = new Date(`${val}T00:00:00`);
  if (isNaN(d.getTime())) return { day: val, monthYear: "" };
  return {
    day: d.toLocaleDateString("en-IN", { day: "2-digit" }),
    monthYear: d.toLocaleDateString("en-IN", { month: "short", year: "numeric" }),
  };
}

export function BookingStepStay({
  minDate,
  checkIn,
  checkOut,
  nights,
  adults,
  children,
  earlySlot,
  lateSlot,
  exactArrival,
  exactDeparture,
  checkInLabel,
  checkOutLabel,
  onChangeCheckIn,
  onChangeCheckOut,
  onChangeAdults,
  onChangeChildren,
  onChangeEarlySlot,
  onChangeLateSlot,
  onChangeExactArrival,
  onChangeExactDeparture,
}: {
  minDate: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  adults: number;
  children: number;
  earlySlot: EarlyCheckInSlot | null;
  lateSlot: LateCheckOutSlot | null;
  exactArrival: string;
  exactDeparture: string;
  checkInLabel: string;
  checkOutLabel: string;
  onChangeCheckIn: (val: string) => void;
  onChangeCheckOut: (val: string) => void;
  onChangeAdults: (val: number) => void;
  onChangeChildren: (val: number) => void;
  onChangeEarlySlot: (val: EarlyCheckInSlot | null) => void;
  onChangeLateSlot: (val: LateCheckOutSlot | null) => void;
  onChangeExactArrival: (val: string) => void;
  onChangeExactDeparture: (val: string) => void;
}) {
  const [timingOpen, setTimingOpen] = useState(Boolean(earlySlot || lateSlot));
  const [adultsDraft, setAdultsDraft] = useState(String(adults));
  const [childrenDraft, setChildrenDraft] = useState(String(children));
  const checkInRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setAdultsDraft(String(adults));
  }, [adults]);

  useEffect(() => {
    setChildrenDraft(String(children));
  }, [children]);
  const checkOutRef = useRef<HTMLInputElement>(null);
  const checkInDisplay = formatDisplayDate(checkIn);
  const checkOutDisplay = formatDisplayDate(checkOut);

  function openDatePicker(ref: RefObject<HTMLInputElement | null>) {
    const el = ref.current;
    if (!el) return;
    try {
      (el as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
    } catch {
      // Browsers without showPicker or non-gesture calls fall back to native focus/click
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-serif text-lg font-medium text-[#1C1B18]">1. Stay Dates & Guests</h3>
          <p className="text-xs text-[#1C1B18]/65">Check-in {checkInLabel} · Check-out {checkOutLabel}</p>
        </div>
        {nights > 0 && (
          <span className="rounded-full border border-[#CFA459]/40 bg-[#FBF9F6] px-3 py-1 text-xs font-semibold text-[#7A5814]">
            {nights} {nights === 1 ? "Night" : "Nights"}
          </span>
        )}
      </div>

      {/* Stylized Check-in & Check-out Calendar Boxes */}
      <div className="grid grid-cols-2 gap-3">
        <label
          onClick={() => openDatePicker(checkInRef)}
          className="relative block cursor-pointer rounded-xl border border-[#d8d1c5] bg-[#FBF9F6] px-3.5 py-3 hover:border-[#CFA459] transition-colors min-h-[68px]"
        >
          <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#7A5814]">
            <CalendarDays className="h-3.5 w-3.5" /> Check-in
          </span>
          <span className="mt-1 flex items-baseline gap-1.5">
            <span className="font-serif text-2xl font-semibold leading-none text-[#1C1B18]">{checkInDisplay.day}</span>
            <span className="text-xs text-[#1C1B18]/70 truncate">{checkInDisplay.monthYear}</span>
          </span>
          <input
            ref={checkInRef}
            type="date"
            aria-label="Check-in"
            min={minDate}
            value={checkIn}
            onChange={(e) => onChangeCheckIn(e.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>

        <label
          onClick={() => openDatePicker(checkOutRef)}
          className="relative block cursor-pointer rounded-xl border border-[#d8d1c5] bg-[#FBF9F6] px-3.5 py-3 hover:border-[#CFA459] transition-colors min-h-[68px]"
        >
          <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#7A5814]">
            <CalendarDays className="h-3.5 w-3.5" /> Check-out
          </span>
          <span className="mt-1 flex items-baseline gap-1.5">
            <span className="font-serif text-2xl font-semibold leading-none text-[#1C1B18]">{checkOutDisplay.day}</span>
            <span className="text-xs text-[#1C1B18]/70 truncate">{checkOutDisplay.monthYear}</span>
          </span>
          <input
            ref={checkOutRef}
            type="date"
            aria-label="Check-out"
            min={checkIn || minDate}
            value={checkOut}
            onChange={(e) => onChangeCheckOut(e.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
      </div>

      {/* Guest Counts */}
      <div className="rounded-xl border border-[#eae6df] bg-[#FBF9F6] p-3.5 space-y-2.5">
        <Label className="flex items-center gap-1.5 text-xs font-medium text-[#1C1B18]/80">
          <Users className="h-3.5 w-3.5 text-[#7A5814]" /> Guests
        </Label>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-[#eae6df] px-3 py-2">
            <div>
              <span className="block text-xs font-medium text-[#1C1B18]">Adults</span>
              <span className="block text-[10px] text-[#1C1B18]/55">Age 12+</span>
            </div>
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={60}
              aria-label="adults count"
              value={adultsDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setAdultsDraft(raw);
                const parsed = Number.parseInt(raw, 10);
                if (Number.isFinite(parsed) && parsed >= 1) {
                  onChangeAdults(Math.min(60, parsed));
                }
              }}
              onBlur={() => {
                const n = Math.min(60, Math.max(1, Number.parseInt(adultsDraft, 10) || adults || 2));
                setAdultsDraft(String(n));
                onChangeAdults(n);
              }}
              className="h-10 w-16 text-center font-semibold tabular-nums border-[#d8d1c5] bg-[#FBF9F6] text-[#1C1B18]"
            />
          </div>
          <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-[#eae6df] px-3 py-2">
            <div>
              <span className="block text-xs font-medium text-[#1C1B18]">Children</span>
              <span className="block text-[10px] text-[#1C1B18]/55">Under 12 yrs</span>
            </div>
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={40}
              aria-label="children count"
              value={childrenDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setChildrenDraft(raw);
                const parsed = Number.parseInt(raw, 10);
                if (Number.isFinite(parsed) && parsed >= 0) {
                  onChangeChildren(Math.min(40, parsed));
                }
              }}
              onBlur={() => {
                const n = Math.min(40, Math.max(0, Number.parseInt(childrenDraft, 10) || 0));
                setChildrenDraft(String(n));
                onChangeChildren(n);
              }}
              className="h-10 w-16 text-center font-semibold tabular-nums border-[#d8d1c5] bg-[#FBF9F6] text-[#1C1B18]"
            />
          </div>
        </div>
      </div>

      {/* Optional Timing Window Disclosure */}
      <div className="rounded-xl border border-[#eae6df] bg-[#FBF9F6]/60">
        <button
          type="button"
          onClick={() => setTimingOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-[#1C1B18] hover:text-[#7A5814]"
        >
          <span className="inline-flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 text-[#7A5814]" />
            Need early check-in or late check-out?
            {(earlySlot || lateSlot) && (
              <span className="rounded-full bg-[#CFA459]/20 px-2 py-0.5 text-[10px] font-semibold text-[#7A5814]">
                Custom
              </span>
            )}
          </span>
          <ChevronDown className={`h-4 w-4 text-[#7A5814] transition-transform ${timingOpen ? "rotate-180" : ""}`} />
        </button>

        {timingOpen && (
          <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-[#eae6df]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="arrival-slot" className="text-xs font-medium text-[#1C1B18]/80">
                  Expected check-in time
                </Label>
                <Select
                  value={earlySlot ?? "standard"}
                  onValueChange={(value) => onChangeEarlySlot(value === "standard" ? null : (value as EarlyCheckInSlot))}
                >
                  <SelectTrigger
                    id="arrival-slot"
                    className="w-full h-auto min-h-11 bg-white border-[#ddd6ca] text-[#1C1B18] text-left whitespace-normal [&>span]:line-clamp-none"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="standard">Standard ({checkInLabel} onwards) · Included</SelectItem>
                    {EARLY_CHECK_IN_SLOTS.map((slot) => (
                      <SelectItem key={slot.value} value={slot.value}>
                        {slot.label.replace(/\s*\(.*\)/, "")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {earlySlot === "before-6" && (
                  <div className="space-y-1.5 pt-1 pl-2 border-l-2 border-[#CFA459]">
                    <Label htmlFor="exact-arrival-time" className="text-xs font-medium text-[#1C1B18]">
                      Expected arrival: Before 6:00 AM
                    </Label>
                    <Input
                      id="exact-arrival-time"
                      type="time"
                      value={exactArrival}
                      onChange={(e) => onChangeExactArrival(e.target.value)}
                      className="h-10 max-w-xs bg-white border-[#ddd6ca] text-[#1C1B18]"
                    />
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="departure-slot" className="text-xs font-medium text-[#1C1B18]/80">
                  Expected check-out time
                </Label>
                <Select
                  value={lateSlot ?? "standard"}
                  onValueChange={(value) => onChangeLateSlot(value === "standard" ? null : (value as LateCheckOutSlot))}
                >
                  <SelectTrigger
                    id="departure-slot"
                    className="w-full h-auto min-h-11 bg-white border-[#ddd6ca] text-[#1C1B18] text-left whitespace-normal [&>span]:line-clamp-none"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="standard">Standard (by {checkOutLabel}) · Included</SelectItem>
                    {LATE_CHECK_OUT_SLOTS.map((slot) => (
                      <SelectItem key={slot.value} value={slot.value}>
                        {slot.label.replace(/\s*\(.*\)/, "")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {lateSlot === "after-4pm" && (
                  <div className="space-y-1.5 pt-1 pl-2 border-l-2 border-[#CFA459]">
                    <Label htmlFor="exact-departure-time" className="text-xs font-medium text-[#1C1B18]">
                      Expected departure time (After 4:00 PM)
                    </Label>
                    <Input
                      id="exact-departure-time"
                      type="time"
                      value={exactDeparture}
                      onChange={(e) => onChangeExactDeparture(e.target.value)}
                      className="h-10 max-w-xs bg-white border-[#ddd6ca] text-[#1C1B18]"
                    />
                  </div>
                )}
              </div>
            </div>
            <p className="text-[11px] text-[#1C1B18]/60">
              Early check-in and late check-out charges are per room, subject to availability.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
