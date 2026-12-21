import { useEffect, useState } from "react";
import {
  Bath,
  BedDouble,
  Car,
  ChevronDown,
  Clock,
  HeartHandshake,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  PlayCircle,
  ShieldCheck,
  Sparkles,
  UtensilsCrossed,
  Wifi,
  Wind,
  Zap,
} from "lucide-react";
import { roomTourUrlForCategory } from "@/lib/whatsapp-pitch";

const PHOTOS = {
  heroLobby: "/og-stay-preview.jpg",
  oakRoom: "/images/hotel-excella/oak-room.jpg",
  mappleRoom: "/images/hotel-excella/mapple-room.jpg",
  staircase: "/images/hotel-excella/room-interior.jpg",
  gallery: [
    {
      src: "/images/hotel-excella/room-classic.jpg",
      alt: "Hotel Excella guest room with crisp white linens and warm lighting",
    },
    {
      src: "/images/hotel-excella/room-amenities.jpg",
      alt: "Hotel Excella room with split AC, smart TV, electric kettle and mini fridge",
    },
    {
      src: "/images/hotel-excella/room-wardrobe.jpg",
      alt: "Hotel Excella room wardrobe, tea station and full-length mirror",
    },
    {
      src: "/images/hotel-excella/bathroom-vanity.jpg",
      alt: "Hotel Excella modern dark-tile bathroom with vessel sink and glass partition",
    },
    {
      src: "/images/hotel-excella/bathroom-shower.jpg",
      alt: "Hotel Excella sanitized bathroom with glass shower enclosure and rain shower",
    },
    {
      src: "/og-stay-preview.jpg",
      alt: "Hotel Excella modern wood-and-black exterior facade in Visakhapatnam",
    },
  ],
} as const;

export const LUXURY_HERO_PHOTO = PHOTOS.heroLobby;

const AMENITIES = [
  { icon: Wifi, title: "High-Speed Free Wi-Fi", desc: "Reliable complimentary Wi-Fi across rooms, lobby, and common areas." },
  { icon: Wind, title: "Full Air Conditioning", desc: "Whisper-quiet climate control for restful sleep year-round." },
  { icon: Bath, title: "Sanitized Modern Baths", desc: "Spotless bathrooms with hot water and fresh toiletries daily." },
  { icon: Sparkles, title: "Daily Housekeeping", desc: "Crisp linens, room tidying, and meticulous daily upkeep." },
  { icon: Clock, title: "24/7 Front Desk", desc: "Round-the-clock check-in, local tips, and guest assistance." },
  { icon: HeartHandshake, title: "Couple & Family Friendly", desc: "Safe, private, welcoming stays for couples, families, and executives." },
  { icon: UtensilsCrossed, title: "Room Service & Dining", desc: "In-room dining coordination and curated local restaurant picks." },
  { icon: Car, title: "Self Parking Available", desc: "Convenient on-site parking for guests arriving by car." },
  { icon: Zap, title: "Power Backup", desc: "Uninterrupted lighting, Wi-Fi, and essential comforts 24/7." },
] as const;

const ATTRACTIONS = [
  { label: "RK Beach", time: "3 mins" },
  { label: "INS Kursura Museum", time: "4 mins" },
  { label: "Tenneti Park", time: "5 mins" },
  { label: "Kailasagiri Ropeway", time: "8 mins" },
  { label: "Rushikonda Beach", time: "15 mins" },
] as const;

