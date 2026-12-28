import {
  DEFAULT_PROPERTY_ID,
  getPropertyDomainConfig,
  normalizePropertyId,
} from "@/lib/property-domain";

export type ReviewLanguage = "en" | "hi" | "te";

export interface ReviewHighlightOption {
  id: string;
  label: string;
  enPhrase: string;
  hiPhrase: string;
  tePhrase: string;
}

export const REVIEW_HIGHLIGHT_OPTIONS: readonly ReviewHighlightOption[] = [
  {
    id: "clean_rooms",
    label: "Spotless Rooms",
    enPhrase: "the rooms were spotless and well-maintained",
    hiPhrase: "कमरे बहुत साफ और सुव्यवस्थित थे",
    tePhrase: "గదులు చాలా శుభ్రంగా మరియు చక్కగా ఉన్నాయి",
  },
  {
    id: "courteous_staff",
    label: "Courteous Staff",
    enPhrase: "the staff was warm, polite, and always ready to help",
    hiPhrase: "स्टाफ का व्यवहार बहुत विनम्र और मददगार था",
    tePhrase: "సిబ్బంది చాలా మర్యాదగా మరియు సహాయకారిగా ఉన్నారు",
  },
  {
    id: "great_food",
    label: "Great Food",
    enPhrase: "the food and breakfast were delicious",
    hiPhrase: "खाना और नाश्ता बहुत स्वादिष्ट था",
    tePhrase: "భోజనం మరియు అల్పాహారం చాలా రుచిగా ఉన్నాయి",
  },
  {
    id: "smooth_checkin",
    label: "Smooth Check-In",
    enPhrase: "check-in and check-out were quick and hassle-free",
    hiPhrase: "चेक-इन और चेक-आउट प्रक्रिया बहुत आसान और तेज़ थी",
    tePhrase: "చెక్-ఇన్ మరియు చెక్-అవుట్ చాలా త్వరగా మరియు సులభంగా జరిగాయి",
  },
  {
    id: "peaceful_stay",
    label: "Peaceful Stay",
    enPhrase: "the atmosphere was calm, comfortable, and relaxing",
    hiPhrase: "यहाँ का माहौल बहुत शांत और आरामदायक था",
    tePhrase: "వాతావరణం చాలా ప్రశాంతంగా మరియు సౌకర్యవంతంగా ఉంది",
  },
  {
    id: "great_value",
    label: "Great Value",
    enPhrase: "it offered wonderful value for the price",
    hiPhrase: "कीमत के हिसाब से यह एक बेहतरीन अनुभव था",
    tePhrase: "ధరకు తగినట్లుగా అద్భుతమైన సౌకర్యాలు లభించాయి",
  },
] as const;

export const REVIEW_LANGUAGE_OPTIONS: ReadonlyArray<{ id: ReviewLanguage; label: string }> = [
  { id: "en", label: "English" },
  { id: "hi", label: "हिन्दी" },
  { id: "te", label: "తెలుగు" },
];

export const DEFAULT_EXCELLA_GOOGLE_REVIEW_URL =
  "https://search.google.com/local/writereview?placeid=ChIJH-C8eTZbOToRDi7ckoJipcQ";

/**
 * Resolves the property-scoped Google Review URL without ever leaking Hotel Excella's
 * Place ID onto secondary properties (e.g. hotel-the-sunrise-inn).
 */
export function resolvePropertyGoogleReviewUrl(
  propertyId: string,
  configuredValue: unknown,
): string | null {
  const pid = normalizePropertyId(propertyId);
  const raw =
    typeof configuredValue === "string"
      ? configuredValue.trim()
      : configuredValue && typeof configuredValue === "object" && typeof (configuredValue as any).url === "string"
        ? String((configuredValue as any).url).trim()
        : "";
  if (raw && /^https?:\/\//i.test(raw)) {
    return raw;
  }
  return pid === DEFAULT_PROPERTY_ID ? DEFAULT_EXCELLA_GOOGLE_REVIEW_URL : null;
}

