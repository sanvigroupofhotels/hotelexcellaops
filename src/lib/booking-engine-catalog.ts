import { getOccupancyConfig } from "@/lib/guest-allocation";
import { fmtINR } from "@/lib/pricing";
import { OAK_ROOM_TOUR_URL, MAPLE_ROOM_TOUR_URL } from "@/lib/whatsapp-pitch";

export interface CategoryPresentation {
  photos: string[];
  areaSqFt?: string;
  bedType: string;
  maxGuestsLabel: string;
  amenities: string[];
  tourEmbedUrl?: string;
  tourExternalUrl?: string;
}

export function toVideoEmbedUrl(url: string): string {
  const ytMatch = url.match(
    /(?:youtube\.com\/(?:shorts\/|watch\?v=|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/i,
  );
  if (ytMatch?.[1]) {
    return `https://www.youtube-nocookie.com/embed/${ytMatch[1]}?rel=0&modestbranding=1&playsinline=1`;
  }
  const gdMatch = url.match(/drive\.google\.com\/file\/d\/([^/]+)/i);
  if (gdMatch?.[1]) return `https://drive.google.com/file/d/${gdMatch[1]}/preview`;
  return url;
}

export function toGoogleDrivePreviewUrl(url: string): string {
  return toVideoEmbedUrl(url);
}

export function buildEnquiryRef(prefix?: string | null, seed?: string): string {
  const clean = (prefix || "HEX").replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 4) || "HEX";
  if (seed && /^[A-Z0-9]{4}$/i.test(seed)) {
    return `${clean}-ENQ-${seed.toUpperCase()}`;
  }
  const rnd = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, "X");
  return `${clean}-ENQ-${rnd}`;
}

export function resolveCategoryPresentation(
  categoryName: string,
  isDefaultProperty: boolean,
): CategoryPresentation {
  const occ = getOccupancyConfig(categoryName);
  const maxGuestsLabel =
    occ.maxChildren > 0
      ? `Up to ${occ.maxAdults} ${occ.maxAdults === 1 ? "Adult" : "Adults"} + ${occ.maxChildren} ${occ.maxChildren === 1 ? "Child" : "Children"}`
      : `Up to ${occ.maxAdults} ${occ.maxAdults === 1 ? "Adult" : "Adults"}`;

  if (!isDefaultProperty) {
    return {
      photos: [],
      bedType: "King / Queen Bed",
      maxGuestsLabel,
      amenities: ["Free High-Speed Wi-Fi", "Air Conditioning", "Daily Housekeeping", "24/7 Front Desk"],
    };
  }

  if (/map+le/i.test(categoryName)) {
    return {
      photos: [
        "/images/hotel-excella/mapple-room.jpg",
        "/images/hotel-excella/room-amenities.jpg",
        "/images/hotel-excella/bathroom-shower.jpg",
      ],
      areaSqFt: "210 sq. ft.",
      bedType: "King Bed",
      maxGuestsLabel,
      amenities: ["Free Wi-Fi", "Split AC", "Smart TV", "Mini Fridge", "Kettle"],
      tourEmbedUrl: toVideoEmbedUrl(MAPLE_ROOM_TOUR_URL),
      tourExternalUrl: MAPLE_ROOM_TOUR_URL,
    };
  }

  if (/oak/i.test(categoryName)) {
    return {
      photos: [
        "/images/hotel-excella/oak-room.jpg",
        "/images/hotel-excella/room-classic.jpg",
        "/images/hotel-excella/bathroom-vanity.jpg",
      ],
      areaSqFt: "180 sq. ft.",
      bedType: "Queen Bed",
      maxGuestsLabel,
      amenities: ["Free Wi-Fi", "Split AC", "Smart TV", "Tea Station", "Work Desk"],
      tourEmbedUrl: toVideoEmbedUrl(OAK_ROOM_TOUR_URL),
      tourExternalUrl: OAK_ROOM_TOUR_URL,
    };
  }

  return {
    photos: ["/images/hotel-excella/room-interior.jpg"],
    bedType: "King / Queen Bed",
    maxGuestsLabel,
    amenities: ["Free Wi-Fi", "Air Conditioning", "Smart TV", "Daily Housekeeping"],
  };
}

export function buildWhatsAppQuoteMessage(input: {
  hotelName: string;
  enquiryRef: string;
  guestName: string;
  phoneDigits: string;
  checkIn: string;
  checkOut: string;
  roomSummary: string;
  adults: number;
  children: number;
  extraAdults: number;
  grandTotal: number;
  checkInTimingLabel: string;
  checkOutTimingLabel: string;
}): string {
  const extraLine = input.extraAdults > 0 ? `\nExtra Adults: ${input.extraAdults}` : "";
  return [
    `Hi ${input.hotelName}, please send me your best direct quote.`,
    `Enquiry Ref: ${input.enquiryRef}`,
    `Name: ${input.guestName.trim() || "Guest"}`,
    `Mobile: ${input.phoneDigits}`,
    `Stay: ${input.checkIn} to ${input.checkOut}`,
    `Room: ${input.roomSummary}`,
    `Guests: ${input.adults} adults, ${input.children} children${extraLine}`,
    `Published rate: ${fmtINR(input.grandTotal)} (incl. GST)`,
    `Check-in: ${input.checkInTimingLabel}`,
    `Check-out: ${input.checkOutTimingLabel}`,
    `Please share your best discounted price.`,
  ].join("\n");
}

export function buildBookingEngineRedirectSearch(search: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["property", "check_in", "check_out", "guests", "adults", "children", "room", "room_type"]) {
    const val = search[key];
    if (typeof val === "string" && val.trim()) {
      out[key === "room_type" ? "room" : key] = val.trim();
    } else if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = String(val);
    }
  }
  return out;
}
