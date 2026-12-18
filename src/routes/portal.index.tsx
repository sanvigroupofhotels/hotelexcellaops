/**
 * Guest Portal landing — guest.hotelexcella.in
 * Guests can open with a full link, token, booking reference, or mobile number.
 */
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getEngineConfig } from "@/lib/booking-engine.functions";
import { lookupPortalToken, resolveRoomPortalSession } from "@/lib/portal.functions";
import { InRoomServiceDesk } from "@/components/portal/in-room-service-desk";
import {
  DEFAULT_PROPERTY_ID,
  DEFAULT_RECEPTION_PHONE,
  formatPhoneForTel,
  formatPhoneForWa,
  getPropertyDisplayName,
  getPublicBookingUrl,
  resolvePropertyRequest,
} from "@/lib/property-domain";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Phone, Search, Loader2, MessageCircle, CalendarDays, IndianRupee } from "lucide-react";

type PortalLookupMatch = {
  token: string;
  reference: string;
  guestName: string;
  checkIn: string;
  checkOut: string;
  roomType: string;
  guests: number;
  amount: number;
  status: string;
};

export const Route = createFileRoute("/portal/")({
  validateSearch: (search: Record<string, unknown>) => ({
    roomToken: typeof search.roomToken === "string" ? search.roomToken : undefined,
    room: typeof search.room === "string" ? search.room : undefined,
    property: typeof search.property === "string" ? search.property : undefined,
  }),
  loaderDeps: ({ search }) => ({ roomToken: search.roomToken }),
  loader: async ({ deps }) => {
    if (!deps.roomToken) return null;
    try {
      return await resolveRoomPortalSession({ data: { roomToken: deps.roomToken } });
    } catch {
      return null;
    }
  },
  component: PortalLanding,
  head: () => ({
    meta: [
      { title: "Guest Portal" },
      { name: "description", content: "Manage your booking, upload ID, pay dues, and access in-stay services." },
    ],
  }),
});

