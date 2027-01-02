import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { createIsomorphicFn, useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BadgeCheck,
  Check,
  CreditCard,
  ExternalLink,
  MessageCircle,
  Phone,
  ShieldCheck,
  Star,
} from "lucide-react";
import { BookingBrandLogo, BookingFaqsSection, LuxuryFooter, WhyBookDirectSection } from "@/components/whatsapp-booking/luxury-sections";
import { BookingStepStay } from "@/components/whatsapp-booking/booking-step-stay";
import { BookingStepRooms } from "@/components/whatsapp-booking/booking-step-rooms";
import { BookingStepCheckout } from "@/components/whatsapp-booking/booking-step-checkout";
import { BookingMobileDock } from "@/components/whatsapp-booking/booking-mobile-dock";
import { BookingConciergeWidget } from "@/components/whatsapp-booking/booking-concierge-widget";
import { WhatsAppIcon } from "@/components/whatsapp-booking/whatsapp-icon";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  confirmBookingEnginePayment,
  createBookingEngineOrder,
  createWhatsAppDraft,
  getAvailability,
  getEngineConfig,
  getPublicBookingPromoCodesFn,
  validateBookingPromoCodeFn,
} from "@/lib/booking-engine.functions";
import { planWhatsAppRooms, type EngineCategory } from "@/lib/whatsapp-booking-selection";
import { fmtINR } from "@/lib/pricing";
import { allocateRequestedRooms } from "@/lib/booking-engine-rooms";
import { waLink } from "@/lib/whatsapp-pitch";
import type { EarlyCheckInSlot, LateCheckOutSlot } from "@/lib/mock-data";
import { bookingTimingLabels } from "@/lib/whatsapp-booking-timing";
import { upsertLeadFromBookingEngine } from "@/lib/leads.functions";
import {
  type AttributionPayload,
  loadStoredAttribution,
  mergeAttribution,
  parseAttributionFromSearch,
  readGaClientIdFromCookie,
  saveStoredAttribution,
} from "@/lib/attribution";
import {
  GA_DISABLE_KEY,
  applyPublicAnalyticsConsent,
  submitWhatsAppEnquiryWithTracking,
  syncPublicAnalyticsOnMount,
} from "@/lib/public-analytics-consent";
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
import { buildEnquiryRef, buildWhatsAppQuoteMessage } from "@/lib/booking-engine-catalog";

const requestHostname = createIsomorphicFn()
  .server(async () => {
    const { getRequestUrl } = await import("@tanstack/react-start/server");
    return getRequestUrl().hostname;
  })
  .client(async () => window.location.hostname);

const availabilityKey = (propertyId: string, checkIn: string, checkOut: string) =>
  ["whatsapp-availability", propertyId, checkIn, checkOut] as const;

const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

function iso(days: number) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const d = new Date(`${today}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nightsBetween(ci: string, co: string): number {
  if (!ci || !co || co <= ci) return 0;
  const a = Date.parse(`${ci}T00:00:00Z`);
  const b = Date.parse(`${co}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.max(1, Math.round((b - a) / 86_400_000));
}

export const Route = createFileRoute("/booknow")({
  validateSearch: (search: Record<string, unknown>) => ({
    property: typeof search.property === "string" ? search.property : undefined,
    check_in: isYmd(search.check_in) ? search.check_in : undefined,
    check_out: isYmd(search.check_out) ? search.check_out : undefined,
    adults: search.adults != null ? Number(search.adults) || undefined : undefined,
    children: search.children != null ? Number(search.children) || undefined : undefined,
    guests: search.guests != null ? Number(search.guests) || undefined : undefined,
    rooms: search.rooms != null ? Number(search.rooms) || undefined : undefined,
    room: typeof search.room === "string" ? search.room : undefined,
  }),
  loaderDeps: ({ search }) => ({
    property: search.property,
    check_in: search.check_in,
    check_out: search.check_out,
  }),
  loader: async ({ context, deps }) => {
    const resolution = resolvePropertyRequest(await requestHostname(), deps.property);
    const today = iso(0);
    const checkIn = deps.check_in && deps.check_in >= today ? deps.check_in : today;
    const checkOut = deps.check_out && deps.check_out > checkIn ? deps.check_out : iso(1);
    let initialAvailability: Awaited<ReturnType<typeof getAvailability>> | null = null;
    let initialEngineConfig: Awaited<ReturnType<typeof getEngineConfig>> | null = null;
    if (!resolution.error && resolution.propertyId) {
      try {
        [initialAvailability, initialEngineConfig] = await Promise.all([
          context.queryClient.ensureQueryData({
            queryKey: availabilityKey(resolution.propertyId, checkIn, checkOut),
            queryFn: () =>
              withAvailabilityTimeout(
                getAvailability({
                  data: {
                    property_id: resolution.propertyId!,
                    check_in: checkIn,
                    check_out: checkOut,
                    guests: 2,
                  },
                }),
              ),
            retry: false,
            staleTime: 30_000,
          }),
          context.queryClient
            .ensureQueryData({
              queryKey: ["be", "config", resolution.propertyId],
              queryFn: () => getEngineConfig({ data: { property_id: resolution.propertyId! } }),
              retry: false,
              staleTime: 5 * 60_000,
            })
            .catch(() => null),
        ]);
      } catch {
        // Keep the booking engine reachable when preload fails; client offers retry.
      }
    }
    return { resolution, checkIn, checkOut, initialAvailability, initialEngineConfig, loadedAt: Date.now() };
  },
  errorComponent: () => (
    <div className="p-6 text-center space-y-3">
      <p>Booking page could not be loaded.</p>
      <Button onClick={() => window.location.reload()}>Reload booking page</Button>
    </div>
  ),
  notFoundComponent: () => <p className="p-6 text-center">Booking page unavailable.</p>,
  head: ({ loaderData }) => {
    const propertyId = loaderData?.resolution?.propertyId ?? DEFAULT_PROPERTY_ID;
    const hotelName = loaderData?.initialAvailability?.property?.name || getPropertyDisplayName(propertyId);
    const canonicalUrl = getPublicBookingUrl(propertyId);
    const title = `${hotelName} | Direct Booking Engine`;
    const description = `Reserve your stay directly at ${hotelName}. Instant online confirmation or best direct price on WhatsApp with zero middleman fees.`;
    return {
      links: [{ rel: "canonical", href: canonicalUrl }],
      meta: [
        { title },
        { name: "description", content: description },
        { name: "robots", content: "index, follow" },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:url", content: canonicalUrl },
        { property: "og:type", content: "website" },
      ],
    };
  },
  component: WhatsAppBooking,
});