export function WhyBookDirectSection({ hotelName }: { hotelName: string }) {
  const pillars = [
    {
      title: "Best Rate Guarantee",
      copy: `Skip middleman OTA commissions. Direct bookings with ${hotelName} unlock our lowest guaranteed rates and exclusive perks.`,
    },
    {
      title: "Instant WhatsApp Confirmation",
      copy: "Send your dates directly to our hospitality desk and receive your personalized quote and confirmation in minutes.",
    },
    {
      title: "Personalized Service",
      copy: "Coordinate early check-in, late check-out, extra beds, or room preferences directly with our on-site team.",
    },
  ];

  return (
    <section id="amenities" className="py-16 md:py-20 border-t border-[#eae6df] scroll-mt-20">
      <div className="mx-auto max-w-6xl px-4 md:px-8">
        <div className="text-center max-w-2xl mx-auto">
          <h2 className="font-serif text-3xl md:text-4xl font-medium tracking-tight text-[#111111]">
            Why Book Direct With Us
          </h2>
          <p className="mt-3 text-sm md:text-base text-[#111111]/70">
            Transparent direct pricing, rapid WhatsApp confirmation, and attentive hospitality — with zero booking fees.
          </p>
        </div>

        <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-8">
          {pillars.map((p) => (
            <article key={p.title} className="rounded-2xl border border-[#eae6df] bg-white p-6 md:p-7 shadow-sm">
              <h3 className="font-serif text-2xl font-medium text-[#111111]">{p.title}</h3>
              <p className="mt-3 text-sm leading-relaxed text-[#111111]/75">{p.copy}</p>
              <div className="mt-5 h-px w-8 bg-[#d4af37]" aria-hidden="true" />
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export function RoomsShowcaseSection({
  isDefaultProperty,
  onSelectScroll,
}: {
  isDefaultProperty: boolean;
  onSelectScroll: () => void;
}) {
  if (!isDefaultProperty) return null;

  const rooms = [
    {
      name: "Oak Room",
      image: PHOTOS.oakRoom,
      size: "180 sq. ft.",
      bed: "Queen Bed",
      occupancy: "Up to 2 Guests + 1 Child",
      desc: "Serene, modern comfort tailored for couples, solo travelers, and short business stays near Beach Road.",
      tags: ["AC", "Free Wi-Fi", "Smart TV", "Daily Housekeeping"],
    },
    {
      name: "Maple Room",
      image: PHOTOS.mappleRoom,
      size: "210 sq. ft.",
      bed: "King Bed",
      occupancy: "Up to 3 Adults",
      desc: "Generously proportioned King room with plush upholstery — ideal for families, corporate trips, and extended stays.",
      tags: ["King Bed", "AC", "Free Wi-Fi", "Extra Bed Option"],
    },
  ];

  return (
    <section id="rooms" className="py-16 md:py-20 border-t border-[#eae6df]">
      <div className="mx-auto max-w-6xl px-4 md:px-8">
        <div className="text-center max-w-2xl mx-auto">
          <h2 className="font-serif text-3xl md:text-4xl font-medium tracking-tight text-[#111111]">
            Signature Rooms &amp; Video Tours
          </h2>
          <p className="mt-3 text-sm md:text-base text-[#111111]/70">
            Thoughtfully furnished interiors with crisp linens, quiet AC, and warm hospitality.
          </p>
        </div>

        <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-8">
          {rooms.map((r) => (
            <article key={r.name} className="rounded-2xl border border-[#eae6df] bg-white p-4 md:p-5 shadow-sm flex flex-col">
              <div className="aspect-[4/3] w-full overflow-hidden rounded-xl bg-[#ddd8d0]">
                <img
                  src={r.image}
                  alt={r.name}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover object-[50%_62%] transition-transform duration-500 hover:scale-[1.03]"
                />
              </div>
              <div className="p-2 md:p-3 flex-1 flex flex-col">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="font-serif text-2xl md:text-3xl font-medium text-[#111111]">{r.name}</h3>
                  <span className="text-xs font-medium text-[#9e7c3e]">{r.size}</span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-[#111111]/75">{r.desc}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#f4efe4] px-2.5 py-1 text-[11px] font-medium text-[#5f4b23]">
                    <BedDouble className="h-3 w-3" /> {r.bed}
                  </span>
                  <span className="inline-flex items-center rounded-full bg-[#f4efe4] px-2.5 py-1 text-[11px] font-medium text-[#5f4b23]">
                    {r.occupancy}
                  </span>
                  {r.tags.map((tag) => (
                    <span key={tag} className="inline-flex items-center rounded-full border border-[#eae6df] px-2.5 py-1 text-[11px] text-[#111111]/75">
                      {tag}
                    </span>
                  ))}
                </div>
                <div className="mt-5 pt-4 border-t border-[#eae6df] flex flex-wrap items-center justify-between gap-3">
                  <a
                    href={roomTourUrlForCategory(r.name)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[40px] items-center gap-1.5 text-xs font-semibold text-[#9e7c3e] hover:text-[#7c5f2b]"
                  >
                    <PlayCircle className="h-4 w-4" />
                    Watch Room Tour Video
                  </a>
                  <button
                    type="button"
                    onClick={onSelectScroll}
                    className="inline-flex min-h-[40px] items-center rounded-lg bg-[#111111] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2a2a2a] transition-colors"
                  >
                    Check Availability
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export function AmenitiesGridSection({ hotelName }: { hotelName: string }) {
  return (
    <section id="amenities" className="py-16 md:py-20 border-t border-[#eae6df]">
      <div className="mx-auto max-w-6xl px-4 md:px-8">
        <div className="text-center max-w-2xl mx-auto">
          <h2 className="font-serif text-3xl md:text-4xl font-medium tracking-tight text-[#111111]">
            {hotelName} Amenities
          </h2>
          <p className="mt-3 text-sm md:text-base text-[#111111]/70">
            Everything you need for a calm, effortless stay in Visakhapatnam.
          </p>
        </div>

        <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {AMENITIES.map((a) => {
            const Icon = a.icon;
            return (
              <div key={a.title} className="rounded-2xl border border-[#eae6df] bg-white p-5 flex items-start gap-4">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#f4efe4] text-[#9e7c3e]">
                  <Icon className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="font-serif text-xl font-medium leading-snug text-[#111111]">{a.title}</h3>
                  <p className="mt-1 text-xs md:text-sm leading-relaxed text-[#111111]/70">{a.desc}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function ExploreVizagSection({ isDefaultProperty }: { isDefaultProperty: boolean }) {
  if (!isDefaultProperty) return null;

  return (
    <section id="amenities" className="py-16 md:py-20 border-t border-[#eae6df] scroll-mt-20">
      <div className="mx-auto max-w-6xl px-4 md:px-8 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
        <div className="lg:col-span-6 space-y-5">
          <h2 className="font-serif text-3xl md:text-4xl font-medium tracking-tight text-[#111111]">
            Explore Vizag Near Beach Road
          </h2>
          <p className="text-sm md:text-base leading-relaxed text-[#111111]/75">
            Set near Vishalakshi Nagar and MVP Colony, our boutique hotel puts you minutes away from Visakhapatnam&apos;s iconic coastline, parks, dining, and business hubs.
          </p>
          <div className="flex flex-wrap gap-2.5">
            {ATTRACTIONS.map((item) => (
              <div
                key={item.label}
                className="inline-flex items-center gap-2 rounded-xl border border-[#eae6df] bg-white px-3.5 py-2.5 text-xs md:text-sm font-medium text-[#111111]"
              >
                <MapPin className="h-3.5 w-3.5 text-[#c5a880]" />
                <span>{item.label}</span>
                <span className="text-[#9e7c3e] font-semibold">· {item.time}</span>
              </div>
            ))}
          </div>
          <a
            href="https://maps.google.com/?q=Hotel+Excella+Vishalakshi+Nagar+Visakhapatnam"
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold text-[#9e7c3e] underline underline-offset-4 hover:text-[#7c5f2b]"
          >
            Open directions in Google Maps
          </a>
        </div>
        <div className="lg:col-span-6">
          <div className="aspect-[4/5] max-w-md mx-auto overflow-hidden rounded-2xl bg-[#ddd8d0] border border-[#eae6df]">
            <img
              src={PHOTOS.staircase}
              alt="Hotel Excella modern room interior with AC and smart TV"
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover object-center"
            />
          </div>
        </div>
      </div>
    </section>
  );
}

export function CuratedGallerySection({ isDefaultProperty }: { isDefaultProperty: boolean }) {
  if (!isDefaultProperty) return null;

  return (
    <section id="gallery" className="py-16 md:py-20 border-t border-[#eae6df]">
      <div className="mx-auto max-w-6xl px-4 md:px-8">
        <div className="text-center max-w-2xl mx-auto mb-10">
          <h2 className="font-serif text-3xl md:text-4xl font-medium tracking-tight text-[#111111]">
            Inside Our Boutique Property
          </h2>
          <p className="mt-2 text-sm md:text-base text-[#111111]/70">
            A calm coastal sanctuary designed for restful nights and effortless mornings.
          </p>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 md:gap-5">
          {PHOTOS.gallery.map((g) => (
            <div key={g.src} className="aspect-[3/4] overflow-hidden rounded-xl bg-[#e6e1da] border border-[#eae6df]">
              <img
                src={g.src}
                alt={g.alt}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover object-center transition-transform duration-500 hover:scale-[1.03]"
              />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function BookingFaqsSection({
  hotelName,
  isDefaultProperty,
  checkInLabel,
  checkOutLabel,
}: {
  hotelName: string;
  isDefaultProperty: boolean;
  checkInLabel: string;
  checkOutLabel: string;
}) {
  const faqs = [
    ...(isDefaultProperty
      ? [
          {
            q: "Is Hotel Excella located close to the beach in Visakhapatnam?",
            a: "Yes, Hotel Excella offers quick, convenient access to Vizag Beach Road, Tenneti Park, and Kailasagiri, making it ideal for leisure, beach walks, and family trips.",
          },
        ]
      : []),
    {
      q: `How do I get the lowest room tariff for ${hotelName} Vizag?`,
      a: "Booking directly through our official WhatsApp form guarantees our best direct price with zero OTA commissions and exclusive complimentary stay perks.",
    },
    {
      q: `What are the check-in and check-out timings at ${hotelName}?`,
      a: `Standard check-in is at ${checkInLabel} and check-out is at ${checkOutLabel}. Early check-in or late check-out can be requested when submitting your WhatsApp booking details.`,
    },
    {
      q: "Are couple-friendly and family bookings accepted?",
      a: `Yes, ${hotelName} welcomes families, couples, and corporate travelers with seamless check-in and 24/7 front desk support.`,
    },
    {
      q: "Is parking and Wi-Fi available at the hotel?",
      a: "Yes, complimentary high-speed Wi-Fi is available throughout the property, and convenient on-site self parking is available for guests arriving by car.",
    },
    {
      q: "How do I confirm my direct booking?",
      a: "Choose your dates and preferred room above, tap \"Get Best Quote on WhatsApp\", and our Front Desk team will reply immediately with your discounted direct rate and confirmation.",
    },
  ];

  return (
    <section id="faqs" aria-labelledby="booking-faq-title" className="py-16 md:py-20 border-t border-[#eae6df]">
      <div className="mx-auto max-w-4xl px-4 md:px-8">
        <div className="text-center mb-10">
          <h2 id="booking-faq-title" className="font-serif text-3xl md:text-4xl font-medium tracking-tight text-[#111111]">
            {hotelName} Booking FAQs
          </h2>
          <p className="mt-2 text-sm text-[#111111]/70">
            Quick answers about location, beach access, check-in timings, and direct WhatsApp rates.
          </p>
        </div>

        <div className="space-y-3">
          {faqs.map((f, idx) => (
            <details
              key={f.q}
              open={idx === 0}
              className="group rounded-xl border border-[#eae6df] bg-white px-5 py-4 transition-colors open:border-[#c5a880]"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-serif text-lg md:text-xl font-medium text-[#111111] [&::-webkit-details-marker]:hidden">
                <span>{f.q}</span>
                <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-[#9e7c3e] transition-transform duration-200 group-open:rotate-180" />
              </summary>
              <p className="mt-3 text-sm leading-relaxed text-[#111111]/75">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export const EXCELLA_CROWN_LOGO_URL =
  "/__l5e/assets-v1/c6f54e5c-880e-4f3a-9122-9a4ecfae4619/excella-crown-final.webp";

/**
 * Mirrors HEOS's BrandHeader logo framing (auto-adjusting object-contain badge)
 * so /whatsapp-booking displays the authentic property logo instead of a placeholder monogram.
 */
export function BookingBrandLogo({
  hotelName,
  monogram,
  isDefaultProperty,
  logoUrl,
}: {
  hotelName: string;
  monogram: string;
  isDefaultProperty: boolean;
  logoUrl?: string | null;
}) {
  const candidates = [
    ...(logoUrl?.trim() ? [logoUrl.trim()] : []),
    ...(isDefaultProperty ? [EXCELLA_CROWN_LOGO_URL, "/icon-192.png"] : ["/icon-tsi-192.png"]),
  ];
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setAttempt(0);
  }, [logoUrl, isDefaultProperty]);
  const src = candidates[attempt];

  return (
    <span className="h-10 min-w-10 max-w-[120px] px-1 shrink-0 rounded-md gold-gradient flex items-center justify-center shadow-[0_0_20px_oklch(0.82_0.13_82/0.22)] overflow-hidden bg-[#111111]">
      {src ? (
        <img
          src={src}
          alt={hotelName}
          className="h-full w-auto max-w-full object-contain"
          onError={() => setAttempt((n) => n + 1)}
        />
      ) : (
        <span className="font-serif text-base font-semibold text-[#f4e4c3] tracking-tight" aria-hidden="true">
          {monogram}
        </span>
      )}
    </span>
  );
}

export function LuxuryFooter({
  hotelName,
  hotelInitial,
  isDefaultProperty,
  logoUrl,
  phoneDisplay,
  receptionWa,
  address,
}: {
  hotelName: string;
  hotelInitial: string;
  isDefaultProperty: boolean;
  logoUrl?: string | null;
  phoneDisplay: string;
  receptionWa: string;
  address: string;
}) {
  const effectiveAddress =
    address?.trim() ||
    (isDefaultProperty
      ? "386 Revenue Employees Co-operative Society Colony, Vishalakshi Nagar, Visakhapatnam, Andhra Pradesh 530043"
      : "Visakhapatnam, Andhra Pradesh");

  return (
    <footer className="bg-[#111111] text-[#f9f8f6] py-14 pb-28 md:pb-14">
      <div className="mx-auto max-w-6xl px-4 md:px-8 grid grid-cols-1 md:grid-cols-3 gap-10">
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <BookingBrandLogo
              hotelName={hotelName}
              monogram={hotelInitial}
              isDefaultProperty={isDefaultProperty}
              logoUrl={logoUrl}
            />
            <div>
              <div className="font-serif text-xl font-medium text-white leading-tight">{hotelName}</div>
              <div className="text-[10px] uppercase tracking-[0.2em] text-[#c5a880]">Visakhapatnam</div>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-white/70">{effectiveAddress}</p>
          {isDefaultProperty && (
            <a
              href="https://maps.google.com/?q=Hotel+Excella+Vishalakshi+Nagar+Visakhapatnam"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#c5a880] hover:underline"
            >
              <MapPin className="h-3.5 w-3.5" /> View on Google Maps
            </a>
          )}
        </div>

        <div>
          <h3 className="font-serif text-lg font-medium text-white mb-4">Quick Links</h3>
          <ul className="space-y-2.5 text-xs text-white/75">
            <li><a href="#booking-engine" className="hover:text-[#c5a880]">Book Direct</a></li>
            <li><a href="#rooms" className="hover:text-[#c5a880]">Rooms &amp; Tours</a></li>
            <li><a href="#amenities" className="hover:text-[#c5a880]">Why Book Direct</a></li>
            {isDefaultProperty && (
              <li><a href="https://hotelexcella.in/#gallery" target="_blank" rel="noreferrer" className="hover:text-[#c5a880]">Gallery</a></li>
            )}
            <li><a href="#faqs" className="hover:text-[#c5a880]">FAQs</a></li>
          </ul>
        </div>

        <div className="space-y-3">
          <h3 className="font-serif text-lg font-medium text-white mb-4">Contact Reception</h3>
          {phoneDisplay && (
            <a href={`tel:${phoneDisplay.replace(/[^+\d]/g, "")}`} className="flex items-center gap-2 text-xs text-white/80 hover:text-[#c5a880]">
              <Phone className="h-3.5 w-3.5 text-[#c5a880]" /> {phoneDisplay}
            </a>
          )}
          {isDefaultProperty && (
            <a href="mailto:hotelexcellavizag@gmail.com" className="flex items-center gap-2 text-xs text-white/80 hover:text-[#c5a880]">
              <Mail className="h-3.5 w-3.5 text-[#c5a880]" /> hotelexcellavizag@gmail.com
            </a>
          )}
          {receptionWa && (
            <a
              href={`https://wa.me/${receptionWa}`}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#25d366] px-4 py-2 text-xs font-semibold text-white hover:bg-[#128c7e] transition-colors"
            >
              <MessageCircle className="h-4 w-4" /> Chat on WhatsApp (24/7)
            </a>
          )}
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 md:px-8 mt-10 pt-6 border-t border-white/10 flex flex-wrap items-center justify-between gap-3 text-[11px] text-white/55">
        <span>© {new Date().getFullYear()} {hotelName}. All rights reserved.</span>
        <span>Best Direct Rate · Zero OTA Commissions</span>
      </div>
    </footer>
  );
}
