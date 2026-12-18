export interface RoomGuideNotes {
  wifi_ssid: string;
  wifi_password: string;
  tv_instructions: string;
  ac_notes: string;
  hot_water: string;
  checkout_note: string;
  custom_notes: string;
}

export const EMPTY_ROOM_GUIDE: RoomGuideNotes = {
  wifi_ssid: "",
  wifi_password: "",
  tv_instructions: "",
  ac_notes: "",
  hot_water: "",
  checkout_note: "",
  custom_notes: "",
};

export function parseRoomGuideNotes(raw: unknown): RoomGuideNotes {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const str = (k: keyof RoomGuideNotes) => (typeof obj[k] === "string" ? (obj[k] as string).trim() : "");
  return {
    wifi_ssid: str("wifi_ssid"),
    wifi_password: str("wifi_password"),
    tv_instructions: str("tv_instructions"),
    ac_notes: str("ac_notes"),
    hot_water: str("hot_water"),
    checkout_note: str("checkout_note"),
    custom_notes: str("custom_notes"),
  };
}

export type GuestServiceTarget = "hk_restock" | "hk_cleaning" | "complaint";

export interface GuestServiceCatalogItem {
  key: string;
  label: string;
  description: string;
  target: GuestServiceTarget;
  category: string;
  slaMinutes: number;
  department: "Housekeeping" | "Maintenance" | "Front Desk";
}

export const GUEST_SERVICE_CATALOG: readonly GuestServiceCatalogItem[] = [
  {
    key: "water_bottles",
    label: "Extra Water Bottles",
    description: "2 complimentary mineral water bottles",
    target: "hk_restock",
    category: "Amenity",
    slaMinutes: 15,
    department: "Housekeeping",
  },
  {
    key: "extra_towels",
    label: "Extra Towels",
    description: "Fresh bath & hand towels",
    target: "hk_restock",
    category: "Linen",
    slaMinutes: 15,
    department: "Housekeeping",
  },
  {
    key: "dental_kit",
    label: "Dental / Toiletries Kit",
    description: "Toothbrush, paste & soap kit",
    target: "hk_restock",
    category: "Amenity",
    slaMinutes: 15,
    department: "Housekeeping",
  },
  {
    key: "room_cleaning",
    label: "Room Cleaning",
    description: "Refresh room & linen service",
    target: "hk_cleaning",
    category: "Cleaning",
    slaMinutes: 30,
    department: "Housekeeping",
  },
  {
    key: "bellboy_luggage",
    label: "Bellboy / Luggage Assistance",
    description: "Help carrying bags to or from your room",
    target: "hk_restock",
    category: "Bellboy",
    slaMinutes: 15,
    department: "Housekeeping",
  },
  {
    key: "laundry_collection",
    label: "Laundry / Ironing Collection",
    description: "Pick up clothes for washing or pressing",
    target: "hk_restock",
    category: "Laundry",
    slaMinutes: 30,
    department: "Housekeeping",
  },
  {
    key: "ac_issue",
    label: "AC / Cooling Issue",
    description: "Air conditioning check or adjustment",
    target: "complaint",
    category: "AC / Heating",
    slaMinutes: 45,
    department: "Maintenance",
  },
  {
    key: "tv_wifi",
    label: "TV / Wi-Fi Help",
    description: "Connectivity or TV remote assistance",
    target: "complaint",
    category: "WiFi / TV",
    slaMinutes: 30,
    department: "Maintenance",
  },
  {
    key: "plumbing_geyser",
    label: "Hot Water / Plumbing",
    description: "Geyser, tap, or bathroom plumbing",
    target: "complaint",
    category: "Plumbing",
    slaMinutes: 45,
    department: "Maintenance",
  },
  {
    key: "electrical",
    label: "Electrical / Lights",
    description: "Switches, sockets, or lighting",
    target: "complaint",
    category: "Electrical",
    slaMinutes: 45,
    department: "Maintenance",
  },
  {
    key: "service_recovery",
    label: "In-Room Service Recovery",
    description: "Urgent front-desk follow-up",
    target: "complaint",
    category: "Service Recovery",
    slaMinutes: 15,
    department: "Front Desk",
  },
  {
    key: "ready_to_checkout",
    label: "Ready to Check Out",
    description: "Notify front desk & housekeeping for room inspection and folio",
    target: "complaint",
    category: "Checkout",
    slaMinutes: 15,
    department: "Front Desk",
  },
  {
    key: "late_checkout_request",
    label: "Late Check-out Request",
    description: "Request extended stay past standard checkout time",
    target: "complaint",
    category: "Late Check-out",
    slaMinutes: 15,
    department: "Front Desk",
  },
];

export function getGuestServiceItem(key: string): GuestServiceCatalogItem | null {
  return GUEST_SERVICE_CATALOG.find((item) => item.key === key) ?? null;
}

export function computeSlaDueAt(slaMinutes: number, now: Date = new Date()): string {
  const mins = Math.max(1, Math.round(slaMinutes));
  return new Date(now.getTime() + mins * 60_000).toISOString();
}

export function formatSlaCountdown(
  slaDueAt: string | null | undefined,
  now: Date = new Date(),
): { label: string; tone: "ok" | "warn" | "breached" } | null {
  if (!slaDueAt) return null;
  const dueMs = new Date(slaDueAt).getTime();
  if (Number.isNaN(dueMs)) return null;
  const diffMins = Math.round((dueMs - now.getTime()) / 60_000);
  if (diffMins < 0) {
    return { label: `Breached ${Math.abs(diffMins)}m ago`, tone: "breached" };
  }
  if (diffMins <= 5) {
    return { label: `${diffMins}m left`, tone: "warn" };
  }
  return { label: `${diffMins}m left`, tone: "ok" };
}