declare global {
  interface Window {
    Razorpay?: any;
  }
}

function WhatsAppBooking() {
  const {
    resolution,
    checkIn: initialCheckIn,
    checkOut: initialCheckOut,
    initialAvailability,
    initialEngineConfig,
    loadedAt,
  } = Route.useLoaderData();
  const searchParams = Route.useSearch();
  const navigate = useNavigate();

  const fetchAvailability = useServerFn(getAvailability);
  const fetchEngineConfig = useServerFn(getEngineConfig);
  const createDraftFn = useServerFn(createWhatsAppDraft);
  const validatePromoFn = useServerFn(validateBookingPromoCodeFn);
  const fetchPublicPromosFn = useServerFn(getPublicBookingPromoCodesFn);
  const createOrderFn = useServerFn(createBookingEngineOrder);
  const confirmPayFn = useServerFn(confirmBookingEnginePayment);
  const payInFlightRef = useRef(false);

  const propertyId = resolution.propertyId ?? DEFAULT_PROPERTY_ID;
  const isDefaultProperty = propertyId === DEFAULT_PROPERTY_ID;
  const fallbackDomainCfg = getPropertyDomainConfig(propertyId);

  const hasPrefilledSearch = Boolean(
    searchParams.room || searchParams.rooms || (searchParams.check_in && searchParams.check_out),
  );
  const [currentStep, setCurrentStep] = useState<1 | 2 | 3>(hasPrefilledSearch ? 2 : 1);
  const [quickEditOpen, setQuickEditOpen] = useState(false);
  const [preselectNotice, setPreselectNotice] = useState<string | null>(null);
  const [quickAdultsDraft, setQuickAdultsDraft] = useState(String(initialAdults));
  const [quickChildrenDraft, setQuickChildrenDraft] = useState(String(initialChildren));
  const [checkIn, setCheckIn] = useState(initialCheckIn);
  const [checkOut, setCheckOut] = useState(initialCheckOut);
  const validDates = Boolean(checkIn && checkOut && checkOut > checkIn);
  const nights = nightsBetween(checkIn, checkOut);

  const availability = useQuery({
    queryKey: availabilityKey(propertyId, checkIn, checkOut),
    queryFn: () =>
      withAvailabilityTimeout(
        fetchAvailability({
          data: { check_in: checkIn, check_out: checkOut, guests: 2, property_id: propertyId },
        }),
      ),
    enabled: validDates && !resolution.error,
    initialData:
      checkIn === initialCheckIn && checkOut === initialCheckOut ? initialAvailability ?? undefined : undefined,
    initialDataUpdatedAt: loadedAt,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const engineConfigQ = useQuery({
    queryKey: ["be", "config", propertyId],
    queryFn: () => fetchEngineConfig({ data: { property_id: propertyId } }),
    enabled: !resolution.error,
    initialData: initialEngineConfig ?? undefined,
    staleTime: 5 * 60_000,
  });

  const onlinePayEnabled = Boolean(
    engineConfigQ.data?.payment?.allow_full_payment || engineConfigQ.data?.payment?.allow_part_payment,
  );

  useEffect(() => {
    if (!onlinePayEnabled || typeof document === "undefined") return;
    if (document.querySelector('script[src*="checkout.razorpay.com"]')) return;
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.async = true;
    document.body.appendChild(s);
  }, [onlinePayEnabled]);

  const loading = validDates && !resolution.error && (availability.isPending || availability.isFetching);
  const availabilityError = !validDates
    ? "Check-out must be after check-in."
    : availability.isError
      ? "Availability could not be loaded. Please retry or call Reception."
      : "";
  const types: EngineCategory[] = validDates && !availabilityError ? availability.data?.results ?? [] : [];

  const propertyInfo = availability.data?.property ?? {
    id: propertyId,
    name: getPropertyDisplayName(propertyId),
    address: "",
    phone: fallbackDomainCfg.defaultPhone,
    booking_prefix: fallbackDomainCfg.code ?? "HEX",
    check_in_time: "13:00",
    check_out_time: "11:00",
  };

  const hotelName = propertyInfo.name || getPropertyDisplayName(propertyId);
  const hotelInitial = derivePropertyMonogram(hotelName, fallbackDomainCfg.code);
  const checkInLabel = formatHotelTime(propertyInfo.check_in_time || "13:00");
  const checkOutLabel = formatHotelTime(propertyInfo.check_out_time || "11:00");
  const phoneFallback = isDefaultProperty ? DEFAULT_RECEPTION_PHONE : "";
  const receptionWa = formatPhoneForWa(propertyInfo.phone, phoneFallback);

  const initialAdults = Math.min(60, Math.max(1, searchParams.adults ?? searchParams.guests ?? 2));
  const initialChildren = Math.min(40, Math.max(0, searchParams.children ?? 0));

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [adults, setAdults] = useState(initialAdults);
  const [children, setChildren] = useState(initialChildren);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [guestsPerRoom, setGuestsPerRoom] = useState<Record<string, number>>({});
  const [earlySlot, setEarlySlot] = useState<EarlyCheckInSlot | null>(null);
  const [lateSlot, setLateSlot] = useState<LateCheckOutSlot | null>(null);
  const [exactArrival, setExactArrival] = useState<string>("04:00");
  const [exactDeparture, setExactDeparture] = useState<string>("18:00");
  const [attribution, setAttribution] = useState<AttributionPayload | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const stored = loadStoredAttribution();
    const referrerHost = (() => {
      try {
        return document.referrer ? new URL(document.referrer).hostname : null;
      } catch {
        return null;
      }
    })();
    const incoming = parseAttributionFromSearch(window.location.search, {
      landingPath: window.location.pathname,
      referrerHost,
      gaClientId: stored?.consent_analytics === true ? readGaClientIdFromCookie() : null,
    });
    const merged = mergeAttribution(stored, incoming);
    syncPublicAnalyticsOnMount(merged?.consent_analytics);
    if (merged) {
      saveStoredAttribution(merged);
      setAttribution(merged);
    }
  }, []);

  const handleConsentChange = (nextConsent: boolean) => {
    const nowIso = new Date().toISOString();
    const base = attribution ?? loadStoredAttribution() ?? {};
    const updated = mergeAttribution(base, {
      ...base,
      consent_analytics: nextConsent,
      consent_updated_at: nowIso,
      captured_at: base.captured_at ?? nowIso,
      ga_client_id: nextConsent ? (base.ga_client_id ?? readGaClientIdFromCookie()) : null,
    });
    const finalAttr: AttributionPayload = updated ?? {
      consent_analytics: nextConsent,
      consent_updated_at: nowIso,
      captured_at: nowIso,
    };
    saveStoredAttribution(finalAttr);
    setAttribution(finalAttr);
    applyPublicAnalyticsConsent(nextConsent);
  };

  const trackPublicGtagEvent = (eventName: string, params: Record<string, unknown>) => {
    if (attribution?.consent_analytics !== true || typeof window === "undefined") return;
    const w = window as unknown as Record<string, unknown> & { gtag?: (...args: unknown[]) => void };
    if (w[GA_DISABLE_KEY] === true) return;
    if (typeof w.gtag === "function") {
      w.gtag("event", eventName, params);
    }
  };

  // Pre-select room(s) from ?rooms=... and/or ?room=... query params once availability loads
  const preselectedRoomApplied = useRef(false);
  useEffect(() => {
    if (preselectedRoomApplied.current || !types.length) return;
    const requestedRooms =
      searchParams.rooms != null && searchParams.rooms > 0
        ? Math.min(24, Math.floor(searchParams.rooms))
        : searchParams.room
          ? 1
          : 0;
    if (requestedRooms <= 0) return;

    const { counts: allocated, assignedRooms, shortfall } = allocateRequestedRooms(
      types,
      requestedRooms,
      searchParams.room,
    );
    if (assignedRooms > 0) {
      setCounts((old) => {
        const hasExisting = Object.values(old).some((v) => (v ?? 0) > 0);
        return hasExisting ? old : allocated;
      });
    }
    if (searchParams.rooms && searchParams.rooms > 0) {
      if (shortfall > 0 && assignedRooms > 0) {
        setPreselectNotice(
          `Requested ${requestedRooms} rooms, but only ${assignedRooms} available for these dates — customize below or contact reception for a Bulk/Group Enquiry.`,
        );
      } else if (shortfall > 0 && assignedRooms === 0) {
        setPreselectNotice(
          `No rooms available online for ${requestedRooms} rooms on these dates — try other dates or send a Bulk/Group Enquiry.`,
        );
      } else {
        setPreselectNotice(
          `Pre-selected ${assignedRooms} ${assignedRooms === 1 ? "room" : "rooms"} for ${initialAdults} ${initialAdults === 1 ? "Adult" : "Adults"} — customize Oak / Maple mix below.`,
        );
      }
    }
    preselectedRoomApplied.current = true;
  }, [searchParams.room, searchParams.rooms, types, initialAdults]);

  // Clamp selected room counts to live PMS availability when dates/availability change
  useEffect(() => {
    if (!types.length) return;
    setCounts((old) => {
      let changed = false;
      const next: Record<string, number> = { ...old };
      for (const t of types) {
        const cap = Math.max(0, Number(t.available) || 0);
        const cur = next[t.room_type_key] ?? 0;
        if (cur > cap) {
          next[t.room_type_key] = cap;
          changed = true;
        }
      }
      return changed ? next : old;
    });
  }, [types]);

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

  useEffect(() => {
    setQuickAdultsDraft(String(effectiveAdults));
  }, [effectiveAdults]);

  useEffect(() => {
    setQuickChildrenDraft(String(children));
  }, [children]);

  let estimate: ReturnType<typeof planWhatsAppRooms> | null = null;
  let selectionError = "";
  if (roomsReq > 0 && !loading) {
    try {
      estimate = planWhatsAppRooms({
        selections,
        categories: types,
        adults: effectiveAdults,
        children,
        check_in: checkIn,
        check_out: checkOut,
        early: earlySlot,
        late: lateSlot,
      });
    } catch (e) {
      selectionError = e instanceof Error ? e.message : "Please check your room selection.";
    }
  }

  const [busyMode, setBusyMode] = useState<"pay" | "whatsapp" | null>(null);
  const busy = busyMode !== null;
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ link: string; enquiryRef: string } | null>(null);
  const captureQueue = useRef<Promise<unknown>>(Promise.resolve());
  const [captureError, setCaptureError] = useState("");
  const [promoInput, setPromoInput] = useState("");
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoError, setPromoError] = useState("");
  const [appliedPromo, setAppliedPromo] = useState<{
    code: string;
    label: string;
    discountAmount: number;
    netTotal: number;
  } | null>(null);

  const [enquirySeed] = useState(() => Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, "X"));
  const enquiryRef = useMemo(
    () => buildEnquiryRef(propertyInfo.booking_prefix ?? fallbackDomainCfg.code, enquirySeed),
    [propertyInfo.booking_prefix, fallbackDomainCfg.code, enquirySeed],
  );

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

  const leadPayload =
    estimate && canCaptureWhatsAppLead(name, phone, roomsReq, checkIn, checkOut)
      ? JSON.stringify({
          guest_name: name.trim().length >= 2 ? name.trim() : "WhatsApp enquiry",
          phone,
          check_in: checkIn,
          check_out: checkOut,
          adults: effectiveAdults,
          children,
          rooms: roomsReq,
          room_type_name: estimate.summary,
          estimated_total: estimate.pricing.total,
          source_channel: "WhatsApp",
          property_id: propertyId,
          notes: `[${hotelName}] ${enquiryRef} · Unsubmitted booking engine enquiry. ${timingLabels.checkIn}; ${timingLabels.checkOut}${extrasNote}`,
          attribution: attribution ?? undefined,
        })
      : null;

  const showPrice = canShowWhatsAppPrice(phone, roomsReq);
  const grossTotal = estimate?.pricing.grandTotal ?? 0;

  useEffect(() => {
    setAppliedPromo(null);
    setPromoError("");
  }, [propertyId, grossTotal]);

  const effectiveGrandTotal = appliedPromo ? appliedPromo.netTotal : grossTotal;

  const publicPromosQ = useQuery({
    queryKey: ["be-public-promos", propertyId],
    queryFn: () => fetchPublicPromosFn({ data: { property_id: propertyId } }),
    staleTime: 60_000,
  });
  const publicPromos = publicPromosQ.data ?? [];

  async function handleApplyPromo(overrideCode?: string) {
    if (!estimate) return;
    const codeToTry = overrideCode ?? promoInput;
    if (overrideCode) setPromoInput(overrideCode);
    setPromoBusy(true);
    setPromoError("");
    try {
      const res = await validatePromoFn({
        data: { property_id: propertyId, code: codeToTry, gross_total: estimate.pricing.grandTotal },
      });
      if (!res.valid) {
        setAppliedPromo(null);
        setPromoError(res.reason);
      } else {
        setAppliedPromo({
          code: res.code,
          label: res.label,
          discountAmount: res.discountAmount,
          netTotal: res.netTotal,
        });
      }
    } catch (e: any) {
      setAppliedPromo(null);
      setPromoError(e?.message ?? "Could not validate promo code.");
    } finally {
      setPromoBusy(false);
    }
  }

  const whatsappPreviewMessage = estimate
    ? buildWhatsAppQuoteMessage({
        hotelName,
        enquiryRef,
        guestName: name,
        phoneDigits: phone.replace(/\D/g, ""),
        checkIn,
        checkOut,
        roomSummary: estimate.summary,
        adults: effectiveAdults,
        children,
        extraAdults: extraAdultsTotal,
        grandTotal: effectiveGrandTotal,
        checkInTimingLabel: timingLabels.checkIn,
        checkOutTimingLabel: timingLabels.checkOut,
      })
    : "";

  const focusError = (msg: string) => {
    setError(msg);
    if (typeof document !== "undefined") {
      window.setTimeout(() => {
        document.querySelector('[role="alert"]')?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 30);
    }
  };

  useEffect(() => {
    setCounts({});
    setDone(null);
  }, [propertyId]);

  useEffect(() => {
    if (typeof document === "undefined" || resolution.error) return;
    document.title = `${hotelName} | Direct Booking Engine`;
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) canonical.setAttribute("href", getPublicBookingUrl(propertyId));
  }, [hotelName, propertyId, resolution.error]);

  useEffect(() => {
    if (!leadPayload || done || busy) return;
    let active = true;
    setCaptureError("");
    const timer = window.setTimeout(() => {
      captureQueue.current = captureQueue.current
        .catch(() => undefined)
        .then(async () => {
          await upsertLeadFromBookingEngine({ data: JSON.parse(leadPayload) });
        });
      void captureQueue.current.catch(() => {
        if (active) {
          setCaptureError("Your enquiry could not be saved automatically. You can still submit below.");
        }
      });
    }, 450);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [leadPayload, done, busy]);

  function validateCommonInputs(): boolean {
    setError("");
    if (name.trim().length < 2) {
      focusError("Please enter your full name.");
      return false;
    }
    if (!canShowWhatsAppPrice(phone, roomsReq)) {
      focusError("Please enter a valid 10-digit WhatsApp mobile number.");
      return false;
    }
    if (checkOut <= checkIn) {
      focusError("Check-out must be after check-in.");
      return false;
    }
    if (roomsReq < 1) {
      focusError("Please select at least one room.");
      return false;
    }
    if (!estimate || loading) {
      focusError(selectionError || "Please wait for room details.");
      return false;
    }
    return true;
  }

  async function handlePayOnline() {
    if (payInFlightRef.current || busyMode !== null) return;
    if (!validateCommonInputs() || !estimate) return;
    payInFlightRef.current = true;
    setBusyMode("pay");
    try {
      const intl = normalizeOrThrow(phone);
      const draft = await createDraftFn({
        data: {
          selections: selections.filter((s) => s.rooms > 0),
          check_in: checkIn,
          check_out: checkOut,
          adults: effectiveAdults,
          children,
          guest_name: name.trim(),
          phone: intl,
          early: earlySlot,
          late: lateSlot,
          property_id: propertyId,
          promo_code: appliedPromo?.code ?? null,
          attribution: attribution ?? undefined,
        },
      });

      trackPublicGtagEvent("begin_checkout", {
        currency: "INR",
        value: Math.round(draft.total),
        transaction_id: draft.booking_id,
      });

      const order = await createOrderFn({
        data: {
          booking_id: draft.booking_id,
          intent: "full",
          amount: Math.round(draft.total),
          attribution: attribution ?? undefined,
        },
      });

      await new Promise<void>((resolve) => {
        let tries = 0;
        const wait = () => {
          if (window.Razorpay) return resolve();
          if (++tries > 40) return resolve();
          window.setTimeout(wait, 50);
        };
        wait();
      });

      if (!window.Razorpay) {
        payInFlightRef.current = false;
        setBusyMode(null);
        return focusError("Online payment SDK could not load. Please retry or chat on WhatsApp.");
      }

      const rz = new window.Razorpay({
        key: order.keyId,
        order_id: order.orderId,
        amount: order.amount,
        currency: order.currency,
        name: hotelName,
        description: `Booking ${order.bookingReference}`,
        prefill: { name: order.guestName, contact: order.phone },
        theme: { color: "#CFA459" },
        handler: async (resp: any) => {
          try {
            const verified = await confirmPayFn({
              data: {
                booking_id: draft.booking_id,
                razorpay_order_id: resp.razorpay_order_id,
                razorpay_payment_id: resp.razorpay_payment_id,
                razorpay_signature: resp.razorpay_signature,
              },
            });
            payInFlightRef.current = false;
            navigate({ to: "/booking-engine/confirmation/$ref", params: { ref: verified.reference } });
          } catch (err: any) {
            payInFlightRef.current = false;
            setBusyMode(null);
            focusError(err?.message ?? "Payment verification failed. Please contact Reception.");
          }
        },
        modal: {
          ondismiss: () => {
            payInFlightRef.current = false;
            setBusyMode(null);
          },
        },
      });
      rz.open();
    } catch (e: any) {
      payInFlightRef.current = false;
      setBusyMode(null);
      focusError(e?.message ?? "Could not initiate online payment. Please try WhatsApp Quote instead.");
    }
  }

  async function handleWhatsAppQuote() {
    if (!receptionWa) {
      return focusError(`WhatsApp reservation contact is not configured yet for ${hotelName}.`);
    }
    if (!validateCommonInputs() || !estimate) return;
    setBusyMode("whatsapp");
    try {
      await captureQueue.current.catch(() => undefined);
      const intl = normalizeOrThrow(phone);
      const timing = bookingTimingLabels(
        earlySlot,
        lateSlot,
        earlySlot === "before-6" ? exactArrival : null,
        lateSlot === "after-4pm" ? exactDeparture : null,
      );
      await submitWhatsAppEnquiryWithTracking({
        upsertLead: () =>
          upsertLeadFromBookingEngine({
            data: {
              guest_name: name.trim(),
              phone: intl,
              check_in: checkIn,
              check_out: checkOut,
              adults: effectiveAdults,
              children,
              rooms: roomsReq,
              room_type_name: estimate.summary,
              estimated_total: estimate.pricing.total,
              source_channel: "WhatsApp",
              property_id: propertyId,
              notes: `[${hotelName}] ${enquiryRef} · WhatsApp quote enquiry. ${timing.checkIn}; ${timing.checkOut}${extrasNote}`,
              attribution: attribution ?? undefined,
            },
          }),
        consentAnalytics: attribution?.consent_analytics ?? null,
        value: estimate.pricing?.total ?? 0,
        enquiryRef,
      });
      const link = waLink(receptionWa, whatsappPreviewMessage);
      setDone({ link, enquiryRef });
      window.location.href = link;
    } catch (e: any) {
      focusError(e?.message ?? "Something went wrong. Please try again.");
    } finally {
      setBusyMode(null);
    }
  }

  if (resolution.error) {
    return (
      <div className="min-h-dvh bg-[#FBF9F6] text-[#1C1B18] px-4 py-12 flex items-center justify-center">
        <Card className="p-6 max-w-md text-center space-y-2 border-[#eae6df] bg-white">
          <h1 className="font-serif text-xl">Booking page unavailable</h1>
          <p className="text-sm text-[#1C1B18]/70">{resolution.error}</p>
        </Card>
      </div>
    );
  }

  const phoneDisplay = (propertyInfo.phone || (isDefaultProperty ? "+91 99859 08131" : "")).trim();
  const handleMobileDockAction = () => {
    if (currentStep === 1) {
      if (!validDates) return focusError("Check-out must be after check-in.");
      setError("");
      setCurrentStep(2);
      return;
    }
    if (currentStep === 2) {
      if (roomsReq < 1) return focusError("Please select at least one room to continue.");
      setError("");
      setCurrentStep(3);
      return;
    }
    if (onlinePayEnabled && showPrice) {
      void handlePayOnline();
    } else {
      void handleWhatsAppQuote();
    }
  };

  const mobileDockLabel =
    currentStep === 1
      ? "Select Rooms"
      : currentStep === 2
        ? "Continue to Details"
        : onlinePayEnabled && showPrice
          ? "Pay Online & Confirm"
          : "Chat on WhatsApp";

  return (
    <div className="min-h-dvh bg-[#FBF9F6] text-[#1C1B18] overflow-x-hidden pb-28 lg:pb-0">
      {/* 1. Top Gold Announcement Ribbon */}
      <div className="bg-[#1C1B18] text-[#e7d6b3] border-b border-[#CFA459]/30 px-4 py-2 text-center text-[11px] sm:text-xs font-medium tracking-wide">
        Official Direct Booking Engine · Zero middleman fees · Instant confirmation or WhatsApp quote
      </div>

      {/* 2. Boutique Header with Website Back-Link */}
      <header className="sticky top-0 z-30 bg-[#FBF9F6]/95 backdrop-blur-md border-b border-[#eae6df]">
        <div className="mx-auto max-w-6xl px-4 md:px-8 h-16 md:h-[72px] flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <BookingBrandLogo hotelName={hotelName} monogram={hotelInitial} isDefaultProperty={isDefaultProperty} />
            <span className="min-w-0">
              <span className="block font-serif text-lg md:text-xl font-semibold leading-tight text-[#1C1B18] truncate">
                {hotelName}
              </span>
              <span className="block text-[10px] font-medium uppercase tracking-[0.18em] text-[#7A5814] truncate">
                Direct Booking Engine
              </span>
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {fallbackDomainCfg.websiteUrl && (
              <a
                href={fallbackDomainCfg.websiteUrl}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#d8d1c5] bg-white px-3 py-1.5 text-xs font-medium text-[#1C1B18] hover:border-[#CFA459] transition-colors"
              >
                <ArrowLeft className="h-3.5 w-3.5 text-[#7A5814]" />
                <span className="hidden sm:inline">Main Website</span>
                <span className="sm:hidden">Website</span>
              </a>
            )}
            {phoneDisplay && (
              <a
                href={`tel:${phoneDisplay.replace(/[^+\d]/g, "")}`}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#d8d1c5] bg-white px-3 py-1.5 text-xs font-semibold text-[#1C1B18] hover:border-[#CFA459] transition-colors"
                aria-label={`Call ${hotelName}`}
              >
                <Phone className="h-3.5 w-3.5 text-[#7A5814]" />
                <span className="hidden md:inline">{phoneDisplay}</span>
                <span className="md:hidden">Call</span>
              </a>
            )}
          </div>
        </div>
      </header>

      {/* 3. Focused Booking Engine Hero Strip */}
      <section className="border-b border-[#eae6df] bg-[#1C1B18] text-[#FBF9F6] py-6 md:py-8">
        <div className="mx-auto max-w-6xl px-4 md:px-8 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#CFA459]/40 bg-white/5 px-3 py-0.5 text-[11px] font-medium text-[#e7d6b3] mb-2">
              <Star className="h-3 w-3 fill-[#CFA459] text-[#CFA459]" />
              <span>Best Direct Rate Assured</span>
            </div>
            <h1 className="font-serif text-2xl sm:text-3xl font-medium tracking-tight text-white">
              Reserve Your Stay at {hotelName}
            </h1>
          </div>
          <div className="flex flex-wrap gap-2 text-[11px] text-[#FBF9F6]/85">
            <span className="rounded-md bg-white/10 px-3 py-1.5">Instant Online Confirmation</span>
            <span className="rounded-md bg-white/10 px-3 py-1.5">Or Custom Quote on WhatsApp</span>
          </div>
        </div>
      </section>

      {/* 4. Main Booking Console */}
      <main id="booking-engine" className="mx-auto max-w-6xl px-4 md:px-8 py-6 md:py-10">
        {done ? (
          <Card className="mx-auto max-w-xl rounded-2xl border border-[#CFA459]/50 bg-white p-6 md:p-8 space-y-4 text-center shadow-lg text-[#1C1B18]">
            <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-[#0F7A53]/15 text-[#0F7A53]">
              <BadgeCheck className="h-6 w-6" />
            </span>
            <p className="font-mono text-xs font-semibold text-[#7A5814]">{done.enquiryRef}</p>
            <h2 className="font-serif text-2xl md:text-3xl font-medium">Your quote enquiry is ready</h2>
            <p className="text-sm text-[#1C1B18]/80">
              Send the pre-filled WhatsApp message and our Front Desk Reservation Team will confirm availability and share your best direct quote.
            </p>
            <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
              <Button asChild className="flex-1 min-h-[48px] bg-[#0F7A53] hover:bg-[#0c6343] text-white font-semibold">
                <a href={done.link}>
                  <MessageCircle className="h-4 w-4 mr-1.5" /> Open WhatsApp
                </a>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDone(null)}
                className="min-h-[48px] border-[#d8d1c5]"
              >
                Modify Stay
              </Button>
            </div>
          </Card>
        ) : (
          <>
            {/* Mobile Step Switcher Pills */}
            <div className="lg:hidden mb-4 grid grid-cols-3 gap-2">
              {[
                { step: 1 as const, label: "1. Stay" },
                { step: 2 as const, label: "2. Rooms" },
                { step: 3 as const, label: "3. Checkout" },
              ].map((item) => {
                const active = currentStep === item.step;
                const completed = currentStep > item.step;
                const disabled = item.step === 3 && roomsReq < 1;
                return (
                  <button
                    key={item.step}
                    type="button"
                    disabled={disabled}
                    onClick={() => setCurrentStep(item.step)}
                    className={`min-h-[40px] rounded-xl border px-2 py-1.5 text-xs font-semibold transition flex items-center justify-center gap-1 ${
                      active
                        ? "border-[#1C1B18] bg-[#1C1B18] text-[#FBF9F6]"
                        : completed
                          ? "border-[#CFA459] bg-[#fcf8f0] text-[#7A5814]"
                          : "border-[#eae6df] bg-white text-[#1C1B18]/65 disabled:opacity-45"
                    }`}
                  >
                    {completed && <Check className="h-3.5 w-3.5" />}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column: Progressive Inputs */}
              <Card className="lg:col-span-7 rounded-2xl border border-[#eae6df] bg-white p-5 md:p-7 shadow-sm space-y-6 text-[#1C1B18]">
                <fieldset disabled={busy} className="space-y-6 border-0 p-0 m-0 min-w-0">
                  <div className={currentStep === 1 ? "block" : "hidden lg:block"}>
                    <BookingStepStay
                      minDate={iso(0)}
                      checkIn={checkIn}
                      checkOut={checkOut}
                      nights={nights}
                      adults={effectiveAdults}
                      children={children}
                      earlySlot={earlySlot}
                      lateSlot={lateSlot}
                      exactArrival={exactArrival}
                      exactDeparture={exactDeparture}
                      checkInLabel={checkInLabel}
                      checkOutLabel={checkOutLabel}
                      onChangeCheckIn={(val) => {
                        setCheckIn(val);
                        if (checkOut <= val) {
                          const d = new Date(`${val}T00:00:00`);
                          d.setDate(d.getDate() + 1);
                          setCheckOut(
                            `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
                          );
                        }
                      }}
                      onChangeCheckOut={setCheckOut}
                      onChangeAdults={(nextAdults) => {
                        setAdults(nextAdults);
                        if (hasPerRoomCounts) setGuestsPerRoom({});
                      }}
                      onChangeChildren={setChildren}
                      onChangeEarlySlot={setEarlySlot}
                      onChangeLateSlot={setLateSlot}
                      onChangeExactArrival={setExactArrival}
                      onChangeExactDeparture={setExactDeparture}
                    />
                  </div>

                  {(currentStep === 2 || currentStep === 3) && (
                    <div className="lg:hidden rounded-xl border border-[#CFA459]/40 bg-[#FBF9F6] p-3 space-y-3">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <p className="font-semibold text-[#1C1B18] truncate">
                            {checkIn} → {checkOut} ({nights} {nights === 1 ? "Night" : "Nights"})
                          </p>
                          <p className="text-[#1C1B18]/70">
                            {effectiveAdults} {effectiveAdults === 1 ? "Adult" : "Adults"}
                            {children > 0 ? ` · ${children} ${children === 1 ? "Child" : "Children"}` : ""}
                            {roomsReq > 0 ? ` · ${roomsReq} ${roomsReq === 1 ? "Room" : "Rooms"}` : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setQuickEditOpen((v) => !v)}
                          className="shrink-0 rounded-lg border border-[#CFA459]/50 bg-white px-3 py-1.5 text-xs font-semibold text-[#7A5814] hover:bg-[#CFA459]/10"
                        >
                          {quickEditOpen ? "Done" : "Edit Stay"}
                        </button>
                      </div>
                      {quickEditOpen && (
                        <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-[#eae6df] text-xs">
                          <label className="space-y-1">
                            <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#7A5814]">Check-in</span>
                            <input
                              type="date"
                              min={iso(0)}
                              value={checkIn}
                              onChange={(e) => {
                                const val = e.target.value;
                                setCheckIn(val);
                                if (val && checkOut <= val) {
                                  const d = new Date(`${val}T00:00:00`);
                                  d.setDate(d.getDate() + 1);
                                  setCheckOut(
                                    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
                                  );
                                }
                              }}
                              className="h-9 w-full rounded-md border border-[#d8d1c5] bg-white px-2 text-xs text-[#1C1B18]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#7A5814]">Check-out</span>
                            <input
                              type="date"
                              min={checkIn || iso(0)}
                              value={checkOut}
                              onChange={(e) => setCheckOut(e.target.value)}
                              className="h-9 w-full rounded-md border border-[#d8d1c5] bg-white px-2 text-xs text-[#1C1B18]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#7A5814]">Adults</span>
                            <input
                              type="number"
                              inputMode="numeric"
                              min={1}
                              max={60}
                              value={quickAdultsDraft}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setQuickAdultsDraft(raw);
                                const parsed = Number.parseInt(raw, 10);
                                if (Number.isFinite(parsed) && parsed >= 1) {
                                  setAdults(Math.min(60, parsed));
                                  if (hasPerRoomCounts) setGuestsPerRoom({});
                                }
                              }}
                              onBlur={() => {
                                const n = Math.min(60, Math.max(1, Number.parseInt(quickAdultsDraft, 10) || effectiveAdults || 2));
                                setQuickAdultsDraft(String(n));
                                setAdults(n);
                                if (hasPerRoomCounts) setGuestsPerRoom({});
                              }}
                              className="h-9 w-full rounded-md border border-[#d8d1c5] bg-white px-2 text-xs text-[#1C1B18]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#7A5814]">Children</span>
                            <input
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={40}
                              value={quickChildrenDraft}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setQuickChildrenDraft(raw);
                                const parsed = Number.parseInt(raw, 10);
                                if (Number.isFinite(parsed) && parsed >= 0) {
                                  setChildren(Math.min(40, parsed));
                                }
                              }}
                              onBlur={() => {
                                const n = Math.min(40, Math.max(0, Number.parseInt(quickChildrenDraft, 10) || 0));
                                setQuickChildrenDraft(String(n));
                                setChildren(n);
                              }}
                              className="h-9 w-full rounded-md border border-[#d8d1c5] bg-white px-2 text-xs text-[#1C1B18]"
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  )}

                  <div id="rooms" className={currentStep === 2 ? "block scroll-mt-24 lg:border-t lg:border-[#eae6df] lg:pt-6" : "hidden lg:block scroll-mt-24 lg:border-t lg:border-[#eae6df] lg:pt-6"}>
                    {preselectNotice && (
                      <div className="mb-3 rounded-xl border border-[#CFA459]/40 bg-[#fcf8f0] px-3.5 py-2.5 text-xs text-[#7A5814]">
                        {preselectNotice}
                      </div>
                    )}
                    <BookingStepRooms
                      types={types}
                      counts={counts}
                      guestsPerRoom={guestsPerRoom}
                      roomsReq={roomsReq}
                      loading={loading}
                      validDates={validDates}
                      availabilityError={availabilityError}
                      selectionError={selectionError}
                      isDefaultProperty={isDefaultProperty}
                      onRetryAvailability={() => void availability.refetch()}
                      onChangeCount={(key, count) => setCounts((old) => ({ ...old, [key]: count }))}
                      onChangeGuestsPerRoom={(key, perRoom) =>
                        setGuestsPerRoom((old) => ({ ...old, [key]: perRoom }))
                      }
                    />
                  </div>

                  <div className={currentStep === 3 ? "block lg:border-t lg:border-[#eae6df] lg:pt-6" : "hidden lg:block lg:border-t lg:border-[#eae6df] lg:pt-6"}>
                    <BookingStepCheckout
                      hotelName={hotelName}
                      name={name}
                      phone={phone}
                      roomsReq={roomsReq}
                      estimate={estimate}
                      showPrice={showPrice}
                      onlinePayEnabled={onlinePayEnabled}
                      receptionWa={receptionWa}
                      enquiryRef={enquiryRef}
                      whatsappPreviewMessage={whatsappPreviewMessage}
                      busyMode={busyMode}
                      captureError={captureError}
                      error={error}
                      loading={loading}
                      onChangeName={setName}
                      onChangePhone={setPhone}
                      consentAnalytics={attribution?.consent_analytics ?? null}
                      onConsentChange={handleConsentChange}
                      promoInput={promoInput}
                      promoBusy={promoBusy}
                      promoError={promoError}
                      appliedPromo={appliedPromo}
                      publicPromos={publicPromos}
                      onChangePromoInput={setPromoInput}
                      onApplyPromo={(code) => void handleApplyPromo(code)}
                      onRemovePromo={() => {
                        setAppliedPromo(null);
                        setPromoInput("");
                        setPromoError("");
                      }}
                      onPayOnline={() => void handlePayOnline()}
                      onWhatsAppQuote={() => void handleWhatsAppQuote()}
                    />
                  </div>
                </fieldset>
              </Card>

              {/* Right Column (Desktop Sticky Summary Console) */}
              <aside className="hidden lg:block lg:col-span-5 lg:sticky lg:top-24 space-y-4">
                <Card className="rounded-2xl border border-[#CFA459]/40 bg-white p-6 shadow-md space-y-4 text-[#1C1B18]">
                  <div className="flex items-center justify-between border-b border-[#eae6df] pb-3">
                    <div>
                      <h2 className="font-serif text-xl font-medium">Stay Summary</h2>
                      <p className="text-xs text-[#1C1B18]/65">{hotelName}</p>
                    </div>
                    <span className="rounded-full bg-[#FBF9F6] border border-[#CFA459]/40 px-3 py-1 text-xs font-semibold text-[#7A5814]">
                      {nights} {nights === 1 ? "Night" : "Nights"}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#FBF9F6] border border-[#eae6df] p-3 text-xs">
                    <div>
                      <span className="block text-[10px] uppercase tracking-wider text-[#7A5814]">Check-in</span>
                      <span className="font-semibold text-[#1C1B18]">{checkIn}</span>
                      <span className="block text-[11px] text-[#1C1B18]/65">{checkInLabel}</span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase tracking-wider text-[#7A5814]">Check-out</span>
                      <span className="font-semibold text-[#1C1B18]">{checkOut}</span>
                      <span className="block text-[11px] text-[#1C1B18]/65">{checkOutLabel}</span>
                    </div>
                  </div>

                  <div className="text-xs space-y-1.5">
                    <div className="flex justify-between">
                      <span className="text-[#1C1B18]/70">Guests</span>
                      <span className="font-medium">
                        {effectiveAdults} {effectiveAdults === 1 ? "Adult" : "Adults"}{children > 0 ? `, ${children} ${children === 1 ? "Child" : "Children"}` : ""}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#1C1B18]/70">Selected Rooms</span>
                      <span className="font-medium text-right">
                        {estimate ? estimate.summary : "None selected"}
                      </span>
                    </div>
                  </div>

                  {estimate && showPrice ? (
                    <div className="rounded-xl border border-[#CFA459]/50 bg-[#fcf8f0] p-3.5 space-y-2 text-xs">
                      {appliedPromo && (
                        <div className="flex justify-between text-[#0F7A53] font-medium">
                          <span>Promo ({appliedPromo.code})</span>
                          <span className="tabular-nums">-{fmtINR(appliedPromo.discountAmount)}</span>
                        </div>
                      )}
                      <div className="flex justify-between font-semibold text-sm text-[#1C1B18]">
                        <span>Total (incl. GST)</span>
                        <span className="tabular-nums">
                          {appliedPromo ? fmtINR(appliedPromo.netTotal) : fmtINR(estimate.pricing.grandTotal)}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#7A5814]">
                        Includes {Math.round(estimate.pricing.taxRate * 100)}% GST · Ref {enquiryRef}
                      </p>
                      <div className="pt-1.5 border-t border-[#CFA459]/30 space-y-1.5">
                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            value={promoInput}
                            onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                            placeholder="Promo code"
                            aria-label="Promo code"
                            className="flex-1 min-w-0 rounded-lg border border-[#d8d1c5] bg-white px-2.5 py-1.5 text-xs font-mono uppercase text-[#1C1B18]"
                          />
                          {appliedPromo ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setAppliedPromo(null);
                                setPromoInput("");
                                setPromoError("");
                              }}
                              className="h-8 px-2.5 text-xs border-[#d8d1c5]"
                            >
                              Remove
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={promoBusy || !promoInput.trim()}
                              onClick={() => void handleApplyPromo()}
                              className="h-8 px-3 text-xs border-[#CFA459] text-[#7A5814]"
                            >
                              {promoBusy ? "…" : "Apply"}
                            </Button>
                          )}
                        </div>
                        {promoError && <p className="text-[11px] text-red-700">{promoError}</p>}
                        {appliedPromo && (
                          <p className="text-[11px] text-[#0F7A53]">{appliedPromo.label} applied!</p>
                        )}
                        {!appliedPromo && publicPromos.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {publicPromos.map((p) => (
                              <button
                                key={p.code}
                                type="button"
                                disabled={promoBusy}
                                onClick={() => void handleApplyPromo(p.code)}
                                className="inline-flex items-center gap-1 rounded-full border border-[#CFA459]/60 bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#7A5814] hover:bg-[#fcf8f0]"
                              >
                                <span className="font-mono font-semibold">{p.code}</span>
                                <span>
                                  · {p.discountType === "percent" ? `${p.discountValue}% off` : `₹${p.discountValue} off`}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <p className="rounded-xl border border-[#eae6df] bg-[#FBF9F6] p-3 text-xs text-[#1C1B18]/70">
                      Select rooms and enter your 10-digit WhatsApp mobile to reveal instant pricing.
                    </p>
                  )}

                  {onlinePayEnabled && (
                    <Button
                      type="button"
                      onClick={() => void handlePayOnline()}
                      disabled={busy || loading || !estimate || !showPrice}
                      className="w-full min-h-[48px] rounded-xl bg-[#1C1B18] hover:bg-[#312f2a] text-[#FBF9F6] text-sm font-semibold"
                    >
                      <CreditCard className="h-4 w-4 mr-2 text-[#CFA459]" />
                      {busyMode === "pay" ? "Preparing secure checkout\u2026" : "Pay Online & Confirm Instantly"}
                    </Button>
                  )}

                  {!onlinePayEnabled && (
                    <Button
                      type="button"
                      onClick={() => void handleWhatsAppQuote()}
                      disabled={busy || loading || !estimate || !receptionWa}
                      className="w-full min-h-[48px] rounded-xl bg-[#0F7A53] hover:bg-[#0c6343] text-white text-sm font-semibold"
                    >
                      <MessageCircle className="h-4 w-4 mr-2" />
                      {busyMode === "whatsapp" ? "Opening WhatsApp\u2026" : "Chat on WhatsApp for Best Price"}
                    </Button>
                  )}

                  <div className="flex items-center justify-center gap-1.5 text-[11px] text-[#1C1B18]/60">
                    <ShieldCheck className="h-3.5 w-3.5 text-[#7A5814]" />
                    <span>Zero middleman commissions · Direct hotel support</span>
                  </div>

                  {onlinePayEnabled && receptionWa && (
                    <div className="pt-1 text-center flex flex-col items-center justify-center gap-1">
                      <span className="text-xs text-[#1C1B18]/70">
                        Have questions or concerns ?
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleWhatsAppQuote()}
                        disabled={busy || loading || !estimate}
                        className="inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-[#0F7A53] hover:text-[#0a5338] underline-offset-4 hover:underline transition-colors disabled:opacity-50"
                      >
                        <WhatsAppIcon className="h-4 w-4 shrink-0 text-[#25D366]" />
                        <span>
                          {busyMode === "whatsapp"
                            ? "Opening WhatsApp\u2026"
                            : "Chat with us on WhatsApp"}
                        </span>
                      </button>
                    </div>
                  )}
                </Card>

                {fallbackDomainCfg.websiteUrl && (
                  <a
                    href={fallbackDomainCfg.websiteUrl}
                    className="flex items-center justify-between rounded-xl border border-[#eae6df] bg-white px-4 py-3 text-xs font-medium text-[#1C1B18] hover:border-[#CFA459] transition-colors"
                  >
                    <span>Explore rooms, gallery & local guide on {hotelName} website</span>
                    <ExternalLink className="h-3.5 w-3.5 text-[#7A5814] shrink-0" />
                  </a>
                )}
              </aside>
            </div>
          </>
        )}
      </main>

      {/* 5. Compact Direct Booking Assurance & FAQs (Property-Dynamic, No Duplicate Website) */}
      <WhyBookDirectSection hotelName={hotelName} />
      <BookingFaqsSection
        hotelName={hotelName}
        isDefaultProperty={isDefaultProperty}
        checkInLabel={checkInLabel}
        checkOutLabel={checkOutLabel}
      />

      {/* 6. Lean Property Footer linking back to Main Website */}
      <LuxuryFooter
        hotelName={hotelName}
        hotelInitial={hotelInitial}
        isDefaultProperty={isDefaultProperty}
        phoneDisplay={phoneDisplay}
        receptionWa={receptionWa}
        address={propertyInfo.address ?? ""}
      />

      {/* 7. Sticky Mobile Bottom Progress Dock */}
      {!done && (
        <BookingMobileDock
          step={currentStep}
          nights={nights}
          roomsReq={roomsReq}
          showPrice={showPrice}
          grandTotal={appliedPromo ? appliedPromo.netTotal : estimate?.pricing.grandTotal}
          primaryLabel={mobileDockLabel}
          primaryDisabled={busy || (currentStep === 2 && roomsReq < 1) || (currentStep === 3 && (!estimate || loading))}
          onPrimaryClick={handleMobileDockAction}
        />
      )}

      {/* 8. Website AI Sales Concierge Widget */}
      {!done && (
        <BookingConciergeWidget
          propertyId={propertyId}
          hotelName={hotelName}
          receptionWa={receptionWa}
          onlinePayEnabled={onlinePayEnabled}
          checkIn={checkIn}
          checkOut={checkOut}
          adults={effectiveAdults}
          children={children}
          guestName={name}
          guestPhone={phone}
          selections={selections}
          onUnlockPhone={(unlockedPhone, unlockedName) => {
            setPhone(unlockedPhone);
            if (unlockedName && !name.trim()) setName(unlockedName);
          }}
          onPayOnlineQuote={(quote) => {
            setCheckIn(quote.check_in);
            setCheckOut(quote.check_out);
            setAdults(quote.adults);
            setChildren(quote.children);
            const nextCounts: Record<string, number> = {};
            const nextGuests: Record<string, number> = {};
            for (const s of quote.selections) {
              if (s.rooms > 0) {
                nextCounts[s.room_type] = s.rooms;
                if (s.adults_per_room != null) {
                  nextGuests[s.room_type] = s.adults_per_room;
                }
              }
            }
            setCounts(nextCounts);
            if (Object.keys(nextGuests).length > 0) {
              setGuestsPerRoom((old) => ({ ...old, ...nextGuests }));
            }
            if (quote.early_slot !== undefined) setEarlySlot(quote.early_slot ?? null);
            if (quote.late_slot !== undefined) setLateSlot(quote.late_slot ?? null);
            if (quote.guest_name && !name.trim()) setName(quote.guest_name);
            if (quote.phone) setPhone(quote.phone);
            if (
              quote.check_in === checkIn &&
              quote.check_out === checkOut &&
              quote.phone &&
              (quote.guest_name || name.trim())
            ) {
              void handlePayOnline();
            } else {
              window.scrollTo({ top: 0, behavior: "smooth" });
            }
          }}
        />
      )}
    </div>
  );
}
