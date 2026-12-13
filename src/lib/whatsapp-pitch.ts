import {
  DEFAULT_PROPERTY_ID,
  getPropertyDisplayName,
  getPublicBookingUrl,
} from "@/lib/property-domain";

/** Front-desk WhatsApp welcome pitch — greeting depends on the signed-in login and active property. */
export const WHATSAPP_BOOKING_URL = "https://book.hotelexcella.in/whatsapp-booking";
export const RECEPTION_WA = "919985908131";
export const OAK_ROOM_TOUR_URL =
  "https://drive.google.com/file/d/1tTYxsBzShp8-a2RzuBhp-_MX7L90VDwf/view?usp=drivesdk";
export const MAPLE_ROOM_TOUR_URL =
  "https://drive.google.com/file/d/18KMWmFBZO2KnUArLgPYTsn0WICHBPi1h/view?usp=drivesdk";

export function roomTourUrlForCategory(categoryName: string): string {
  return /map+le/i.test(categoryName) ? MAPLE_ROOM_TOUR_URL : OAK_ROOM_TOUR_URL;
}

export function pitchGreeting(
  emailOrUsername: string | null | undefined,
  propertyName = "Hotel Excella",
): string {
  const u = (emailOrUsername ?? "").toLowerCase().trim();
  if (u.includes("shobhan") || u.includes("shoban")) return `I am Shobhan, Owner ${propertyName}, Vizag`;
  if (u.includes("killamsetti.kumar")) return `I am Dileep, Owner ${propertyName}, Vizag`;
  return `I am Manager, ${propertyName}, Vizag`;
}

export function buildPitch(
  emailOrUsername: string | null | undefined,
  opts?: { propertyId?: string | null; propertyName?: string | null; phone?: string | null },
): string {
  const propertyId = opts?.propertyId || DEFAULT_PROPERTY_ID;
  const propertyName = opts?.propertyName?.trim() || getPropertyDisplayName(propertyId);
  const bookingUrl = getPublicBookingUrl(propertyId);
  const phoneLine = opts?.phone?.trim() ? `\n*Front Desk:* ${opts.phone.trim()}` : "";

  if (propertyId !== DEFAULT_PROPERTY_ID) {
    return `${pitchGreeting(emailOrUsername, propertyName)}

*Book directly (best price):*
${bookingUrl}${phoneLine}

*Benefits:*
- Best Direct Rate Guaranteed (zero OTA commission)
- Comfortable AC Rooms & Modern Amenities
- Free High Speed Wifi
- 24*7 Front office Support
- Daily Housekeeping`;
  }

  return `${pitchGreeting(emailOrUsername, propertyName)}

*Book directly (best price):*
${bookingUrl}

*Hotel website:*
HotelExcella.in

*Hotel location:*
https://maps.app.goo.gl/kkWfTf4Hj6AjwRnL6

*Room photos:*
https://drive.google.com/drive/folders/1K-yBziTV9Z33aTyYqtt6x3VNVybSlH44

*Oak room Tour:*
https://drive.google.com/file/d/1tTYxsBzShp8-a2RzuBhp-_MX7L90VDwf/view?usp=drivesdk

*Maple room Tour:*
https://drive.google.com/file/d/18KMWmFBZO2KnUArLgPYTsn0WICHBPi1h/view?usp=drivesdk

*Benefits:*
- Hotel Excella is 200 mts walkable to the beach
- 500 mts to Jodugullapalem beach
- 700 mts to Tenneti Park
- 1 KM to Kailasagiri Ropeway Base Station
- 700 mts to Bangladeshi Ship Viewpoint
- Free High Speed Wifi
- 24*7 Front office Support
- Daily Housekeeping`;
}

export function waLink(phone: string, text: string): string {
  let d = phone.replace(/\D/g, "");
  if (d.length === 10) d = "91" + d;
  return `https://wa.me/${d}?text=${encodeURIComponent(text)}`;
}