export function buildPropertyReviewTagUrl(
  propertyId: string,
  opts?: { source?: "nfc" | "qr"; room?: string | null },
): string {
  const pid = normalizePropertyId(propertyId);
  const cfg = getPropertyDomainConfig(pid);
  const params = new URLSearchParams({ property: pid });
  if (opts?.source) params.set("source", opts.source);
  if (opts?.room?.trim()) params.set("room", opts.room.trim());
  return `${cfg.guestPortalOrigin}/review?${params.toString()}`;
}

function joinNaturalList(items: string[], conj: string): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} ${conj} ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, ${conj} ${items[items.length - 1]}`;
}

/**
 * Deterministic, varied template fallback when LOVABLE_API_KEY is absent,
 * rate-limited, or the AI Gateway fails. Never fabricates unrequested claims.
 */
export function buildFallbackReviewDraft(params: {
  propertyName: string;
  stars: number;
  highlights: string[];
  language: ReviewLanguage;
  staffShoutout?: string | null;
  variationSeed?: number;
}): string {
  const hotel = params.propertyName.trim() || "the hotel";
  const selected = REVIEW_HIGHLIGHT_OPTIONS.filter((h) => params.highlights.includes(h.id));
  const shoutout = (params.staffShoutout ?? "").trim();
  const variant = Math.abs(params.variationSeed ?? 0) % 3;

  if (params.language === "hi") {
    const phrases = selected.map((s) => s.hiPhrase);
    const body =
      phrases.length > 0
        ? `${joinNaturalList(phrases, "और")}।`
        : "यहाँ की सेवा और स्वच्छता बहुत अच्छी रही।";
    const staffLine = shoutout ? ` विशेष रूप से ${shoutout} के सहयोग के लिए धन्यवाद।` : "";
    const closings = [
      "दोबारा यहाँ रुकना जरूर पसंद करेंगे।",
      "आरामदायक प्रवास के लिए एक बेहतरीन विकल्प।",
      "सभी यात्रियों को इसकी सिफारिश करता हूँ।",
    ];
    return `${hotel} में हमारा अनुभव बहुत अच्छा रहा। ${body}${staffLine} ${closings[variant]}`.trim();
  }

  if (params.language === "te") {
    const phrases = selected.map((s) => s.tePhrase);
    const body =
      phrases.length > 0
        ? `${joinNaturalList(phrases, "మరియు")}.`
        : "ఇక్కడి సేవ మరియు పరిశుభ్రత చాలా బాగున్నాయి.";
    const staffLine = shoutout ? ` ముఖ్యంగా ${shoutout} గారి సహకారానికి ధన్యవాదాలు.` : "";
    const closings = [
      "మళ్ళీ తప్పకుండా ఇక్కడే బస చేస్తాము.",
      "సౌకర్యవంతమైన బస కోసం చాలా మంచి ఎంపిక.",
      "కుటుంబం మరియు స్నేహితులకు తప్పక సిఫార్సు చేస్తాను.",
    ];
    return `${hotel} లో మా బస చాలా బాగుంది. ${body}${staffLine} ${closings[variant]}`.trim();
  }

  const phrases = selected.map((s) => s.enPhrase);
  const openers = [
    `Had a wonderful stay at ${hotel}.`,
    `Really enjoyed our time at ${hotel}.`,
    `A very pleasant and comfortable stay at ${hotel}.`,
  ];
  const detailLine =
    phrases.length > 0
      ? `Especially appreciated that ${joinNaturalList(phrases, "and")}.`
      : "The overall hospitality and comfort stood out throughout our visit.";
  const staffLine = shoutout ? ` Special thanks to ${shoutout} for making the stay extra welcoming.` : "";
  const closings = [
    "Would gladly stay here again!",
    "Highly recommended for anyone visiting the area.",
    "Looking forward to our next visit.",
  ];
  return `${openers[variant]} ${detailLine}${staffLine} ${closings[variant]}`.trim();
}
