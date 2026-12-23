import { useState } from "react";
import { BedDouble, Image as ImageIcon, Maximize2, PlayCircle, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { EngineCategory } from "@/lib/whatsapp-booking-selection";
import { resolveCategoryPresentation, type CategoryPresentation } from "@/lib/booking-engine-catalog";
import { StepperCounter } from "./booking-step-stay";
import { RoomTourDialog } from "./room-tour-dialog";

export function BookingStepRooms({
  types,
  counts,
  guestsPerRoom,
  roomsReq,
  loading,
  validDates,
  availabilityError,
  selectionError,
  isDefaultProperty,
  onRetryAvailability,
  onChangeCount,
  onChangeGuestsPerRoom,
}: {
  types: EngineCategory[];
  counts: Record<string, number>;
  guestsPerRoom: Record<string, number>;
  roomsReq: number;
  loading: boolean;
  validDates: boolean;
  availabilityError: string;
  selectionError: string;
  isDefaultProperty: boolean;
  onRetryAvailability: () => void;
  onChangeCount: (roomTypeKey: string, count: number) => void;
  onChangeGuestsPerRoom: (roomTypeKey: string, adultsPerRoom: number) => void;
}) {
  const [tourTarget, setTourTarget] = useState<{ name: string; meta: CategoryPresentation } | null>(null);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Label className="font-serif text-lg font-medium text-[#1C1B18]">2. Choose Your Rooms</Label>
        <span
          role="status"
          className="rounded-full bg-[#FBF9F6] border border-[#CFA459]/40 px-2.5 py-0.5 text-[11px] font-semibold text-[#7A5814]"
        >
          {roomsReq ? `Selected: ${roomsReq} ${roomsReq === 1 ? "room" : "rooms"}` : "Select at least 1 room"}
        </span>
      </div>

      {loading && (
        <div className="space-y-2.5" role="status" aria-label="Loading room availability">
          <p className="text-xs text-[#1C1B18]/60">Checking live room availability{"\u2026"}</p>
          <div className="h-28 rounded-xl border border-[#eae6df] bg-[#FBF9F6] animate-pulse" />
          <div className="h-28 rounded-xl border border-[#eae6df] bg-[#FBF9F6] animate-pulse" />
        </div>
      )}

      {availabilityError && (
        <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-3">
          <p className="text-sm text-rose-700" role="alert">{availabilityError}</p>
          {validDates && (
            <Button
              type="button"
              variant="outline"
              className="border-rose-300 text-rose-700 bg-white"
              disabled={loading}
              onClick={onRetryAvailability}
            >
              Retry checking availability
            </Button>
          )}
        </div>
      )}

      {!loading && !availabilityError && (!types.length || types.every((t) => (Number(t.available) || 0) <= 0)) && (
        <p className="text-sm text-rose-700 rounded-xl border border-rose-200 bg-rose-50 p-4" role="alert">
          No rooms available for these dates. Please choose other dates or contact Reception.
        </p>
      )}

      {!loading &&
        !availabilityError &&
        types.map((t) => {
          const available = Math.max(0, Number(t.available) || 0);
          const isSoldOut = available <= 0;
          const count = isSoldOut ? 0 : Math.min(counts[t.room_type_key] ?? 0, available);
          const perRoom = guestsPerRoom[t.room_type_key] ?? 2;
          const meta = resolveCategoryPresentation(t.type, isDefaultProperty);
          const thumb = meta.photos[0];

          return (
            <div
              key={t.room_type_key}
              className={`rounded-xl border p-3.5 sm:p-4 space-y-3 transition-colors ${
                isSoldOut
                  ? "border-[#eae6df] bg-[#FBF9F6] opacity-70"
                  : count > 0
                    ? "border-[#CFA459] bg-[#fcf8f0]"
                    : "border-[#eae6df] bg-white hover:border-[#d8d1c5]"
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="flex gap-3 min-w-0">
                  {thumb && (
                    <button
                      type="button"
                      onClick={() => setTourTarget({ name: t.type, meta })}
                      className="relative h-20 w-24 shrink-0 overflow-hidden rounded-lg border border-[#eae6df] bg-black/5 group"
                      aria-label={`View ${t.type} photos and tour`}
                    >
                      <img
                        src={thumb}
                        alt={t.type}
                        className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                      />
                    </button>
                  )}

                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-serif text-xl font-medium leading-tight text-[#1C1B18]">{t.type}</p>
                      {isSoldOut && (
                        <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-rose-700">
                          Sold Out
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#1C1B18]/70">
                      {meta.areaSqFt && (
                        <span className="inline-flex items-center gap-1">
                          <Maximize2 className="h-3 w-3 text-[#7A5814]" /> {meta.areaSqFt}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        <BedDouble className="h-3 w-3 text-[#7A5814]" /> {meta.bedType}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Users className="h-3 w-3 text-[#7A5814]" /> {meta.maxGuestsLabel}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {meta.amenities.slice(0, 4).map((amenity) => (
                        <span
                          key={amenity}
                          className="rounded-md border border-[#eae6df] bg-[#FBF9F6] px-2 py-0.5 text-[10px] font-medium text-[#1C1B18]/75"
                        >
                          {amenity}
                        </span>
                      ))}
                    </div>

                    {(meta.photos.length > 0 || meta.tourEmbedUrl) && (
                      <button
                        type="button"
                        onClick={() => setTourTarget({ name: t.type, meta })}
                        className="inline-flex items-center gap-1 pt-0.5 text-[11px] font-semibold text-[#7A5814] hover:underline"
                      >
                        {meta.tourEmbedUrl ? (
                          <>
                            <PlayCircle className="h-3.5 w-3.5" /> Photos & Room Tour
                          </>
                        ) : (
                          <>
                            <ImageIcon className="h-3.5 w-3.5" /> View Photos
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-2 pt-1 sm:pt-0">
                  <span className="text-xs font-medium text-[#1C1B18]/65 sm:hidden">Rooms</span>
                  <StepperCounter
                    label={t.type}
                    value={count}
                    max={available}
                    onChange={(value) => onChangeCount(t.room_type_key, Math.min(value, available))}
                  />
                </div>
              </div>

              {count > 0 && (
                <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[#eae6df] text-xs">
                  <span className="text-[#1C1B18]/70">
                    Guests / room
                    {perRoom > 2 ? ` (+${perRoom - 2} extra ₹${((perRoom - 2) * 500).toLocaleString("en-IN")}/n)` : ""}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3].map((gp) => (
                      <button
                        key={gp}
                        type="button"
                        onClick={() => onChangeGuestsPerRoom(t.room_type_key, gp)}
                        className={`min-h-[36px] min-w-[36px] rounded-md border px-2 text-xs font-semibold transition ${
                          perRoom === gp
                            ? "border-[#CFA459] bg-[#1C1B18] text-[#FBF9F6]"
                            : "border-[#d8d1c5] bg-white text-[#1C1B18]/70 hover:text-[#1C1B18]"
                        }`}
                      >
                        {gp}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}

      {!roomsReq && !loading && (
        <p className="text-xs text-[#1C1B18]/60">Select at least one room to continue and view pricing.</p>
      )}
      {selectionError && (
        <p className="text-sm text-rose-700" role="alert">
          {selectionError}
        </p>
      )}

      <RoomTourDialog
        open={Boolean(tourTarget)}
        roomName={tourTarget?.name ?? ""}
        meta={tourTarget?.meta ?? { photos: [], bedType: "", maxGuestsLabel: "", amenities: [] }}
        onClose={() => setTourTarget(null)}
      />
    </div>
  );
}
