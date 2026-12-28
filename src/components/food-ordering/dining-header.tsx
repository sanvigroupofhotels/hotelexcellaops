import { useState } from "react";
import { Check, ClipboardList, Pencil, Phone, UtensilsCrossed } from "lucide-react";
import { Input } from "@/components/ui/input";

export function DiningHeader({
  hotelName,
  logoUrl,
  roomNumber,
  multiRooms,
  deskPhone,
  onChangeRoom,
  onCheckOrderStatus,
}: {
  hotelName: string;
  logoUrl?: string | null;
  roomNumber: string;
  multiRooms: string[];
  deskPhone?: string | null;
  onChangeRoom: (nextRoom: string) => void;
  onCheckOrderStatus?: () => void;
}) {
  const [editingRoom, setEditingRoom] = useState(false);
  const [draftRoom, setDraftRoom] = useState(roomNumber);
  const cleanTel = (deskPhone ?? "").replace(/[^+\d]/g, "");

  return (
    <header className="sticky top-0 z-30 border-b border-[#EAE6DF] bg-[#FBF9F6]/95 backdrop-blur-md">
      <div className="mx-auto max-w-6xl px-4 md:px-6 h-16 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {logoUrl ? (
            <img
              src={logoUrl}
              alt={hotelName}
              className="h-9 w-9 rounded-lg object-contain border border-[#EAE6DF] bg-white p-0.5 shrink-0"
            />
          ) : (
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#1E1B19] text-[#D0A54E]">
              <UtensilsCrossed className="h-4 w-4" />
            </span>
          )}
          <div className="min-w-0">
            <p className="font-serif text-lg md:text-xl font-semibold leading-tight text-[#1E1B19] truncate">
              {hotelName}
            </p>
            <p className="text-[10px] font-medium uppercase tracking-[0.18em] text-[#7B5802] truncate">
              In-Room Dining
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onCheckOrderStatus && (
            <button
              type="button"
              onClick={onCheckOrderStatus}
              className="h-8 rounded-lg border border-[#EAE6DF] bg-white px-2.5 text-xs font-medium text-[#1E1B19] hover:border-[#D0A54E] inline-flex items-center gap-1.5"
            >
              <ClipboardList className="h-3.5 w-3.5 text-[#7B5802]" />
              <span className="hidden sm:inline">Check Order Status</span>
              <span className="sm:hidden">Status</span>
            </button>
          )}
          {editingRoom ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onChangeRoom(draftRoom.trim());
                setEditingRoom(false);
              }}
              className="flex items-center gap-1"
            >
              {multiRooms.length > 1 ? (
                <select
                  aria-label="Select room"
                  value={draftRoom}
                  onChange={(e) => {
                    onChangeRoom(e.target.value);
                    setEditingRoom(false);
                  }}
                  className="h-8 rounded-lg border border-[#D0A54E] bg-white px-2 text-xs font-semibold text-[#1E1B19]"
                >
                  {multiRooms.map((r) => (
                    <option key={r} value={r}>
                      Room {r}
                    </option>
                  ))}
                  <option value="">Walk-in / Lobby</option>
                </select>
              ) : (
                <>
                  <Input
                    value={draftRoom}
                    onChange={(e) => setDraftRoom(e.target.value)}
                    placeholder="Room #"
                    aria-label="Room number"
                    className="h-8 w-20 bg-white border-[#D0A54E] text-xs font-semibold text-[#1E1B19]"
                    autoFocus
                  />
                  <button
                    type="submit"
                    aria-label="Save room number"
                    className="grid h-8 w-8 place-items-center rounded-lg bg-[#1E1B19] text-[#FBF9F6]"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setDraftRoom(roomNumber);
                setEditingRoom(true);
              }}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#D0A54E]/50 bg-white px-3 py-1 text-xs font-semibold text-[#1E1B19] hover:border-[#7B5802] transition-colors"
              title="Tap to change room or select walk-in"
            >
              <span className="sm:hidden">{roomNumber ? `Rm ${roomNumber}` : "Select Room"}</span>
              <span className="hidden sm:inline">{roomNumber ? `Room ${roomNumber}` : "Walk-in / Select Room"}</span>
              <Pencil className="h-3 w-3 text-[#7B5802]" />
            </button>
          )}

          {cleanTel && (
            <a
              href={`tel:${cleanTel}`}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#EAE6DF] bg-white px-3 py-1 text-xs font-semibold text-[#1E1B19] hover:border-[#D0A54E] transition-colors"
              aria-label="Call reception desk"
            >
              <Phone className="h-3.5 w-3.5 text-[#7B5802]" />
              <span className="hidden sm:inline">Call Desk</span>
            </a>
          )}
        </div>
      </div>
    </header>
  );
}
