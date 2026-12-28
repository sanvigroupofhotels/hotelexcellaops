import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
  Star,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  buildFallbackReviewDraft,
  REVIEW_HIGHLIGHT_OPTIONS,
  REVIEW_LANGUAGE_OPTIONS,
  type ReviewLanguage,
} from "@/lib/review-assistant-core";
import { generateReviewDraftFn } from "@/lib/review-assistant.functions";

function getClientBucketKey(): string {
  if (typeof window === "undefined") return "ssr";
  try {
    const key = "heos_review_client_id";
    let id = window.localStorage.getItem(key);
    if (!id) {
      id = Math.random().toString(36).slice(2, 12);
      window.localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return "browser";
  }
}

const STAR_LABELS: Record<number, string> = {
  1: "Very poor",
  2: "Could be better",
  3: "Just okay",
  4: "Great stay",
  5: "Amazing stay!",
};

export interface PrivateFeedbackSubmission {
  stars: number;
  feedbackText: string;
  roomNumber?: string;
  guestName?: string;
  phone?: string;
  highlights: string[];
}

export function AssistedReviewWriter({
  propertyId,
  propertyName,
  googleReviewUrl,
  stars,
  defaultRoomNumber = "",
  showRoomNumberInput = false,
  submittedPrivate = false,
  submittingPrivate = false,
  onSubmitPrivateFeedback,
}: {
  propertyId: string;
  propertyName: string;
  googleReviewUrl: string | null;
  stars: number;
  defaultRoomNumber?: string;
  showRoomNumberInput?: boolean;
  submittedPrivate?: boolean;
  submittingPrivate?: boolean;
  onSubmitPrivateFeedback: (payload: PrivateFeedbackSubmission) => Promise<void>;
}) {
  const generateDraft = useServerFn(generateReviewDraftFn);
  const [selectedHighlights, setSelectedHighlights] = useState<string[]>([]);
  const [language, setLanguage] = useState<ReviewLanguage>("en");
  const [staffShoutout, setStaffShoutout] = useState("");
  const [variationSeed, setVariationSeed] = useState(0);
  const [draft, setDraft] = useState("");
  const [hasCustomTypedText, setHasCustomTypedText] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [draftPulse, setDraftPulse] = useState(false);

  // Private recovery form state (1–3 stars)
  const [feedbackText, setFeedbackText] = useState("");
  const [roomNumber, setRoomNumber] = useState(defaultRoomNumber);
  const [guestName, setGuestName] = useState("");
  const [phone, setPhone] = useState("");

  useEffect(() => {
    if (defaultRoomNumber && !roomNumber) setRoomNumber(defaultRoomNumber);
  }, [defaultRoomNumber, roomNumber]);

  const triggerDraftPulse = () => {
    if (typeof window === "undefined") return;
    setDraftPulse(true);
    window.setTimeout(() => setDraftPulse(false), 650);
  };

  const syncDraftFromCustomize = (
    nextHighlights: string[],
    nextLang: ReviewLanguage,
    nextShoutout: string,
  ) => {
    if (hasCustomTypedText || stars < 4) return;
    if (nextHighlights.length === 0 && !nextShoutout.trim()) {
      setDraft("");
      return;
    }
    setDraft(
      buildFallbackReviewDraft({
        propertyName,
        stars,
        highlights: nextHighlights,
        language: nextLang,
        staffShoutout: nextShoutout,
        variationSeed,
      }),
    );
    triggerDraftPulse();
  };

  const toggleHighlight = (id: string) => {
    const next = selectedHighlights.includes(id)
      ? selectedHighlights.filter((item) => item !== id)
      : [...selectedHighlights, id];
    setSelectedHighlights(next);
    syncDraftFromCustomize(next, language, staffShoutout);
  };

  const handleGenerateAiDraft = async (nextSeed?: number) => {
    if (generating) return;
    const seed = nextSeed ?? variationSeed + 1;
    const currentText = draft.trim();
    setVariationSeed(seed);
    setGenerating(true);
    try {
      const res = await generateDraft({
        data: {
          propertyId,
          stars,
          highlights: selectedHighlights,
          language,
          staffShoutout: staffShoutout.trim() || null,
          existingText: currentText || null,
          clientKey: getClientBucketKey(),
          variationSeed: seed,
        },
      });
      if (res?.preservedUserText) {
        toast.info("Kept your review text as written — feel free to edit or post.");
      } else if (res?.draft) {
        setDraft(res.draft);
        triggerDraftPulse();
        if (res?.rateLimited) {
          toast.info("Using quick template draft — feel free to edit before posting.");
        }
      }
    } catch {
      if (!currentText) {
        setDraft(
          buildFallbackReviewDraft({
            propertyName,
            stars,
            highlights: selectedHighlights,
            language,
            staffShoutout,
            variationSeed: seed,
          }),
        );
        triggerDraftPulse();
      } else {
        toast.error("Could not reach AI right now — your written review is untouched.");
      }
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyAndOpenGoogle = async () => {
    const clean = draft.trim();
    if (clean && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(clean);
        setCopied(true);
        toast.success("Review copied! Paste it into Google Reviews.");
        window.setTimeout(() => setCopied(false), 3000);
      } catch {
        toast.info("Opening Google Reviews — you can copy your draft from the box above.");
      }
    }
    if (googleReviewUrl && typeof window !== "undefined") {
      window.open(googleReviewUrl, "_blank", "noopener,noreferrer");
    }
  };

  const handlePrivateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = feedbackText.trim();
    if (!clean || submittingPrivate) return;
    await onSubmitPrivateFeedback({
      stars,
      feedbackText: clean,
      roomNumber: roomNumber.trim() || undefined,
      guestName: guestName.trim() || undefined,
      phone: phone.trim() || undefined,
      highlights: selectedHighlights,
    });
    setFeedbackText("");
  };

  if (stars >= 4) {
    return (
      <div className="pt-4 border-t border-border/60 space-y-4">
        {/* 1. Draft First — visible immediately above the fold */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="review-draft-textarea"
              className="text-sm font-semibold text-foreground flex items-center gap-1.5"
            >
              <Sparkles className="h-4 w-4 text-gold shrink-0" />
              Your review draft
            </label>
            <button
              type="button"
              onClick={() => void handleGenerateAiDraft()}
              disabled={generating}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1 rounded-md text-sm font-medium text-gold hover:bg-gold-soft/20 disabled:opacity-60 transition-colors"
            >
              {generating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              {generating ? "Drafting..." : draft.trim() ? "Polish with AI" : "Draft with AI"}
            </button>
          </div>
          <Textarea
            id="review-draft-textarea"
            rows={4}
            value={draft}
            onChange={(e) => {
              const val = e.target.value;
              setDraft(val);
              setHasCustomTypedText(val.trim().length > 0);
            }}
            placeholder="Write your review here, or tap highlights below to build one automatically..."
            className={cn(
              "min-h-[112px] text-base sm:text-sm bg-background/90 leading-relaxed transition-all duration-300",
              draftPulse && "ring-2 ring-gold/60 border-gold",
            )}
          />
        </div>

        {/* 2. Primary CTA right below draft */}
        {googleReviewUrl ? (
          <Button
            type="button"
            onClick={() => void handleCopyAndOpenGoogle()}
            className="w-full min-h-12 h-auto py-2.5 px-3 sm:px-4 gap-1.5 sm:gap-2 text-[13px] sm:text-base min-w-0 text-center whitespace-normal leading-tight gold-gradient text-charcoal font-semibold shadow-sm"
          >
            {copied ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <Copy className="h-4 w-4 shrink-0" />
            )}
            <span>Copy Draft &amp; Open Google Reviews</span>
            <ExternalLink className="h-4 w-4 shrink-0" />
          </Button>
        ) : (
          <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/20 px-3.5 py-3 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-gold mt-0.5" />
            <span>
              Thank you for the {stars}-star rating! Google Review link is not configured for{" "}
              <strong className="text-foreground">{propertyName}</strong> yet — our team truly appreciates your kind words.
            </span>
          </div>
        )}

        {/* 3. Customize below */}
        <div className="pt-3 border-t border-border/50 space-y-3.5">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-foreground">Customize your review</p>
            <p className="text-xs sm:text-sm text-muted-foreground">
              Tap highlights below to generate a draft instantly, or type your own review above and tap &ldquo;Polish with AI&rdquo;.
            </p>
          </div>

          <div
            className="grid grid-cols-3 gap-1.5 rounded-lg bg-muted/30 p-1 border border-border/60"
            role="group"
            aria-label="Review language"
          >
            {REVIEW_LANGUAGE_OPTIONS.map((lang) => (
              <button
                key={lang.id}
                type="button"
                onClick={() => {
                  setLanguage(lang.id);
                  syncDraftFromCustomize(selectedHighlights, lang.id, staffShoutout);
                }}
                className={cn(
                  "min-h-[40px] px-2 rounded-md text-sm font-medium border transition-colors",
                  language === lang.id
                    ? "border-gold bg-gold-soft text-gold shadow-sm"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {lang.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            {REVIEW_HIGHLIGHT_OPTIONS.map((chip) => {
              const active = selectedHighlights.includes(chip.id);
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => toggleHighlight(chip.id)}
                  className={cn(
                    "min-h-[40px] px-3.5 py-2 rounded-full text-xs sm:text-sm font-medium border transition-colors",
                    active
                      ? "border-gold bg-gold text-charcoal"
                      : "border-border bg-background/70 text-foreground hover:border-gold/50",
                  )}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="staff-shoutout-input"
              className="block text-sm font-medium text-foreground"
            >
              Staff shoutout <span className="text-muted-foreground font-normal">(optional)</span>
            </label>
            <Input
              id="staff-shoutout-input"
              value={staffShoutout}
              onChange={(e) => {
                const nextShoutout = e.target.value;
                setStaffShoutout(nextShoutout);
                syncDraftFromCustomize(selectedHighlights, language, nextShoutout);
              }}
              placeholder="e.g., Ramesh at Reception"
              className="h-11 text-base sm:text-sm bg-background/80"
              maxLength={80}
            />
          </div>
        </div>
      </div>
    );
  }

  // 1–3★ Policy-safe flow: prioritize private feedback + immediate Reception alert,
  // while still providing a subtle direct Google link if configured.
  return (
    <div className="pt-4 border-t border-border/60 space-y-4">
      {submittedPrivate ? (
        <div className="flex items-start gap-2.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            Thank you — your feedback was sent straight to Front Desk for immediate resolution.
          </span>
        </div>
      ) : (
        <form onSubmit={handlePrivateSubmit} className="space-y-3.5">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-foreground">
              We want your stay to be perfect. What can we fix right away?
            </p>
            <p className="text-xs sm:text-sm text-muted-foreground">
              This message goes directly to our Front Desk team so we can resolve it promptly.
            </p>
          </div>

          {showRoomNumberInput && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="private-feedback-room"
                  className="block text-xs font-medium text-muted-foreground"
                >
                  Room No. (optional)
                </label>
                <Input
                  id="private-feedback-room"
                  value={roomNumber}
                  onChange={(e) => setRoomNumber(e.target.value)}
                  placeholder="e.g., 103"
                  className="h-11 text-base sm:text-sm"
                  maxLength={24}
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="private-feedback-name"
                  className="block text-xs font-medium text-muted-foreground"
                >
                  Your Name (optional)
                </label>
                <Input
                  id="private-feedback-name"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder="Your name"
                  className="h-11 text-base sm:text-sm"
                  maxLength={80}
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="private-feedback-phone"
                  className="block text-xs font-medium text-muted-foreground"
                >
                  Phone (optional)
                </label>
                <Input
                  id="private-feedback-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="10-digit mobile"
                  className="h-11 text-base sm:text-sm"
                  maxLength={24}
                />
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label
              htmlFor="private-feedback-text"
              className="block text-xs font-medium text-muted-foreground"
            >
              How can we help?
            </label>
            <Textarea
              id="private-feedback-text"
              rows={4}
              value={feedbackText}
              onChange={(e) => setFeedbackText(e.target.value)}
              placeholder="Share what went wrong so Reception can resolve it immediately..."
              className="text-base sm:text-sm leading-relaxed"
              required
            />
          </div>

          <Button
            type="submit"
            disabled={submittingPrivate || !feedbackText.trim()}
            className="w-full sm:w-auto h-11 px-5 gold-gradient text-charcoal text-sm font-semibold"
          >
            {submittingPrivate ? (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            ) : (
              <Send className="h-4 w-4 mr-2" />
            )}
            Send Privately to Front Desk
          </Button>
        </form>
      )}

      {googleReviewUrl && (
        <div className="pt-3 border-t border-border/50 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm text-muted-foreground">
          <span>Prefer to share publicly instead?</span>
          <a
            href={googleReviewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 py-1 hover:text-foreground underline underline-offset-4"
          >
            Or post directly on Google <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      )}
    </div>
  );
}

export function StarRatingPicker({
  stars,
  hoverStars,
  onHover,
  onSelect,
}: {
  stars: number;
  hoverStars: number;
  onHover: (v: number) => void;
  onSelect: (v: number) => void;
}) {
  const activeStars = hoverStars || stars;
  const label = activeStars > 0 ? STAR_LABELS[activeStars] : null;

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div
        className="flex items-center justify-center gap-1 sm:gap-2"
        role="group"
        aria-label="Stay rating"
      >
        {[1, 2, 3, 4, 5].map((value) => {
          const filled = value <= activeStars;
          return (
            <button
              key={value}
              type="button"
              onMouseEnter={() => onHover(value)}
              onMouseLeave={() => onHover(0)}
              onClick={() => onSelect(value)}
              aria-label={`Rate ${value} star${value > 1 ? "s" : ""}`}
              className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg transition-transform hover:scale-110 focus:outline-none focus:ring-2 focus:ring-gold/50"
            >
              <Star
                className={cn(
                  "h-9 w-9 sm:h-10 sm:w-10 transition-colors",
                  filled ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40",
                )}
              />
            </button>
          );
        })}
      </div>
      <div className="min-h-[20px] text-sm font-medium text-gold">
        {label ?? <span className="text-xs text-muted-foreground font-normal">Tap a star to begin</span>}
      </div>
    </div>
  );
}
