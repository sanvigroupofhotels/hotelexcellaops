export const FABHOTELS_ID_MISMATCH_MESSAGE = "ID should be on the name of the guest.";
export const FABHOTELS_ID_UNREADABLE_MESSAGE =
  "Could not clearly read the guest name on the ID card. Please re-upload a clearer photo of the front of the ID.";

const HONORIFICS = new Set([
  "mr",
  "mrs",
  "ms",
  "miss",
  "dr",
  "shri",
  "sri",
  "smt",
  "kumari",
  "late",
  "prof",
]);

export type GuestIdMatchReason = "exact" | "partial" | "fuzzy" | "mismatch" | "unreadable";

export interface GuestIdNameMatchResult {
  matched: boolean;
  reason: GuestIdMatchReason;
  score: number;
  normalizedBooking: string;
  normalizedExtracted: string;
}

export function normalizeNameTokens(raw: string | null | undefined): string[] {
  const cleaned = String(raw ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];

  const tokens = cleaned.split(" ").filter((t) => t && !HONORIFICS.has(t));
  const meaningful = tokens.filter((t) => t.length >= 2);
  return meaningful.length > 0 ? meaningful : tokens;
}

function phoneticKey(token: string): string {
  return token
    .replace(/ph/g, "f")
    .replace(/sh/g, "s")
    .replace(/v/g, "w")
    .replace(/aa/g, "a")
    .replace(/ee/g, "i")
    .replace(/oo/g, "u")
    .replace(/(.)\1+/g, "$1");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function tokenFuzzyMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen < 4) return false;
  if (maxLen - minLen > 2) return false;

  const dist = levenshtein(a, b);
  if (minLen <= 6) {
    if (dist <= 1) return true;
    return phoneticKey(a) === phoneticKey(b) && dist <= 2;
  }
  if (dist <= 2) return true;
  return phoneticKey(a) === phoneticKey(b) && dist <= 3;
}

export function matchGuestIdName(
  bookingGuestName: string,
  extractedIdName: string | null | undefined,
  opts?: { readable?: boolean; isIdDocument?: boolean },
): GuestIdNameMatchResult {
  const bTokens = normalizeNameTokens(bookingGuestName);
  const eTokens = normalizeNameTokens(extractedIdName);
  const normalizedBooking = bTokens.join(" ");
  const normalizedExtracted = eTokens.join(" ");

  if (opts?.readable === false || opts?.isIdDocument === false || eTokens.length === 0) {
    return {
      matched: false,
      reason: "unreadable",
      score: 0,
      normalizedBooking,
      normalizedExtracted,
    };
  }

  if (bTokens.length === 0) {
    return {
      matched: false,
      reason: "mismatch",
      score: 0,
      normalizedBooking,
      normalizedExtracted,
    };
  }

  if (normalizedBooking === normalizedExtracted) {
    return {
      matched: true,
      reason: "exact",
      score: 1,
      normalizedBooking,
      normalizedExtracted,
    };
  }

  const shorter = bTokens.length <= eTokens.length ? bTokens : eTokens;
  const longer = bTokens.length <= eTokens.length ? eTokens : bTokens;
  const hasMeaningfulShorterToken = shorter.some((t) => t.length >= 3);

  if (hasMeaningfulShorterToken) {
    const exactSubset = shorter.every((st) => longer.includes(st));
    if (exactSubset) {
      return {
        matched: true,
        reason: "partial",
        score: 0.9,
        normalizedBooking,
        normalizedExtracted,
      };
    }

    const fuzzySubset = shorter.every((st) => longer.some((lt) => tokenFuzzyMatch(st, lt)));
    if (fuzzySubset) {
      return {
        matched: true,
        reason: "fuzzy",
        score: 0.82,
        normalizedBooking,
        normalizedExtracted,
      };
    }
  }

  // Handle concatenated vs spaced forms like "Sai Kumar" vs "SaiKumar"
  const bCompact = bTokens.join("");
  const eCompact = eTokens.join("");
  if (tokenFuzzyMatch(bCompact, eCompact)) {
    return {
      matched: true,
      reason: "fuzzy",
      score: 0.8,
      normalizedBooking,
      normalizedExtracted,
    };
  }

  return {
    matched: false,
    reason: "mismatch",
    score: 0,
    normalizedBooking,
    normalizedExtracted,
  };
}
