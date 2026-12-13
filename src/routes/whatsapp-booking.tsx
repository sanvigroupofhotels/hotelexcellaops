import { createFileRoute } from "@tanstack/react-router";
import { createIsomorphicFn, useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { BadgeCheck, CalendarDays, Clock, MessageCircle, Phone, PlayCircle, Star, Users, Minus, Plus } from "lucide-react";
import {
  AmenitiesGridSection,
  BookingFaqsSection,
  CuratedGallerySection,
  ExploreVizagSection,
  LUXURY_HERO_PHOTO,
  LuxuryFooter,
  RoomsShowcaseSection,
  WhyBookDirectSection,
} from "@/components/whatsapp-booking/luxury-sections";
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

import { roomTourUrlForCategory } from "@/lib/whatsapp-pitch";

function iso(days: number) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const d = new Date(today + "T00:00:00");
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatDisplayDate(val: string) {
  if (!val) return { day: "--", monthYear: "Select date" };
  const d = new Date(val + "T00:00:00");
  if (isNaN(d.getTime())) return { day: val, monthYear: "" };
  return {
    day: d.toLocaleDateString("en-IN", { day: "2-digit" }),
    monthYear: d.toLocaleDateString("en-IN", { month: "short", year: "numeric" }),
  };
}

function Counter({ label, value, min = 0, max, onChange }: { label: string; value: number; min?: number; max: number; onChange: (value: number) => void }) {
  return <div className="flex items-center gap-2 shrink-0">
    <Button type="button" variant="outline" size="icon" className="h-11 w-11 md:h-9 md:w-9 rounded-full border-[#d8d1c5] bg-white text-[#111111] hover:bg-[#111111] hover:text-white" aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => onChange(value - 1)}><Minus className="h-4 w-4" /></Button>
    <output aria-label={`${label} count`} className="w-7 text-center tabular-nums font-semibold text-[#111111]">{value}</output>
    <Button type="button" variant="outline" size="icon" className="h-11 w-11 md:h-9 md:w-9 rounded-full border-[#d8d1c5] bg-white text-[#111111] hover:bg-[#111111] hover:text-white" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => onChange(value + 1)}><Plus className="h-4 w-4" /></Button>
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

  const checkInDisplay = formatDisplayDate(checkIn);
  const checkOutDisplay = formatDisplayDate(checkOut);
  const phoneDisplay = (propertyInfo.phone || (isDefaultProperty ? "+91 99859 08131" : "")).trim();
  const scrollToBooking = () => {
    document.getElementById("booking-engine")?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <div className="min-h-dvh bg-[#f9f8f6] text-[#111111] overflow-x-clip">
      {/* 1. Top Gold Announcement Ribbon */}
      <div className="bg-[#111111] text-[#e7d6b3] border-b border-[#c5a880]/30 px-4 py-2 text-center text-[11px] sm:text-xs font-medium tracking-wide">
        Zero middleman fees · Best direct price assured · Instant WhatsApp confirmation
      </div>

      {/* 2. Luxury Boutique Header */}
      <header className="sticky top-0 z-30 bg-[#f9f8f6]/95 backdrop-blur-md border-b border-[#eae6df]">
        <div className="mx-auto max-w-6xl px-4 md:px-8 h-16 md:h-[72px] flex items-center justify-between gap-3">
          {fallbackDomainCfg.websiteUrl ? (
            <a href={fallbackDomainCfg.websiteUrl} className="group flex min-w-0 items-center gap-3" aria-label={`${hotelName} home`}>
              <span className="grid h-10 w-10 md:h-11 md:w-11 shrink-0 place-items-center rounded-full border border-[#c5a880]/70 bg-[#c5a880]/15 font-serif text-lg md:text-xl font-semibold text-[#8c6b2f]" aria-hidden="true">{hotelInitial}</span>
              <span className="min-w-0">
                <span className="block font-serif text-lg md:text-xl font-semibold leading-tight text-[#111111] truncate">{hotelName}</span>
                <span className="block text-[10px] font-medium uppercase tracking-[0.18em] text-[#9e7c3e] truncate">
                  {isDefaultProperty ? "Visakhapatnam · Near Beach Road" : "Visakhapatnam"}
                </span>
              </span>
            </a>
          ) : (
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid h-10 w-10 md:h-11 md:w-11 shrink-0 place-items-center rounded-full border border-[#c5a880]/70 bg-[#c5a880]/15 font-serif text-lg md:text-xl font-semibold text-[#8c6b2f]" aria-hidden="true">{hotelInitial}</span>
              <span className="min-w-0">
                <span className="block font-serif text-lg md:text-xl font-semibold leading-tight text-[#111111] truncate">{hotelName}</span>
                <span className="block text-[10px] font-medium uppercase tracking-[0.18em] text-[#9e7c3e] truncate">
                  {isDefaultProperty ? "Visakhapatnam · Near Beach Road" : "Visakhapatnam"}
                </span>
              </span>
            </div>
          )}

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <span className="hidden lg:inline-flex items-center gap-1.5 rounded-full border border-[#eae6df] bg-white px-3 py-1.5 text-xs font-medium text-[#111111]">
              <Star className="h-3.5 w-3.5 fill-[#d4af37] text-[#d4af37]" />
              <span>4.8 / 5.0 · 250+ Verified Reviews</span>
            </span>
            {phoneDisplay && (
              <a
                href={`tel:${phoneDisplay.replace(/[^+\d]/g, "")}`}
                className="inline-flex min-h-[44px] md:min-h-[40px] items-center gap-1.5 rounded-lg border border-[#d8d1c5] bg-white px-3 py-1.5 text-xs font-semibold text-[#111111] hover:border-[#c5a880] transition-colors"
                aria-label={`Call ${hotelName}`}
              >
                <Phone className="h-3.5 w-3.5 text-[#9e7c3e]" />
                <span className="hidden sm:inline">{phoneDisplay}</span>
                <span className="sm:hidden">Call</span>
              </a>
            )}
          </div>
        </div>
      </header>

      {/* 3. Editorial Luxury Hero */}
      <section className="relative overflow-hidden bg-[#1e1d1a] text-white">
        {isDefaultProperty && (
          <>
            <img
              src={LUXURY_HERO_PHOTO}
              alt={`${hotelName} lobby interior`}
              className="absolute inset-0 h-full w-full object-cover opacity-55"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-[#111111]/60 via-[#111111]/55 to-[#111111]/80" aria-hidden="true" />
          </>
        )}
        <div className="relative mx-auto max-w-5xl px-4 md:px-8 py-12 md:py-20 text-center space-y-4">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[#c5a880]/50 bg-black/35 backdrop-blur-sm px-3.5 py-1 text-[11px] font-medium text-[#f4e4c3]">
            <Star className="h-3 w-3 fill-[#d4af37] text-[#d4af37]" />
            <span>4.8 / 5.0 · 250+ Verified Reviews · Direct Booking</span>
          </div>
          <h1 className="font-serif text-3xl sm:text-5xl md:text-[54px] font-medium leading-[1.1] tracking-tight text-white">
            {isDefaultProperty ? "Upscale Comfort Near Vizag Beach Road" : `${hotelName} · Direct Boutique Stay`}
          </h1>
          <p className="mx-auto max-w-2xl text-sm md:text-base leading-relaxed text-white/85">
            {isDefaultProperty
              ? "Skip OTA commissions. Share your stay dates below to check live availability and receive an instant direct discount quote from our Front Desk on WhatsApp."
              : `Book directly with ${hotelName}. Share your stay dates below for live availability and an instant discounted quote on WhatsApp.`}
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-1 text-[11px] font-medium text-white/90">
            <span className="rounded-md bg-white/15 px-3 py-1 backdrop-blur-sm">Zero OTA Commissions</span>
            <span className="rounded-md bg-white/15 px-3 py-1 backdrop-blur-sm">Instant WhatsApp Quote</span>
            <span className="rounded-md bg-white/15 px-3 py-1 backdrop-blur-sm">Best Price Assured</span>
          </div>
        </div>
      </section>

      {/* 4. Interactive Booking Engine Card */}
      <main id="booking-engine" className="relative z-10 mx-auto max-w-2xl px-4 md:px-6 -mt-6 md:-mt-10 pb-14">
        {done ? (
          <Card className="rounded-2xl border border-[#c5a880]/50 bg-white p-6 md:p-8 space-y-4 text-center shadow-xl text-[#111111]">
            <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-[#25d366]/15 text-[#128c7e]">
              <BadgeCheck className="h-6 w-6" />
            </span>
            <p className="font-serif text-2xl md:text-3xl font-medium">Your quote request is ready</p>
            <p className="text-sm text-[#111111]/70">
              Reference <span className="font-semibold text-[#111111]">{done.ref}</span>
            </p>
            <p className="text-sm text-[#111111]/80">
              Send the WhatsApp message and our Front Desk Reservation Team will reply with your best direct quote.
            </p>
            <Button asChild className="w-full min-h-[48px] bg-[#25d366] hover:bg-[#128c7e] text-white font-semibold">
              <a href={done.link}><MessageCircle className="h-4 w-4 mr-1.5" /> Chat on WhatsApp</a>
            </Button>
          </Card>
        ) : (
          <Card className="rounded-2xl border border-[#eae6df] bg-white p-5 md:p-7 shadow-xl space-y-5 text-[#111111]">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#eae6df]">
              <div>
                <h2 className="font-serif text-2xl md:text-[28px] font-medium leading-tight text-[#111111]">
                  Book Your Stay on WhatsApp
                </h2>
                <p className="text-xs text-[#111111]/65 mt-0.5">Live availability · Best direct quote in minutes</p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px] font-medium">
                <span className="inline-flex items-center gap-1 rounded-full bg-[#f4efe4] px-2.5 py-1 text-[#5f4b23]">
                  <Clock className="h-3 w-3" /> In {checkInLabel}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-[#f4efe4] px-2.5 py-1 text-[#5f4b23]">
                  <Clock className="h-3 w-3" /> Out {checkOutLabel}
                </span>
              </div>
            </div>

            <fieldset disabled={busy || !!pendingDraft} className="space-y-5 border-0 p-0 m-0 min-w-0">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium text-[#111111]/80">Full name</Label>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                    placeholder="Your full name"
                    className="h-11 bg-[#f9f8f6] border-[#ddd6ca] text-[#111111] placeholder:text-[#111111]/40 focus-visible:ring-[#c5a880]"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium text-[#111111]/80">Mobile number</Label>
                  <Input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    inputMode="tel"
                    placeholder="10-digit mobile"
                    className="h-11 bg-[#f9f8f6] border-[#ddd6ca] text-[#111111] placeholder:text-[#111111]/40 focus-visible:ring-[#c5a880]"
                  />
                </div>
              </div>

              {/* Stylized Check-in & Check-out Calendar Boxes (Design 1) */}
              <div className="grid grid-cols-2 gap-3">
                <label className="relative block cursor-pointer rounded-xl border border-[#d8d1c5] bg-[#f9f8f6] px-3.5 py-3 hover:border-[#c5a880] transition-colors min-h-[68px]">
                  <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#9e7c3e]">
                    <CalendarDays className="h-3.5 w-3.5" /> Check-in
                  </span>
                  <span className="mt-1 flex items-baseline gap-1.5">
                    <span className="font-serif text-2xl font-semibold leading-none text-[#111111]">{checkInDisplay.day}</span>
                    <span className="text-xs text-[#111111]/70 truncate">{checkInDisplay.monthYear}</span>
                  </span>
                  <input
                    type="date"
                    aria-label="Check-in"
                    min={iso(0)}
                    value={checkIn}
                    onChange={(e) => {
                      setCheckIn(e.target.value);
                      if (checkOut <= e.target.value) {
                        const d = new Date(e.target.value + "T00:00:00");
                        d.setDate(d.getDate() + 1);
                        setCheckOut(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
                      }
                    }}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>

                <label className="relative block cursor-pointer rounded-xl border border-[#d8d1c5] bg-[#f9f8f6] px-3.5 py-3 hover:border-[#c5a880] transition-colors min-h-[68px]">
                  <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#9e7c3e]">
                    <CalendarDays className="h-3.5 w-3.5" /> Check-out
                  </span>
                  <span className="mt-1 flex items-baseline gap-1.5">
                    <span className="font-serif text-2xl font-semibold leading-none text-[#111111]">{checkOutDisplay.day}</span>
                    <span className="text-xs text-[#111111]/70 truncate">{checkOutDisplay.monthYear}</span>
                  </span>
                  <input
                    type="date"
                    aria-label="Check-out"
                    min={checkIn}
                    value={checkOut}
                    onChange={(e) => setCheckOut(e.target.value)}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
              </div>

              {/* Timing Window Selectors */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="arrival-slot" className="text-xs font-medium text-[#111111]/80">Expected check-in time</Label>
                  <Select value={earlySlot ?? "standard"} onValueChange={(value) => setEarlySlot(value === "standard" ? null : value as EarlyCheckInSlot)}>
                    <SelectTrigger id="arrival-slot" className="w-full h-auto min-h-11 bg-[#f9f8f6] border-[#ddd6ca] text-[#111111] text-left whitespace-normal [&>span]:line-clamp-none">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="standard">Standard (1:00 PM onwards) {"\u00b7"} Included</SelectItem>
                      {EARLY_CHECK_IN_SLOTS.map((slot) => <SelectItem key={slot.value} value={slot.value}>{slot.label.replace(/\s*\(.*\)/, "")}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {earlySlot === "before-6" && (
                    <div className="space-y-1.5 pt-1 pl-2 border-l-2 border-[#c5a880] animate-in fade-in duration-200">
                      <Label htmlFor="exact-arrival-time" className="text-xs font-medium text-[#111111]">
                        Expected arrival time (Before 6:00 AM)
                      </Label>
                      <Input
                        id="exact-arrival-time"
                        type="time"
                        value={exactArrival}
                        onChange={(e) => setExactArrival(e.target.value)}
                        className="h-10 max-w-xs bg-[#f9f8f6] border-[#ddd6ca] text-[#111111]"
                      />
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="departure-slot" className="text-xs font-medium text-[#111111]/80">Expected check-out time</Label>
                  <Select value={lateSlot ?? "standard"} onValueChange={(value) => setLateSlot(value === "standard" ? null : value as LateCheckOutSlot)}>
                    <SelectTrigger id="departure-slot" className="w-full h-auto min-h-11 bg-[#f9f8f6] border-[#ddd6ca] text-[#111111] text-left whitespace-normal [&>span]:line-clamp-none">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="standard">Standard (by 11:00 AM) {"\u00b7"} Included</SelectItem>
                      {LATE_CHECK_OUT_SLOTS.map((slot) => <SelectItem key={slot.value} value={slot.value}>{slot.label.replace(/\s*\(.*\)/, "")}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {lateSlot === "after-4pm" && (
                    <div className="space-y-1.5 pt-1 pl-2 border-l-2 border-[#c5a880] animate-in fade-in duration-200">
                      <Label htmlFor="exact-departure-time" className="text-xs font-medium text-[#111111]">
                        Expected departure time (After 4:00 PM)
                      </Label>
                      <Input
                        id="exact-departure-time"
                        type="time"
                        value={exactDeparture}
                        onChange={(e) => setExactDeparture(e.target.value)}
                        className="h-10 max-w-xs bg-[#f9f8f6] border-[#ddd6ca] text-[#111111]"
                      />
                    </div>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-[#111111]/60 -mt-2">
                Early check-in and late check-out charges are per room, subject to availability. Best Price Assured.
              </p>

              {/* Guest Steppers */}
              <div className="rounded-xl border border-[#eae6df] bg-[#f9f8f6] p-3.5 space-y-2.5">
                <Label className="flex items-center gap-1.5 text-xs font-medium text-[#111111]/80">
                  <Users className="h-3.5 w-3.5 text-[#9e7c3e]" /> Guests
                </Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-[#eae6df] px-3 py-2">
                    <span className="text-xs font-medium">Adults</span>
                    <Counter label="adults" value={adults} min={1} max={60} onChange={setAdults} />
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-[#eae6df] px-3 py-2">
                    <span className="text-xs font-medium">Children</span>
                    <Counter label="children" value={children} max={40} onChange={setChildren} />
                  </div>
                </div>
              </div>

              {/* Live Room Cards */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs font-semibold uppercase tracking-wider text-[#111111]/80">Select Rooms</Label>
                  <span role="status" className="rounded-full bg-[#f4efe4] border border-[#e3d7be] px-2.5 py-0.5 text-[11px] font-semibold text-[#7c5f2b]">
                    {roomsReq ? `Selected: ${roomsReq} ${roomsReq === 1 ? "room" : "rooms"}` : "Select at least 1 room"}
                  </span>
                </div>
                {loading && <p className="text-xs text-[#111111]/60" role="status">Checking live availability{"\u2026"}</p>}
                {availabilityError && (
                  <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-3">
                    <p className="text-sm text-rose-700" role="alert">{availabilityError}</p>
                    {validDates && (
                      <Button type="button" variant="outline" className="border-rose-300 text-rose-700 bg-white" disabled={loading} onClick={() => void availability.refetch()}>
                        Retry checking availability
                      </Button>
                    )}
                  </div>
                )}
                {!loading && !availabilityError && !types.length && (
                  <p className="text-sm text-[#111111]/65 rounded-xl border border-[#eae6df] bg-[#f9f8f6] p-3">
                    No rooms available for these dates. Please choose other dates or contact Reception.
                  </p>
                )}
                {types.map((t) => {
                  const count = counts[t.room_type_key] ?? 0;
                  const perRoom = guestsPerRoom[t.room_type_key] ?? 2;
                  return (
                    <div
                      key={t.room_type_key}
                      className={`rounded-xl border p-4 space-y-2.5 transition-colors ${
                        count > 0 ? "border-[#c5a880] bg-[#fcf8f0]" : "border-[#eae6df] bg-white hover:border-[#d8d1c5]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-serif text-xl font-medium leading-tight text-[#111111]">{t.type}</p>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="inline-flex items-center rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 font-medium text-emerald-700">
                              {t.available} available
                            </span>
                            {isDefaultProperty && (
                              <a
                                href={roomTourUrlForCategory(t.type)}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-[#9e7c3e] hover:text-[#7c5f2b]"
                              >
                                <PlayCircle className="h-3.5 w-3.5" />
                                Watch Room Tour Video
                              </a>
                            )}
                          </div>
                        </div>
                        <Counter
                          label={t.type}
                          value={count}
                          max={Math.min(t.available, 20)}
                          onChange={(value) => setCounts((old) => ({ ...old, [t.room_type_key]: value }))}
                        />
                      </div>
                      {count > 0 && (
                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#eae6df] text-xs">
                          <span className="text-[#111111]/70">
                            Guests / room{perRoom > 2 ? ` (+${perRoom - 2} extra ₹${((perRoom - 2) * 500).toLocaleString("en-IN")}/n)` : ""}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {[1, 2, 3].map((gp) => (
                              <button
                                key={gp}
                                type="button"
                                onClick={() => setGuestsPerRoom((old) => ({ ...old, [t.room_type_key]: gp }))}
                                className={`min-h-[36px] min-w-[36px] rounded-md border px-2 text-xs font-semibold transition ${
                                  perRoom === gp
                                    ? "border-[#c5a880] bg-[#111111] text-[#f4e4c3]"
                                    : "border-[#d8d1c5] bg-white text-[#111111]/70 hover:text-[#111111]"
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
                {!roomsReq && <p className="text-xs text-[#111111]/60">Select at least one room to view pricing.</p>}
                {selectionError && <p className="text-sm text-rose-700" role="alert">{selectionError}</p>}
              </div>

              {estimate && !canShowWhatsAppPrice(phone, roomsReq) && (
                <p className="text-xs text-[#9e7c3e] bg-[#f4efe4]/60 border border-[#e3d7be] rounded-lg px-3 py-2">
                  Enter a valid 10-digit mobile number above to reveal your stay total.
                </p>
              )}
              {leadPayload && !showPrice && !captureError && (
                <p className="text-xs text-[#111111]/60" role="status">Saving your enquiry{"\u2026"}</p>
              )}
              {captureError && <p className="text-sm text-rose-700" role="alert">{captureError}</p>}

              {estimate && showPrice && (
                <div className="rounded-xl border border-[#c5a880]/60 bg-[#fcf8f0] p-4 space-y-2 text-sm" aria-label="Booking estimate">
                  <div className="flex justify-between gap-2">
                    <span>Base room tariff {"\u00b7"} {roomsReq} {roomsReq === 1 ? "room" : "rooms"}</span>
                    <span className="font-medium tabular-nums">{fmtINR(estimate.pricing.mainStayCharges)}</span>
                  </div>
                  {estimate.pricing.additionalLineItems.map((line) => (
                    <div key={line.label} className="flex justify-between gap-3">
                      <span>{line.label}</span>
                      <span className="shrink-0 tabular-nums">{fmtINR(line.value)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between text-[#111111]/65 text-xs">
                    <span>Taxable base tariff</span>
                    <span className="tabular-nums">{fmtINR(estimate.pricing.subtotal)}</span>
                  </div>
                  <div className="flex justify-between text-[#111111]/65 text-xs">
                    <span>GST ({Math.round(estimate.pricing.taxRate * 100)}%) included</span>
                    <span className="tabular-nums">{fmtINR(estimate.pricing.taxes)}</span>
                  </div>
                  {estimate.pricing.securityDeposit > 0 && (
                    <div className="flex justify-between text-[#111111]/65 text-xs">
                      <span>Security deposit (refundable, 0% GST)</span>
                      <span className="tabular-nums">{fmtINR(estimate.pricing.securityDeposit)}</span>
                    </div>
                  )}
                  <div className="pt-2 border-t border-[#e3d7be] flex justify-between text-base font-semibold text-[#111111]">
                    <span>Published rate (incl. GST)</span>
                    <span className="tabular-nums">{fmtINR(estimate.pricing.grandTotal)}</span>
                  </div>
                  <p className="rounded-lg border border-[#e3d7be] bg-white p-2.5 text-[11px] leading-relaxed text-[#5f4b23]">
                    This shows the published rate. Once you submit on WhatsApp, our Front Desk Team will reply with your best direct discount.
                  </p>
                </div>
              )}
            </fieldset>

            {error && <p className="text-sm text-rose-700" role="alert">{error}</p>}

            {/* Desktop inline CTA */}
            <div className="hidden md:block pt-1 space-y-2">
              {!receptionWa && !loading && (
                <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
                  WhatsApp reservation contact is not configured yet for {hotelName}.
                </p>
              )}
              <Button
                className="w-full min-h-[52px] rounded-xl bg-[#25d366] hover:bg-[#128c7e] text-white text-sm font-semibold shadow-md transition-colors"
                onClick={submit}
                disabled={busy || loading || !estimate || !receptionWa}
              >
                <MessageCircle className="h-4 w-4 mr-1.5" />
                {busy ? "Sending request\u2026" : "Get Best Quote on WhatsApp"}
              </Button>
            </div>
          </Card>
        )}
      </main>

      {/* 5–10. Editorial Hospitality Sections */}
      <WhyBookDirectSection hotelName={hotelName} />
      <RoomsShowcaseSection isDefaultProperty={isDefaultProperty} onSelectScroll={scrollToBooking} />
      <AmenitiesGridSection hotelName={hotelName} />
      <ExploreVizagSection isDefaultProperty={isDefaultProperty} />
      <CuratedGallerySection isDefaultProperty={isDefaultProperty} />
      <BookingFaqsSection
        hotelName={hotelName}
        isDefaultProperty={isDefaultProperty}
        checkInLabel={checkInLabel}
        checkOutLabel={checkOutLabel}
      />

      {/* 11. Luxury Footer */}
      <LuxuryFooter
        hotelName={hotelName}
        hotelInitial={hotelInitial}
        isDefaultProperty={isDefaultProperty}
        phoneDisplay={phoneDisplay}
        receptionWa={receptionWa}
        address={propertyInfo.address ?? ""}
      />

      {/* Sticky Mobile Bottom CTA Bar */}
      {!done && (
        <div
          className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-[#eae6df] bg-white/95 backdrop-blur-md px-4 pt-3 shadow-[0_-4px_20px_rgba(0,0,0,0.08)] space-y-2"
          style={{ paddingBottom: "max(0.85rem, env(safe-area-inset-bottom, 0px))" }}
        >
          {estimate && showPrice && (
            <div className="flex items-center justify-between text-xs font-semibold text-[#111111]">
              <span>Published rate (incl. GST)</span>
              <span className="text-sm tabular-nums">{fmtINR(estimate.pricing.total)}</span>
            </div>
          )}
          <Button
            className="w-full min-h-[46px] rounded-xl bg-[#25d366] hover:bg-[#128c7e] text-white text-sm font-semibold"
            onClick={submit}
            disabled={busy || loading || !estimate || !receptionWa}
          >
            <MessageCircle className="h-4 w-4 mr-1.5" />
            {busy ? "Sending request\u2026" : "Get Best Quote on WhatsApp"}
          </Button>
        </div>
      )}

      {/* Desktop Floating WhatsApp Chat Button */}
      {receptionWa && (
        <a
          href={`https://wa.me/${receptionWa}`}
          target="_blank"
          rel="noreferrer"
          aria-label={`Chat with ${hotelName} on WhatsApp`}
          className="hidden md:inline-flex fixed right-6 bottom-6 z-40 h-14 w-14 items-center justify-center rounded-full bg-[#25d366] text-white shadow-lg hover:bg-[#128c7e] transition-colors"
        >
          <MessageCircle className="h-6 w-6" />
        </a>
      )}
    </div>
  );
}
