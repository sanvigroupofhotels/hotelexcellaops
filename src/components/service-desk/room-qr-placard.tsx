import { useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Printer, Wifi, Phone, Sparkles } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { getGuestPortalUrl, getPropertyDisplayName, DEFAULT_RECEPTION_PHONE } from "@/lib/property-domain";
import { parseRoomGuideNotes } from "@/lib/guest-service-desk";
import type { RoomRow } from "@/lib/rooms-api";

export function buildRoomQrUrl(propertyId: string, serviceQrToken?: string | null): string {
  const base = getGuestPortalUrl(propertyId, "").replace(/\/portal\/?$/, "");
  if (!serviceQrToken) return `${base}/portal`;
  return `${base}/portal?roomToken=${encodeURIComponent(serviceQrToken)}`;
}

export interface RoomQrPlacardProps {
  room: RoomRow;
  propertyId: string;
  propertyName: string;
  receptionPhone?: string | null;
  fallbackWifiSsid?: string | null;
  fallbackWifiPassword?: string | null;
}

export function RoomQrPlacard({
  room,
  propertyId,
  propertyName,
  receptionPhone,
  fallbackWifiSsid,
  fallbackWifiPassword,
}: RoomQrPlacardProps) {
  const guide = parseRoomGuideNotes((room as any).guide_notes);
  const qrToken = (room as any).service_qr_token as string | undefined;
  const qrUrl = buildRoomQrUrl(propertyId, qrToken);
  const wifiSsid = guide.wifi_ssid || fallbackWifiSsid || "";
  const wifiPass = guide.wifi_password || fallbackWifiPassword || "";
  const phoneDisplay = (receptionPhone || DEFAULT_RECEPTION_PHONE).trim();

  return (
    <div className="qr-placard-card rounded-xl border-2 border-amber-500/40 bg-white text-zinc-900 p-5 flex flex-col items-center text-center justify-between gap-3 shadow-sm print:shadow-none print:border-amber-600/60">
      <div className="space-y-1 w-full">
        <div className="inline-flex items-center gap-1.5 text-[10px] uppercase tracking-[0.2em] text-amber-700 font-semibold">
          <Sparkles className="h-3 w-3" /> {propertyName}
        </div>
        <div className="font-display text-2xl font-bold tracking-tight text-zinc-900">
          Room {room.room_number}
        </div>
        <div className="text-[11px] text-zinc-500 uppercase tracking-wider">
          {room.room_type}
        </div>
      </div>

      <div className="rounded-lg border border-amber-500/30 bg-white p-2.5">
        <QRCodeSVG value={qrUrl} size={148} level="M" includeMargin={false} />
      </div>

      <div className="space-y-0.5">
        <div className="text-xs font-semibold text-zinc-900">
          Scan for Room Service &amp; Housekeeping
        </div>
        <div className="text-[11px] text-zinc-600">
          త్వరిత గది సేవలకు స్కాన్ చేయండి
        </div>
      </div>

      <div className="w-full border-t border-zinc-200 pt-2.5 space-y-1 text-[11px] text-zinc-700">
        {(wifiSsid || wifiPass) && (
          <div className="flex items-center justify-center gap-1.5 flex-wrap">
            <Wifi className="h-3 w-3 text-amber-700 shrink-0" />
            {wifiSsid && <span>Wi-Fi: <strong>{wifiSsid}</strong></span>}
            {wifiPass && <span>· Pass: <strong>{wifiPass}</strong></span>}
          </div>
        )}
        <div className="flex items-center justify-center gap-1.5 text-zinc-600">
          <Phone className="h-3 w-3 text-amber-700 shrink-0" />
          <span>Call Front Desk: {phoneDisplay}</span>
        </div>
      </div>
    </div>
  );
}

