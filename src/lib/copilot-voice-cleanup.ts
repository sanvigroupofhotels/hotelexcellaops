/**
 * Sanitizes and auto-adjusts voice speech-to-text transcriptions.
 * Removes repeated duplicate words, stutter, verbal fillers, and cleans spacing.
 */
export function cleanVoiceTranscript(text: string): string {
  if (!text) return "";

  let cleaned = text.trim();

  // 1. Remove common speech verbal fillers (standalone "uh", "um", "ah", "err", "er", "hmm")
  cleaned = cleaned.replace(/\b(uh|um|ah|err|er|hmm)\b/gi, "");

  // 2. Collapse excess whitespace before phrase deduplication
  cleaned = cleaned.replace(/\s{2,}/g, " ").trim();

  // 3. Normalize repeated duplicate words (e.g. "room room 204" -> "room 204", "for for for" -> "for")
  for (let pass = 0; pass < 3; pass++) {
    cleaned = cleaned.replace(/\b([a-zA-Z0-9\u0C00-\u0C7F\u0900-\u097F]+)(\s+\1)+\b/gi, "$1");
  }

  // 4. Normalize repeated 2-word phrases (e.g. "Mohan Rao Mohan Rao" -> "Mohan Rao")
  cleaned = cleaned.replace(
    /\b([a-zA-Z0-9\u0C00-\u0C7F\u0900-\u097F]+\s+[a-zA-Z0-9\u0C00-\u0C7F\u0900-\u097F]+)(\s+\1)+\b/gi,
    "$1",
  );

  // 5. Normalize common Indian hotel speech acronyms
  cleaned = cleaned.replace(/\bnon[\s-]*a\s*\.?\s*c\b/gi, "Non-AC");
  cleaned = cleaned.replace(/\b(a\s*\.?\s*c|air\s*conditioner)\b/gi, "AC");

  // 6. Clean excess whitespace and trim
  cleaned = cleaned.replace(/\s{2,}/g, " ").trim();

  // 7. Capitalize first letter
  if (cleaned.length > 0) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }

  return cleaned;
}