function PortalLanding() {
  const navigate = useNavigate();
  const { roomToken, room: legacyRoomParam } = Route.useSearch();
  const preloadedRoomSession = Route.useLoaderData();
  const fn = useServerFn(getEngineConfig);
  const lookup = useServerFn(lookupPortalToken);
  const resolveRoom = useServerFn(resolveRoomPortalSession);
  const resolution = resolvePropertyRequest(
    typeof window !== "undefined" ? window.location.hostname : "",
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("property") : null,
  );
  const propertyId = resolution.propertyId ?? DEFAULT_PROPERTY_ID;
  const { data: cfg } = useQuery({
    queryKey: ["be", "config", propertyId],
    queryFn: () => fn({ data: { property_id: propertyId } }),
    enabled: !resolution.error,
    staleTime: 5 * 60_000,
  });
  const roomSessionQuery = useQuery({
    queryKey: ["portal-room-session", roomToken],
    queryFn: () => resolveRoom({ data: { roomToken: roomToken! } }),
    enabled: Boolean(roomToken && !resolution.error),
    initialData: preloadedRoomSession ?? undefined,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (typeof document === "undefined" || resolution.error) return;
    const hotelTitle = cfg?.hotel.name || getPropertyDisplayName(propertyId);
    document.title = `Guest Portal · ${hotelTitle}`;
  }, [cfg?.hotel.name, propertyId, resolution.error]);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<PortalLookupMatch[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);


  function openToken(t: string) {
    navigate({ to: "/portal/$token", params: { token: t } });
  }

  async function findBooking(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMatches([]);
    if (!query.trim()) {
      setError("Please enter your booking link, token, reference, or mobile number.");
      return;
    }
    setSearching(true);
    try {
      const res = await lookup({ data: { query: query.trim() } }) as { token?: string | null; matches?: PortalLookupMatch[] };
      if (res.token) {
        openToken(res.token);
        return;
      }
      if (res.matches?.length) {
        setMatches(res.matches);
        return;
      }
      setError("Could not find your booking.");
    } catch (err: any) {
      setError(err?.message ?? "Could not find your booking.");
    } finally {
      setSearching(false);
    }
  }

  if (resolution.error) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <Card className="p-6 max-w-md text-center space-y-2">
          <h1 className="font-display text-xl">Portal unavailable</h1>
          <p className="text-sm text-muted-foreground">{resolution.error}</p>
        </Card>
      </div>
    );
  }

  const name = cfg?.hotel.name ?? getPropertyDisplayName(propertyId);
  const phoneFallback = propertyId === DEFAULT_PROPERTY_ID ? DEFAULT_RECEPTION_PHONE : "";
  const receptionPhone = cfg?.hotel.phone || phoneFallback;
  const receptionTel = formatPhoneForTel(receptionPhone, phoneFallback);
  const receptionWa = formatPhoneForWa(cfg?.hotel.whatsapp_phone || receptionPhone, phoneFallback);
  const bookingUrl = getPublicBookingUrl(propertyId);

  return (
    <div className={roomToken ? "min-h-screen bg-background text-foreground" : "min-h-screen bg-background text-foreground animate-in fade-in slide-in-from-bottom-2 duration-500 motion-reduce:animate-none"}>
      <header className="border-b border-border">
        <div className="mx-auto max-w-3xl px-4 py-3 flex items-center gap-2">
          {cfg?.hotel.logo_url
            ? <img src={cfg.hotel.logo_url} alt={name} className="h-9 w-auto" />
            : <span className="font-display text-xl text-gold">{name}</span>}
          <span className="ml-auto text-xs text-muted-foreground">Guest Portal</span>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 py-10 space-y-6">
        {roomToken ? (
          <div className="space-y-4">
            {roomSessionQuery.isLoading ? (
              <Card className="p-6 flex items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-gold" /> Loading room service desk…
              </Card>
            ) : roomSessionQuery.data?.ok ? (
              <InRoomServiceDesk
                propertyId={roomSessionQuery.data.room.property_id}
                roomToken={roomToken}
                roomNumber={roomSessionQuery.data.room.room_number}
                roomType={roomSessionQuery.data.room.room_type}
                guideNotes={roomSessionQuery.data.room.guide_notes}
                receptionPhone={receptionPhone}
              />
            ) : (
              <Card className="p-4 text-sm text-destructive space-y-2">
                <div>{(roomSessionQuery.data as any)?.error ?? "Please ask Reception for the current room QR."}</div>
                {receptionPhone && (
                  <div className="text-xs text-muted-foreground">
                    Reception:{" "}
                    {receptionTel ? (
                      <a href={receptionTel} className="underline text-gold">{receptionPhone}</a>
                    ) : (
                      receptionPhone
                    )}
                  </div>
                )}
              </Card>
            )}
          </div>
        ) : legacyRoomParam ? (
          <Card className="p-5 space-y-2 border-amber-500/40 bg-amber-500/10">
            <div className="text-sm font-medium text-foreground">
              Please ask Reception for the current room QR
            </div>
            <p className="text-xs text-muted-foreground">
              For your privacy and security, room-number-only links are disabled. Please scan the latest QR code in your room or contact Reception.
            </p>
            {receptionPhone && (
              <div className="flex flex-wrap gap-3 pt-1 text-xs">
                {receptionTel && (
                  <a href={receptionTel} className="inline-flex items-center gap-1 text-gold underline">
                    <Phone className="h-3.5 w-3.5" /> Call Reception ({receptionPhone})
                  </a>
                )}
                {receptionWa && (
                  <a href={receptionWa} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-gold underline">
                    <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Reception
                  </a>
                )}
              </div>
            )}
          </Card>
        ) : null}
        <div>
          <h1 className="font-display text-3xl">Welcome to {name}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Access your booking, upload your ID, pay any balance, and reach out to reception — all in one place.
          </p>
        </div>

        <Card className="p-5">
          <p className="font-display text-lg flex items-center gap-2">
            <Search className="h-5 w-5 text-gold" /> Find my booking
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            Enter your 10-digit mobile number, guest name, or booking reference to access your stay.
          </p>
          <form onSubmit={findBooking} className="mt-3 grid grid-cols-1 gap-2">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Mobile number, guest name, or booking reference"
              autoComplete="off"
            />
            <Button
              type="submit"
              disabled={searching}
              className="gold-gradient text-charcoal hover:opacity-90"
            >
              {searching ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Search className="h-4 w-4 mr-2" />}
              Find my booking
            </Button>
          </form>
          {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
          {matches.length > 0 && (
            <div className="mt-4 space-y-2">
              <p className="text-xs text-muted-foreground">Multiple active bookings found. Choose the booking you want to open.</p>
              {matches.map((m) => (
                <button
                  key={m.token}
                  type="button"
                  onClick={() => openToken(m.token)}
                  className="w-full rounded-md border border-border bg-card/50 px-3 py-3 text-left hover:border-gold/50 hover:bg-gold-soft/10 transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-medium text-sm">{m.guestName || "Guest"}</div>
                    <div className="text-[11px] text-gold font-mono">{m.reference}</div>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1"><CalendarDays className="h-3 w-3" /> {fmtDate(m.checkIn)} → {fmtDate(m.checkOut)}</span>
                    <span>{m.roomType || "Room"}</span>
                    <span>{m.guests} guest{m.guests === 1 ? "" : "s"}</span>
                    <span className="inline-flex items-center gap-1"><IndianRupee className="h-3 w-3" /> {Math.round(m.amount || 0).toLocaleString("en-IN")}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </Card>


        {(receptionPhone || receptionTel || receptionWa) && (
          <Card className="mt-4 p-5 space-y-3 text-sm">
            <div>
              <p className="font-display text-lg">Need help?</p>
              <p className="text-xs text-muted-foreground mt-1">Call Reception</p>
              {receptionPhone && <p className="text-base font-medium tabular-nums">{receptionPhone}</p>}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {receptionTel && (
                <a href={`tel:${receptionTel}`} className="inline-flex items-center justify-center gap-2 rounded-md border border-gold/40 bg-gold-soft/20 px-3 py-2 text-xs hover:bg-gold-soft/30">
                  <Phone className="h-3.5 w-3.5 text-gold" /> Call
                </a>
              )}
              {receptionWa && (
                <a href={`https://wa.me/${receptionWa}`} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-2 rounded-md border border-success/40 bg-success/10 px-3 py-2 text-xs text-success hover:bg-success/15">
                  <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Us
                </a>
              )}
            </div>
          </Card>
        )}

        <p className="mt-8 text-center text-xs text-muted-foreground">
          Want to make a new booking?{" "}
          <a href={bookingUrl} className="text-gold underline">Book a stay</a>
        </p>
      </main>
    </div>
  );
}

function fmtDate(s: string) {
  if (!s) return "—";
  return new Date(s + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
}
