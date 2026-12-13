import { createFileRoute } from "@tanstack/react-router";
import { createIsomorphicFn, useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { BadgeCheck, CalendarDays, ChevronDown, MessageCircle, PlayCircle, Users, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { getAvailability, createWhatsAppDraft, confirmPayAtHotel } from "@/lib/booking-engine.functions";
import { planWhatsAppRooms, type EngineCategory } from "@/lib/whatsapp-booking-selection";
import { fmtINR } from "@/lib/pricing";
import { RECEPTION_WA, waLink } from "@/lib/whatsapp-pitch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EARLY_CHECK_IN_SLOTS, LATE_CHECK_OUT_SLOTS, type EarlyCheckInSlot, type LateCheckOutSlot } from "@/lib/mock-data";
import { bookingTimingLabels } from "@/lib/whatsapp-booking-timing";
import { upsertLeadFromBookingEngine } from "@/lib/leads.functions";
import { canCaptureWhatsAppLead, canShowWhatsAppPrice } from "@/lib/whatsapp-lead-capture";
import { normalizeOrThrow } from "@/lib/phone";
import { formatHotelTime } from "@/lib/time-format";
import {
  DEFAULT_PROPERTY_ID,
  DEFAULT_RECEPTION_PHONE,
  formatPhoneForWa,
  getPropertyDisplayName,
  getPropertyDomainConfig,
  getPublicBookingUrl,
  resolvePropertyRequest,
} from "@/lib/property-domain";
import { derivePropertyMonogram } from "@/lib/branding";
import { withAvailabilityTimeout } from "@/lib/whatsapp-availability";

const requestHostname = createIsomorphicFn()
  .server(async () => {
    const { getRequestUrl } = await import("@tanstack/react-start/server");
    return getRequestUrl().hostname;
  })
  .client(async () => window.location.hostname);

const availabilityKey = (propertyId: string, checkIn: string, checkOut: string) =>
  ["whatsapp-availability", propertyId, checkIn, checkOut] as const;

export const Route = createFileRoute("/whatsapp-booking")({
  validateSearch: (search: Record<string, unknown>) => ({
    property: typeof search.property === "string" ? search.property : undefined,
  }),
  loaderDeps: ({ search }) => ({ property: search.property }),
  loader: async ({ context, deps }) => {
    const resolution = resolvePropertyRequest(await requestHostname(), deps.property);
    const checkIn = iso(0);
    const checkOut = iso(1);
    let initialAvailability: Awaited<ReturnType<typeof getAvailability>> | null = null;
    if (!resolution.error && resolution.propertyId) {
      try {
        initialAvailability = await context.queryClient.ensureQueryData({
          queryKey: availabilityKey(resolution.propertyId, checkIn, checkOut),
          queryFn: () => withAvailabilityTimeout(getAvailability({ data: {
            property_id: resolution.propertyId!, check_in: checkIn, check_out: checkOut, guests: 2,
          } })),
          retry: false,
          staleTime: 30_000,
        });
      } catch {
        // Keep the form reachable when preload fails; the client offers recovery.
      }
    }
    return { resolution, checkIn, checkOut, initialAvailability, loadedAt: Date.now() };
  },
  errorComponent: () => <div className="p-6 text-center"><p>Booking page could not be loaded.</p><Button onClick={() => window.location.reload()}>Reload booking page</Button></div>,
  notFoundComponent: () => <p className="p-6 text-center">Booking page unavailable.</p>,
  head: () => ({
    links: [
      { rel: "canonical", href: "https://book.hotelexcella.in/whatsapp-booking" },
    ],
    meta: [
      { title: "Hotel Excella, Vizag | Hotel Rooms Near Beach Road \u00b7 Best Direct Rates" },
      { name: "description", content: "Book luxury AC rooms directly at Hotel Excella, Visakhapatnam near Beach Road & Tenneti Park. Get instant WhatsApp confirmation, best direct price guarantee, and zero middleman fees." },
      { name: "keywords", content: "hotel near beach road vizag, hotels in vizag near beach, hotel in visakhapatnam, hotel excella vizag, couple friendly hotel vizag, luxury rooms near rk beach vizag, tenneti park hotels, direct hotel booking vizag" },
      { name: "robots", content: "index, follow, max-image-preview:large, max-snippet:-1" },
      { property: "og:title", content: "Hotel Excella, Vizag | Luxury Rooms Near Beach Road \u00b7 Direct Rates" },
      { property: "og:description", content: "Stay near Vizag Beach Road at Hotel Excella. Choose your dates and get your instant direct discount quote on WhatsApp." },
      { property: "og:url", content: "https://book.hotelexcella.in/whatsapp-booking" },
      { property: "og:type", content: "website" },
      { property: "og:image", content: "https://book.hotelexcella.in/og-stay-preview.jpg" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "Hotel Excella exterior in Visakhapatnam" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: "Hotel Excella, Vizag | Rooms Near Beach Road" },
      { name: "twitter:description", content: "Direct WhatsApp booking with best rate guarantee near Vizag Beach Road." },
      { name: "twitter:image", content: "https://book.hotelexcella.in/og-stay-preview.jpg" },
    ],
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "Hotel",
          name: "Hotel Excella",
          description: "Boutique luxury hotel in Visakhapatnam near Beach Road offering premium AC rooms, fast Wi-Fi, and 24/7 hospitality.",
          url: "https://book.hotelexcella.in/whatsapp-booking",
          telephone: "+91-9985908131",
          address: {
            "@type": "PostalAddress",
            streetAddress: "386 Revenue Employs Co-operative Society Colony, Vishalakshi Nagar",
            addressLocality: "Visakhapatnam",
            addressRegion: "Andhra Pradesh",
            postalCode: "530043",
            addressCountry: "IN",
          },
          checkinTime: "13:00",
          checkoutTime: "11:00",
          amenityFeature: [
            "Air Conditioning",
            "Free High-Speed Wi-Fi",
            "24/7 Front Desk",
            "Room Service",
            "Power Backup",
          ].map((name) => ({ "@type": "LocationFeatureSpecification", name, value: true })),
        }),
      },
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: [
            {
              "@type": "Question",
              name: "Is Hotel Excella located close to the beach in Visakhapatnam?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "Yes, Hotel Excella offers quick, convenient access to Vizag Beach Road, Tenneti Park, and Kailasagiri, making it ideal for leisure, beach walks, and family trips.",
              },
            },
            {
              "@type": "Question",
              name: "How do I get the lowest room tariff for Hotel Excella Vizag?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "Booking directly through our official WhatsApp form guarantees our best direct price with zero OTA commissions and exclusive complimentary stay perks.",
              },
            },
            {
              "@type": "Question",
              name: "What are the check-in and check-out timings at Hotel Excella?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "Standard check-in is at 1:00 PM and check-out is at 11:00 AM. Early check-in or late check-out can be requested when submitting your WhatsApp booking details.",
              },
            },
            {
              "@type": "Question",
              name: "Are couple-friendly and family bookings accepted?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "Yes, Hotel Excella welcomes families, couples, and corporate travelers with seamless check-in and 24/7 front desk support.",
              },
            },
          ],
        }),
      },
    ],
  }),
  component: WhatsAppBooking,
});