export function RoomQrPlacardsModal({
  open,
  onOpenChange,
  rooms,
  propertyId,
  propertyName,
  receptionPhone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rooms: RoomRow[];
  propertyId: string;
  propertyName?: string;
  receptionPhone?: string | null;
}) {
  const activeRooms = useMemo(
    () =>
      rooms
        .filter((r) => r.active !== false && r.property_id === propertyId)
        .sort((a, b) => a.room_number.localeCompare(b.room_number, undefined, { numeric: true })),
    [rooms, propertyId],
  );
  const floors = useMemo(
    () => Array.from(new Set(activeRooms.map((r) => r.floor))).sort((a, b) => a - b),
    [activeRooms],
  );

  const [floorFilter, setFloorFilter] = useState<string>("all");
  const [selectedIds, setSelectedIds] = useState<Set<string> | null>(null);

  const floorRooms = useMemo(
    () =>
      floorFilter === "all"
        ? activeRooms
        : activeRooms.filter((r) => String(r.floor) === floorFilter),
    [activeRooms, floorFilter],
  );

  const effectiveSelected = useMemo(() => {
    if (!selectedIds) return new Set(floorRooms.map((r) => r.id));
    return selectedIds;
  }, [selectedIds, floorRooms]);

  const printableRooms = useMemo(
    () => floorRooms.filter((r) => effectiveSelected.has(r.id)),
    [floorRooms, effectiveSelected],
  );

  const toggleRoom = (id: string) => {
    const next = new Set(effectiveSelected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const resolvedPropName = propertyName || getPropertyDisplayName(propertyId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto print:max-w-none print:max-h-none print:overflow-visible print:border-0 print:shadow-none print:p-0">
        <style>{`
          @media print {
            body * { visibility: hidden !important; }
            .qr-placards-print-root, .qr-placards-print-root * { visibility: visible !important; }
            .qr-placards-print-root {
              position: absolute !important;
              left: 0 !important;
              top: 0 !important;
              width: 100% !important;
              padding: 8mm !important;
            }
            .qr-placards-grid {
              display: grid !important;
              grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
              gap: 10mm !important;
            }
            .qr-placard-card {
              break-inside: avoid !important;
              page-break-inside: avoid !important;
            }
            .qr-placard-card:nth-child(4n) {
              break-after: page !important;
              page-break-after: always !important;
            }
          }
        `}</style>

        <div className="print:hidden space-y-3">
          <DialogHeader>
            <DialogTitle>Print Room QR Placards ({printableRooms.length} selected)</DialogTitle>
            <DialogDescription>
              Batch-print luxury QR tent cards for {resolvedPropName}. Each card links to its unique room QR token.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={floorFilter === "all" ? "default" : "outline"}
                onClick={() => { setFloorFilter("all"); setSelectedIds(null); }}
              >
                All Floors ({activeRooms.length})
              </Button>
              {floors.map((f) => (
                <Button
                  key={f}
                  type="button"
                  size="sm"
                  variant={floorFilter === String(f) ? "default" : "outline"}
                  onClick={() => { setFloorFilter(String(f)); setSelectedIds(null); }}
                >
                  Floor {f}
                </Button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setSelectedIds(new Set(floorRooms.map((r) => r.id)))}
              >
                Select All
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={printableRooms.length === 0}
                onClick={() => window.print()}
                className="gold-gradient text-charcoal gap-1.5"
              >
                <Printer className="h-3.5 w-3.5" /> Print / Save PDF
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {floorRooms.map((r) => {
              const checked = effectiveSelected.has(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => toggleRoom(r.id)}
                  className={`px-2 py-1 rounded text-xs border transition-colors ${
                    checked
                      ? "bg-gold/20 border-gold text-foreground font-medium"
                      : "border-border text-muted-foreground"
                  }`}
                >
                  {r.room_number}
                </button>
              );
            })}
          </div>
        </div>

        <div className="qr-placards-print-root pt-2">
          {printableRooms.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground print:hidden">
              Select at least one room to preview and print QR placards.
            </div>
          ) : (
            <div className="qr-placards-grid grid grid-cols-1 sm:grid-cols-2 gap-4">
              {printableRooms.map((room) => (
                <RoomQrPlacard
                  key={room.id}
                  room={room}
                  propertyId={propertyId}
                  propertyName={resolvedPropName}
                  receptionPhone={receptionPhone}
                />
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
