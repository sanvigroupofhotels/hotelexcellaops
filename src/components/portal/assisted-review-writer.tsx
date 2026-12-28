import { useEffect, useMemo, useState } from "react";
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
  const [selectedHighlights, setSelectedHighlights] = useState<string[]>([
    "clean_rooms",
    "courteous_staff",
  ]);
  const [language, setLanguage] = useState<ReviewLanguage>("en");
  const [staffShoutout, setStaffShoutout] = useState("");
  const [variationSeed, setVariationSeed] = useState(0);
  const [draft, setDraft] = useState(() =>
    buildFallbackReviewDraft({
      propertyName,
      stars: Math.max(4, stars),
      highlights: ["clean_rooms", "courteous_staff"],
      language: "en",
      variationSeed: 0,
    }),
  );
  const [draftEditedManually, setDraftEditedManually] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);

  // Private recovery form state (1–3 stars)
  const [feedbackText, setFeedbackText] = useState("");
  const [roomNumber, setRoomNumber] = useState(defaultRoomNumber);
  const [guestName, setGuestName] = useState("");
  const [phone, setPhone] = useState("");

  useEffect(() => {
    if (defaultRoomNumber && !roomNumber) setRoomNumber(defaultRoomNumber);
  }, [defaultRoomNumber, roomNumber]);

  const highlightKey = useMemo(() => selectedHighlights.join(","), [selectedHighlights]);

  // Keep fallback template synced automatically when user hasn't manually typed into the box
  useEffect(() => {
    if (stars < 4 || draftEditedManually) return;
    setDraft(
      buildFallbackReviewDraft({
        propertyName,
        stars,
        highlights: selectedHighlights,
        language,
        staffShoutout,
        variationSeed,
      }),
    );
  }, [propertyName, stars, highlightKey, language, staffShoutout, variationSeed, draftEditedManually]);

  const toggleHighlight = (id: string) => {
    setDraftEditedManually(false);
    setSelectedHighlights((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleGenerateAiDraft = async (nextSeed?: number) => {
    if (generating) return;
    const seed = nextSeed ?? variationSeed + 1;
    setVariationSeed(seed);
    setDraftEditedManually(false);
    setGenerating(true);
    try {
      const res = await generateDraft({
        data: {
          propertyId,
          stars,
          highlights: selectedHighlights,
          language,
          staffShoutout: staffShoutout.trim() || null,
          clientKey: getClientBucketKey(),
          variationSeed: seed,
        },
      });
      if (res?.draft) {
        setDraft(res.draft);
      }
      if (res?.rateLimited) {
        toast.info("Using quick template draft — feel free to edit before posting.");
      }
    } catch {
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
      <div className="rounded-lg border border-gold/40 bg-gold-soft/15 p-4 space-y-3.5">
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-gold" />
              Tap highlights to draft your review (editable)
            </p>
            <div className="flex items-center gap-1">
              {REVIEW_LANGUAGE_OPTIONS.map((lang) => (
                <button
                  key={lang.id}
                  type="button"
                  onClick={() => {
                    setDraftEditedManually(false);
                    setLanguage(lang.id);
                  }}
                  className={cn(
                    "px-2 py-0.5 rounded text-[11px] font-medium border transition-colors",
                    language === lang.id
                      ? "border-gold bg-gold-soft text-gold"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {lang.label}
                </button>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Pick what you liked, tweak the wording if you wish, then copy &amp; post on Google.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {REVIEW_HIGHLIGHT_OPTIONS.map((chip) => {
            const active = selectedHighlights.includes(chip.id);
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => toggleHighlight(chip.id)}
                className={cn(
                  "px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors",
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

        <Input
          value={staffShoutout}
          onChange={(e) => {
            setDraftEditedManually(false);
            setStaffShoutout(e.target.value);
          }}
          placeholder="Optional: shoutout to a staff member (e.g., Ramesh at Reception)"
          className="h-8 text-xs bg-background/80"
          maxLength={80}
        />

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">Your review draft</span>
            <button
              type="button"
              onClick={() => void handleGenerateAiDraft()}
              disabled={generating}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-gold hover:underline disabled:opacity-60"
            >
              {generating ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              {generating ? "Drafting..." : "Polish with AI"}
            </button>
          </div>
          <Textarea
            rows={3}
            value={draft}
            onChange={(e) => {
              setDraftEditedManually(true);
              setDraft(e.target.value);
            }}
            className="text-xs bg-background/90 leading-relaxed"
          />
        </div>

        {googleReviewUrl ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => void handleCopyAndOpenGoogle()}
              className="gold-gradient text-charcoal font-semibold text-xs h-9 px-4"
            >
              {copied ? <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
              Copy Draft &amp; Open Google Reviews
              <ExternalLink className="h-3.5 w-3.5 ml-1.5" />
            </Button>
          </div>
        ) : (
          <div className="flex items-start gap-2 rounded-md border border-border bg-background/60 px-3 py-2.5 text-xs text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-gold mt-0.5" />
            <span>
              Thank you for the {stars}-star rating! Google Review link is not configured for{" "}
              <strong className="text-foreground">{propertyName}</strong> yet — our team truly appreciates your kind words.
            </span>
          </div>
        )}
      </div>
    );
  }

  // 1–3★ Policy-safe flow: prioritize private feedback + immediate Reception alert,
  // while still providing a subtle direct Google link if configured.
  return (
    <div className="space-y-3 pt-1">
      {submittedPrivate ? (
        <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>
            Thank you — your feedback was sent straight to Front Desk for immediate resolution.
          </span>
        </div>
      ) : (
        <form onSubmit={handlePrivateSubmit} className="space-y-2.5">
          <p className="text-xs font-medium text-foreground">
            We want your stay to be perfect. Tell us what we can fix right away:
          </p>
          {showRoomNumberInput && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Input
                value={roomNumber}
                onChange={(e) => setRoomNumber(e.target.value)}
                placeholder="Room No. (optional, e.g. 103)"
                className="h-8 text-xs"
                maxLength={24}
              />
              <Input
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="Your Name (optional)"
                className="h-8 text-xs"
                maxLength={80}
              />
              <Input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Phone (optional)"
                className="h-8 text-xs"
                maxLength={24}
              />
            </div>
          )}
          <Textarea
            rows={3}
            value={feedbackText}
            onChange={(e) => setFeedbackText(e.target.value)}
            placeholder="Share what went wrong so Reception can resolve it immediately..."
            className="text-xs"
            required
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={submittingPrivate || !feedbackText.trim()}
              className="gold-gradient text-charcoal text-xs font-semibold"
            >
              {submittingPrivate ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
              ) : (
                <Send className="h-3.5 w-3.5 mr-1.5" />
              )}
              Send Privately to Front Desk
            </Button>
          </div>
        </form>
      )}

      {googleReviewUrl && (
        <div className="pt-1 border-t border-border/50 flex items-center justify-between text-[11px] text-muted-foreground">
          <span>Prefer to share publicly instead?</span>
          <a
            href={googleReviewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 hover:text-foreground underline underline-offset-2"
          >
            Or post directly on Google <ExternalLink className="h-3 w-3" />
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
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label="Stay rating">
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
            className="p-1.5 rounded-md transition-transform hover:scale-110 focus:outline-none focus:ring-2 focus:ring-gold/50"
          >
            <Star
              className={cn(
                "h-7 w-7 transition-colors",
                filled ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