const TOUR = "https://drive.google.com/file/d/18KMWmFBZO2KnUArLgPYTsn0WICHBPi1h/view?usp=drivesdk";

function iso(days: number) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const d = new Date(today + "T00:00:00");
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function Counter({ label, value, min = 0, max, onChange }: { label: string; value: number; min?: number; max: number; onChange: (value: number) => void }) {
  return <div className="flex items-center gap-2 shrink-0">
    <Button type="button" variant="outline" size="icon" aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => onChange(value - 1)}><Minus className="h-4 w-4" /></Button>
    <output aria-label={`${label} count`} className="w-7 text-center tabular-nums font-semibold">{value}</output>
    <Button type="button" variant="outline" size="icon" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => onChange(value + 1)}><Plus className="h-4 w-4" /></Button>
  </div>;
}

function WhatsAppBooking() {
  const { resolution, checkIn: initialCheckIn, checkOut: initialCheckOut, initialAvailability, loadedAt } = Route.useLoaderData();
  const fetchAvailability = useServerFn(getAvailability);
  const propertyId = resolution.propertyId ?? DEFAULT_PROPERTY_ID;
  const isDefaultProperty = propertyId === DEFAULT_PROPERTY_ID;
  const fallbackDomainCfg = getPropertyDomainConfig(propertyId);
  const [checkIn, setCheckIn] = useState(initialCheckIn);
  const [checkOut, setCheckOut] = useState(initialCheckOut);
  const validDates = !!checkIn && !!checkOut && checkOut > checkIn;
  const availability = useQuery({
    queryKey: availabilityKey(propertyId, checkIn, checkOut),
    queryFn: () => withAvailabilityTimeout(fetchAvailability({ data: {
      check_in: checkIn, check_out: checkOut, guests: 2, property_id: propertyId,
    } })),
    enabled: validDates && !resolution.error,
    initialData: checkIn === initialCheckIn && checkOut === initialCheckOut
      ? initialAvailability ?? undefined : undefined,
    initialDataUpdatedAt: loadedAt,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const loading = validDates && !resolution.error && (availability.isPending || availability.isFetching);
  const availabilityError = !validDates ? "Check-out must be after check-in." : availability.isError
    ? "Availability could not be loaded. Please retry or call Reception." : "";
  const types: EngineCategory[] = validDates && !availabilityError ? availability.data?.results ?? [] : [];
  const propertyInfo = availability.data?.property ?? {
    id: propertyId,
    name: getPropertyDisplayName(propertyId),
    address: "",
    phone: fallbackDomainCfg.defaultPhone,
    check_in_time: "13:00",
    check_out_time: "11:00",
  };
  const hotelName = propertyInfo.name || getPropertyDisplayName(propertyId);
  const hotelInitial = derivePropertyMonogram(hotelName, fallbackDomainCfg.code);
  const checkInLabel = formatHotelTime(propertyInfo.check_in_time || "13:00");
  const checkOutLabel = formatHotelTime(propertyInfo.check_out_time || "11:00");
  const phoneFallback = isDefaultProperty ? DEFAULT_RECEPTION_PHONE : "";
  const receptionWa = formatPhoneForWa(propertyInfo.phone, phoneFallback);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [guestsPerRoom, setGuestsPerRoom] = useState<Record<string, number>>({});
  const [earlySlot, setEarlySlot] = useState<EarlyCheckInSlot | null>(null);
  const [lateSlot, setLateSlot] = useState<LateCheckOutSlot | null>(null);
  const [exactArrival, setExactArrival] = useState<string>("04:00");
  const [exactDeparture, setExactDeparture] = useState<string>("18:00");
  const selections = types.map((type) => {
    const count = counts[type.room_type_key] ?? 0;
    const perRoom = guestsPerRoom[type.room_type_key];
    return {
      room_type: type.room_type_key,
      rooms: count,
      ...(count > 0 && perRoom != null ? { adults_per_room: perRoom } : {}),
    };
  });
  const roomsReq = selections.reduce((sum, row) => sum + row.rooms, 0);
  const hasPerRoomCounts = selections.some((s) => s.rooms > 0 && s.adults_per_room != null);
  const effectiveAdults = hasPerRoomCounts
    ? selections.reduce((s, r) => s + r.rooms * (r.adults_per_room ?? 2), 0)
    : adults;
  let estimate: ReturnType<typeof planWhatsAppRooms> | null = null;
  let selectionError = "";
  if (roomsReq > 0 && !loading) {
    try { estimate = planWhatsAppRooms({ selections, categories: types, adults: effectiveAdults, children, check_in: checkIn, check_out: checkOut, early: earlySlot, late: lateSlot }); }
    catch (e) { selectionError = e instanceof Error ? e.message : "Please check your room selection."; }
  }
  const [busy, setBusy] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<{ booking_id: string; total: number } | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ ref: string; link: string } | null>(null);
  const captureQueue = useRef<Promise<unknown>>(Promise.resolve());
  const [capturedPayload, setCapturedPayload] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState("");
  const timingLabels = bookingTimingLabels(
    earlySlot,
    lateSlot,
    earlySlot === "before-6" ? exactArrival : null,
    lateSlot === "after-4pm" ? exactDeparture : null,
  );
  const extraAdultsTotal = estimate
    ? estimate.items.reduce((sum, item) => sum + (Number(item.extra_adults) || 0), 0)
    : 0;
  const extrasNote = extraAdultsTotal > 0 ? `; Extra Adults: ${extraAdultsTotal}` : "";
  const leadPayload = estimate && canCaptureWhatsAppLead(name, phone, roomsReq, checkIn, checkOut) ? JSON.stringify({
    guest_name: name.trim().length >= 2 ? name.trim() : "WhatsApp enquiry", phone, check_in: checkIn, check_out: checkOut, adults: effectiveAdults, children, rooms: roomsReq,
    room_type_name: estimate.summary, estimated_total: estimate.pricing.total, source_channel: "WhatsApp",
    property_id: propertyId,
    notes: `[${hotelName}] Unsubmitted WhatsApp quote request. ${timingLabels.checkIn}; ${timingLabels.checkOut}${extrasNote}`,
  }) : null;
  const showPrice = canShowWhatsAppPrice(phone, roomsReq) && !!leadPayload && capturedPayload === leadPayload;

  useEffect(() => {
    setCounts({});
    setPendingDraft(null);
    setDone(null);
  }, [propertyId]);

  useEffect(() => {
    if (typeof document === "undefined" || resolution.error) return;
    if (!isDefaultProperty) {
      document.title = `${hotelName}, Vizag | Direct WhatsApp Booking`;
      const canonical = document.querySelector('link[rel="canonical"]');
      if (canonical) canonical.setAttribute("href", getPublicBookingUrl(propertyId));
    }
  }, [hotelName, isDefaultProperty, propertyId, resolution.error]);

  useEffect(() => {
    if (!leadPayload || done || busy || pendingDraft) return;
    let active = true;
    setCaptureError("");
    const timer = window.setTimeout(() => {
      captureQueue.current = captureQueue.current.catch(() => undefined).then(async () => {
        await upsertLeadFromBookingEngine({ data: JSON.parse(leadPayload) });
        if (active) setCapturedPayload(leadPayload);
      });
      // A failed background capture must not block a guest's booking submission.
      void captureQueue.current.catch(() => { if (active) setCaptureError("Your enquiry could not be saved. Please try again or send your WhatsApp request."); });
    }, 400);
    return () => { active = false; window.clearTimeout(timer); };
  }, [leadPayload, done, busy, pendingDraft]);

  async function submit() {
    setError("");
    const digits = phone.replace(/\D/g, "");
    if (!receptionWa) return setError(`WhatsApp booking contact is not configured yet for ${hotelName}.`);
    if (name.trim().length < 2) return setError("Please enter your name.");
    if (!canShowWhatsAppPrice(phone, roomsReq) && roomsReq > 0) return setError("Please enter a valid mobile number.");
    if (checkOut <= checkIn) return setError("Check-out must be after check-in.");
    if (roomsReq < 1) return setError("Please select at least one room.");
    if (!estimate || loading) return setError(selectionError || "Please wait for room availability.");
    const intl = normalizeOrThrow(phone);
    const label = estimate.summary;
    setBusy(true);
    try {
      await captureQueue.current.catch(() => undefined);
      const timing = bookingTimingLabels(
        earlySlot,
        lateSlot,
        earlySlot === "before-6" ? exactArrival : null,
        lateSlot === "after-4pm" ? exactDeparture : null,
      );
      const draft = pendingDraft ?? await createWhatsAppDraft({
        data: { selections, check_in: checkIn, check_out: checkOut, adults: effectiveAdults, children, early: earlySlot, late: lateSlot, guest_name: name.trim(), phone: intl, property_id: propertyId },
      });
      setPendingDraft(draft);
      const conf = await confirmPayAtHotel({ data: { booking_id: draft.booking_id } });
      const extraLine = extraAdultsTotal > 0 ? `\nExtra Adults: ${extraAdultsTotal}` : "";
      const msg = `Hi ${hotelName}, please send me your best direct quote.\nRef: ${conf.reference}\nName: ${name.trim()}\nMobile: ${digits}\nStay: ${checkIn} to ${checkOut}\nRoom: ${label}\nGuests: ${effectiveAdults} adults, ${children} children${extraLine}\nPublished rate: ${fmtINR(draft.total)} (incl. GST)\nCheck-in: ${timing.checkIn}\nCheck-out: ${timing.checkOut}\nPlease share your best discounted price.`;
      const link = waLink(receptionWa, msg);
      setDone({ ref: conf.reference, link });
      window.location.href = link;
    } catch (e: any) {
      setError(e?.message ?? "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (resolution.error) {
    return (
      <div className="min-h-dvh bg-background text-foreground px-4 py-12 flex items-center justify-center">
        <Card className="luxe-card p-6 max-w-md text-center space-y-2">
          <h1 className="font-display text-xl">Booking page unavailable</h1>
          <p className="text-sm text-muted-foreground">{resolution.error}</p>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-background text-foreground px-4 py-8 animate-in fade-in slide-in-from-bottom-2 duration-500 motion-reduce:animate-none">
      <div className="mx-auto max-w-md space-y-5">
        <header className="flex items-center justify-between gap-3 border-b border-primary/25 pb-4">
          {fallbackDomainCfg.websiteUrl ? (
            <a href={fallbackDomainCfg.websiteUrl} className="group flex min-w-0 items-center gap-3" aria-label={`${hotelName} home`}>
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-primary/50 bg-primary/10 font-display text-xl text-primary" aria-hidden="true">{hotelInitial}</span>
              <span className="min-w-0">
                <span className="block font-display text-lg leading-tight text-foreground">{hotelName}</span>
                <span className="block text-[10px] font-medium uppercase tracking-[0.2em] text-primary">Visakhapatnam</span>
              </span>
            </a>
          ) : (
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-primary/50 bg-primary/10 font-display text-xl text-primary" aria-hidden="true">{hotelInitial}</span>
              <span className="min-w-0">
                <span className="block font-display text-lg leading-tight text-foreground">{hotelName}</span>
                <span className="block text-[10px] font-medium uppercase tracking-[0.2em] text-primary">Visakhapatnam</span>
              </span>
            </div>
          )}
          <span className="shrink-0 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary">
            Plan your stay
          </span>
        </header>

        <h1 className="font-display text-base leading-tight text-primary">
          {isDefaultProperty
            ? `${hotelName} \u00b7 Rooms in Visakhapatnam Near Beach Road`
            : `${hotelName} \u00b7 Direct Booking in Visakhapatnam`}
        </h1>

        <Card className="luxe-card p-4 flex items-start gap-3 border-primary/40">
          <BadgeCheck className="h-5 w-5 text-primary shrink-0 mt-0.5" />
          <div>
            <p className="font-display text-base">Best Direct Quote</p>
            <p className="text-xs text-muted-foreground">
              {isDefaultProperty
                ? "Minutes from Vizag Beach Road. Share your stay dates below to receive an instant direct discount quote directly on WhatsApp."
                : `Book directly with ${hotelName}. Share your stay dates below to receive an instant direct discount quote on WhatsApp.`}
            </p>
          </div>
        </Card>

        {done ? (
          <Card className="luxe-card p-5 space-y-3 text-center">
            <p className="font-display text-xl">Your quote request is ready</p>
            <p className="text-sm text-muted-foreground">Reference <span className="font-semibold text-foreground">{done.ref}</span></p>
            <p className="text-sm">Send the WhatsApp message and our Front Desk Reservation Team will reply with your best quote.</p>
            <Button asChild className="w-full"><a href={done.link}><MessageCircle className="h-4 w-4 mr-1" /> Chat on WhatsApp</a></Button>
          </Card>
        ) : (
          <Card className="luxe-card p-5 space-y-4">
            <fieldset disabled={busy || !!pendingDraft} className="space-y-4 border-0 p-0 m-0 min-w-0">
            <div className="space-y-1.5"><Label>Full name</Label><Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></div>
            <div className="space-y-1.5"><Label>Mobile number</Label><Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="10-digit mobile" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label className="flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" />Check-in</Label><Input type="date" min={iso(0)} value={checkIn} onChange={(e) => { setCheckIn(e.target.value); if (checkOut <= e.target.value) { const d = new Date(e.target.value + "T00:00:00"); d.setDate(d.getDate() + 1); setCheckOut(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`); } }} /></div>
              <div className="space-y-1.5"><Label className="flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" />Check-out</Label><Input type="date" min={checkIn} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} /></div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="arrival-slot">Expected check-in time</Label>
              <Select value={earlySlot ?? "standard"} onValueChange={(value) => setEarlySlot(value === "standard" ? null : value as EarlyCheckInSlot)}>
                <SelectTrigger id="arrival-slot" className="w-full h-auto min-h-10 text-left whitespace-normal [&>span]:line-clamp-none"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">Standard (1:00 PM onwards) {"\u00b7"} Included</SelectItem>
                  {EARLY_CHECK_IN_SLOTS.map((slot) => <SelectItem key={slot.value} value={slot.value}>{slot.label.replace(/\s*\(.*\)/, "")}</SelectItem>)}
                </SelectContent>
              </Select>
              {earlySlot === "before-6" && (
                <div className="space-y-1.5 pt-1 pl-2 border-l-2 border-primary/40 animate-in fade-in duration-200">
                  <Label htmlFor="exact-arrival-time" className="text-xs font-medium">
                    Expected arrival time (Before 6:00 AM)
                  </Label>
                  <Input
                    id="exact-arrival-time"
                    type="time"
                    value={exactArrival}
                    onChange={(e) => setExactArrival(e.target.value)}
                    className="h-9 max-w-xs"
                  />
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="departure-slot">Expected check-out time</Label>
              <Select value={lateSlot ?? "standard"} onValueChange={(value) => setLateSlot(value === "standard" ? null : value as LateCheckOutSlot)}>
                <SelectTrigger id="departure-slot" className="w-full h-auto min-h-10 text-left whitespace-normal [&>span]:line-clamp-none"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">Standard (by 11:00 AM) {"\u00b7"} Included</SelectItem>
                  {LATE_CHECK_OUT_SLOTS.map((slot) => <SelectItem key={slot.value} value={slot.value}>{slot.label.replace(/\s*\(.*\)/, "")}</SelectItem>)}
                </SelectContent>
              </Select>
              {lateSlot === "after-4pm" && (
                <div className="space-y-1.5 pt-1 pl-2 border-l-2 border-primary/40 animate-in fade-in duration-200">
                  <Label htmlFor="exact-departure-time" className="text-xs font-medium">
                    Expected departure time (After 4:00 PM)
                  </Label>
                  <Input
                    id="exact-departure-time"
                    type="time"
                    value={exactDeparture}
                    onChange={(e) => setExactDeparture(e.target.value)}
                    className="h-9 max-w-xs"
                  />
                </div>
              )}
              <p className="text-xs text-muted-foreground">Early check-in and late check-out charges are per room, subject to availability. Best Price Assured.</p>
            </div>
            <div className="space-y-3">
              <Label className="flex items-center gap-1"><Users className="h-3.5 w-3.5" />Guests</Label>
              <div className="flex items-center justify-between"><span className="text-sm">Adults</span><Counter label="adults" value={adults} min={1} max={60} onChange={setAdults} /></div>
              <div className="flex items-center justify-between"><span className="text-sm">Children</span><Counter label="children" value={children} max={40} onChange={setChildren} /></div>
            </div>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2"><Label>Rooms</Label><span role="status" className="rounded-full bg-primary/10 px-2 py-1 text-xs font-medium text-primary">{roomsReq ? `Selected: ${roomsReq} ${roomsReq === 1 ? "room" : "rooms"}` : "Select at least 1 room"}</span></div>
              {loading && <p className="text-xs text-muted-foreground" role="status">Checking availability{"\u2026"}</p>}
              {availabilityError && <div className="space-y-2"><p className="text-sm text-destructive" role="alert">{availabilityError}</p>{validDates && <Button type="button" variant="outline" disabled={loading} onClick={() => void availability.refetch()}>Retry checking availability</Button>}</div>}
              {!loading && !availabilityError && !types.length && <p className="text-sm text-muted-foreground">No rooms available for these dates. Please choose other dates or contact Reception.</p>}
              {types.map((t) => {
                const count = counts[t.room_type_key] ?? 0;
                const perRoom = guestsPerRoom[t.room_type_key] ?? 2;
                return (
                  <div key={t.room_type_key} className={`rounded-lg border p-3 space-y-2 ${count > 0 ? "border-primary bg-primary/5" : "border-border"}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0"><p className="font-medium">{t.type}</p><p className="text-xs text-muted-foreground">{t.available} available</p></div>
                      <Counter label={t.type} value={count} max={Math.min(t.available, 20)} onChange={(value) => setCounts((old) => ({ ...old, [t.room_type_key]: value }))} />
                    </div>
                    {count > 0 && (
                      <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                        <span className="text-muted-foreground">
                          Guests / room{perRoom > 2 ? ` (+${perRoom - 2} extra ₹${((perRoom - 2) * 500).toLocaleString("en-IN")}/n)` : ""}
                        </span>
                        <div className="flex items-center gap-1">
                          {[1, 2, 3].map((gp) => (
                            <button
                              key={gp}
                              type="button"
                              onClick={() => setGuestsPerRoom((old) => ({ ...old, [t.room_type_key]: gp }))}
                              className={`rounded border px-2 py-0.5 text-[11px] font-medium transition ${
                                perRoom === gp
                                  ? "border-primary bg-primary/15 text-primary"
                                  : "border-border text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              {gp}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {isDefaultProperty && (
                      <a href={TOUR} target="_blank" rel="noreferrer" className="text-xs text-primary inline-flex items-center gap-1"><PlayCircle className="h-3.5 w-3.5" />Room tour</a>
                    )}
                  </div>
                );
              })}
              {!roomsReq && <p className="text-xs text-muted-foreground">Select at least one room.</p>}
              {selectionError && <p className="text-sm text-destructive" role="alert">{selectionError}</p>}
            </div>
            {estimate && !canShowWhatsAppPrice(phone, roomsReq) && <p className="text-xs text-muted-foreground">Enter a valid mobile number to view your stay total.</p>}
            {leadPayload && !showPrice && !captureError && <p className="text-xs text-muted-foreground" role="status">Saving your enquiry{"\u2026"}</p>}
            {captureError && <p className="text-sm text-destructive" role="alert">{captureError}</p>}
            {estimate && showPrice && <div className="border-t border-border pt-3 space-y-2 text-sm" aria-label="Booking estimate">
              <div className="flex justify-between gap-2"><span>Base room tariff {"\u00b7"} {roomsReq} {roomsReq === 1 ? "room" : "rooms"}</span><span>{fmtINR(estimate.pricing.mainStayCharges)}</span></div>
              {estimate.pricing.additionalLineItems.map((line) => <div key={line.label} className="flex justify-between gap-3"><span>{line.label}</span><span className="shrink-0">{fmtINR(line.value)}</span></div>)}
              <div className="flex justify-between text-muted-foreground"><span>Taxable base tariff</span><span>{fmtINR(estimate.pricing.subtotal)}</span></div>
              <div className="flex justify-between text-muted-foreground"><span>GST ({Math.round(estimate.pricing.taxRate * 100)}%) included</span><span>{fmtINR(estimate.pricing.taxes)}</span></div>
              {estimate.pricing.securityDeposit > 0 && (
                <div className="flex justify-between text-muted-foreground"><span>Security deposit (refundable, 0% GST)</span><span>{fmtINR(estimate.pricing.securityDeposit)}</span></div>
              )}
              <div className="flex justify-between text-base font-semibold"><span>Published rate (incl. GST)</span><span>{fmtINR(estimate.pricing.grandTotal)}</span></div>
              <p className="rounded-lg border border-primary/40 bg-primary/10 p-3 text-xs">This is a request form with actual prices, once you submit the request, our Front Desk Team will reply you with a best direct discount for your stay.</p>
            </div>}
            </fieldset>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <div
              className="sticky bottom-0 z-10 -mx-5 -mb-5 rounded-b-xl border-t border-border bg-card/95 px-5 pt-3 backdrop-blur space-y-2"
              style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom, 0px))" }}
            >
            {estimate && showPrice && <div className="flex justify-between text-sm font-semibold"><span>Published rate (incl. GST)</span><span>{fmtINR(estimate.pricing.total)}</span></div>}
            {!receptionWa && !loading && (
              <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-600 dark:text-amber-300">
                WhatsApp reservation contact is not configured yet for {hotelName}.
              </p>
            )}
            <Button className="w-full whitespace-normal h-auto min-h-10" onClick={submit} disabled={busy || loading || !estimate || !receptionWa}>
              <MessageCircle className="h-4 w-4 mr-1" /> {busy ? "Sending request\u2026" : "Get Best Quote on WhatsApp"}
            </Button>
            </div>
          </Card>
        )}
        <section aria-labelledby="booking-faq-title" className="space-y-3">
          <h2 id="booking-faq-title" className="font-display text-lg">{hotelName} booking FAQs</h2>
          {isDefaultProperty && (
            <details className="group rounded-lg border border-primary/20 p-3 transition-colors open:bg-primary/5">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden"><span>Is Hotel Excella located close to the beach in Visakhapatnam?</span><ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-primary transition-transform duration-200 group-open:rotate-180" /></summary>
              <p className="mt-2 text-sm text-muted-foreground">Yes, Hotel Excella offers quick, convenient access to Vizag Beach Road, Tenneti Park, and Kailasagiri, making it ideal for leisure, beach walks, and family trips.</p>
            </details>
          )}
          <details className="group rounded-lg border border-primary/20 p-3 transition-colors open:bg-primary/5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden"><span>How do I get the lowest room tariff for {hotelName} Vizag?</span><ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-primary transition-transform duration-200 group-open:rotate-180" /></summary>
            <p className="mt-2 text-sm text-muted-foreground">Booking directly through our official WhatsApp form guarantees our best direct price with zero OTA commissions and exclusive complimentary stay perks.</p>
          </details>
          <details className="group rounded-lg border border-primary/20 p-3 transition-colors open:bg-primary/5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden"><span>What are the check-in and check-out timings at {hotelName}?</span><ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-primary transition-transform duration-200 group-open:rotate-180" /></summary>
            <p className="mt-2 text-sm text-muted-foreground">Standard check-in is at {checkInLabel} and check-out is at {checkOutLabel}. Early check-in or late check-out can be requested when submitting your WhatsApp booking details.</p>
          </details>
          <details className="group rounded-lg border border-primary/20 p-3 transition-colors open:bg-primary/5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden"><span>Are couple-friendly and family bookings accepted?</span><ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-primary transition-transform duration-200 group-open:rotate-180" /></summary>
            <p className="mt-2 text-sm text-muted-foreground">Yes, {hotelName} welcomes families, couples, and corporate travelers with seamless check-in and 24/7 front desk support.</p>
          </details>
        </section>
      </div>
    </div>
  );
}
