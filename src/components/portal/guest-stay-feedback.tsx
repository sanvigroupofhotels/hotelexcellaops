import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Loader2, Send, Star } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { DEFAULT_PROPERTY_ID, normalizePropertyId } from "@/lib/property-domain";
import { submitRoomServiceRequest } from "@/lib/portal.functions";

export const GOOGLE_REVIEW_URL =
  "https://search.google.com/local/writereview?placeid=ChIJH-C8eTZbOToRDi7ckoJipcQ";

export function isReviewBoosterEligible(params: {
  hasOpenComplaints: boolean;
  balanceDue: number;
  status?: string | null;
}): boolean {
  if (params.hasOpenComplaints) return false;
  if (Number(params.balanceDue || 0) > 0) return false;
  const st = String(params.status ?? "").trim();
  return st === "Checked-In" || st === "Checked-Out";
}

export function buildWhatsAppReviewRequestUrl(params: {
  phone?: string | null;
  guestName?: string | null;
  propertyName: string;
  reviewUrl: string;
}): string | null {
  const digits = String(params.phone ?? "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  const waDigits = digits.length === 10 ? `91${digits}` : digits;
  const greeting = params.guestName?.trim() ? `Hi ${params.guestName.trim()}, ` : "Hello, ";
  const msg = `${greeting}thank you for staying with ${params.propertyName}! If you enjoyed your stay, we'd love a quick 1-tap Google review:\n${params.reviewUrl}`;
  return `https://wa.me/${waDigits}?text=${encodeURIComponent(msg)}`;
}

export function getRoomFeedbackStorageKey(roomToken: string): string {
  return `heos_room_rated_${roomToken}`;
}

export function resolveFeedbackRouting(
  stars: number,
  opts?: { propertyId?: string | null; configuredReviewUrl?: string | null },
): {
  mode: "google_review" | "internal_appreciation" | "private_recovery";
  googleReviewUrl: string | null;
  priority: "normal" | "urgent";
} {
  if (stars >= 4) {
    const customUrl = String(opts?.configuredReviewUrl ?? "").trim();
    if (customUrl) {
      return {
        mode: "google_review",
        googleReviewUrl: customUrl,
        priority: "normal",
      };
    }
    const pid = opts?.propertyId ? normalizePropertyId(opts.propertyId) : DEFAULT_PROPERTY_ID;
    if (pid === DEFAULT_PROPERTY_ID) {
      return {
        mode: "google_review",
        googleReviewUrl: GOOGLE_REVIEW_URL,
        priority: "normal",
      };
    }
    return {
      mode: "internal_appreciation",
      googleReviewUrl: null,
      priority: "normal",
    };
  }
  return {
    mode: "private_recovery",
    googleReviewUrl: null,
    priority: "urgent",
  };
}

function readStoredRating(roomToken: string): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(getRoomFeedbackStorageKey(roomToken));
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  } catch {
    return null;
  }
}

function persistRating(roomToken: string, stars: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(getRoomFeedbackStorageKey(roomToken), String(stars));
  } catch {
    /* ignore storage errors */
  }
}

export function GuestStayFeedback({
  roomToken,
  roomNumber,
  propertyId,
  externalReviewUrl,
}: {
  roomToken: string;
  roomNumber: string;
  propertyId?: string;
  externalReviewUrl?: string | null;
}) {
  const submitFn = useServerFn(submitRoomServiceRequest);
  const { data: configuredUrl } = useQuery({
    queryKey: ["external-review-url", propertyId ?? DEFAULT_PROPERTY_ID],
    enabled: Boolean(propertyId) && externalReviewUrl === undefined,
    staleTime: 300_000,
    queryFn: async () => {
      const { data } = await supabase
        .from("app_settings" as any)
        .select("value")
        .eq("key", `external_review_url:${normalizePropertyId(propertyId)}`)
        .maybeSingle();
      const val = (data as any)?.value;
      return typeof val === "string" ? val : typeof val?.url === "string" ? val.url : null;
    },
  });
  const [storedRating, setStoredRating] = useState<number | null>(() => readStoredRating(roomToken));
  const [stars, setStars] = useState<number>(() => storedRating ?? 0);
  const [hoverStars, setHoverStars] = useState<number>(0);
  const [feedbackText, setFeedbackText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submittedPrivate, setSubmittedPrivate] = useState(false);

  const activeStars = hoverStars || stars;
  const routing =
    stars > 0
      ? resolveFeedbackRouting(stars, {
          propertyId,
          configuredReviewUrl: externalReviewUrl !== undefined ? externalReviewUrl : configuredUrl,
        })
      : null;

  const handleStarSelect = (value: number) => {
    setStars(value);
    if (value >= 4) {
      persistRating(roomToken, value);
      setStoredRating(value);
    }
  };

  const handlePrivateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = feedbackText.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await submitFn({
        data: {
          roomToken,
          itemKey: "service_recovery",
          quantity: 1,
          notes: `[${stars}/5 Stay Feedback] ${clean}`,
          requestSource: "guest_qr",
          priority: "urgent",
        },
      });
      persistRating(roomToken, stars);
      setStoredRating(stars);
      setSubmittedPrivate(true);
      setFeedbackText("");
      toast.success("Sent directly to Front Desk — our team is on it right away.");
    } catch (err: any) {
      toast.error(err?.message ?? "Could not send feedback. Please call Reception.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="p-5 space-y-3 border-gold/30">
      <div className="space-y-1">
        <h3 className="font-display text-base text-foreground">
          How is your stay in Room {roomNumber}?
        </h3>
        <p className="text-xs text-muted-foreground">
          Tap a star to share quick feedback with our team.
        </p>
      </div>

      <div className="flex items-center gap-1.5" role="group" aria-label="Stay rating">
        {[1, 2, 3, 4, 5].map((value) => {
          const filled = value <= activeStars;
          return (
            <button
              key={value}
              type="button"
              onMouseEnter={() => setHoverStars(value)}
              onMouseLeave={() => setHoverStars(0)}
              onClick={() => handleStarSelect(value)}
              aria-label={`Rate ${value} star${value > 1 ? "s" : ""}`}
              className="p-1.5 rounded-md transition-transform hover:scale-110 focus:outline-none focus:ring-2 focus:ring-gold/50"
            >
              <Star
                className={`h-6 w-6 transition-colors ${
                  filled ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40"
                }`}
              />
            </button>
          );
        })}
      </div>

      {routing?.mode === "google_review" && routing.googleReviewUrl && (
        <div className="rounded-lg border border-gold/40 bg-gold-soft/20 p-3.5 space-y-2.5">
          <p className="text-xs text-foreground">
            Thank you for the {stars}-star rating! We&apos;d be grateful if you shared your experience on Google.
          </p>
          <a
            href={routing.googleReviewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-semibold text-charcoal hover:opacity-90"
          >
            Share on Google Reviews <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      )}

      {routing?.mode === "internal_appreciation" && (
        <div className="flex items-center gap-2 rounded-lg border border-gold/40 bg-gold-soft/20 p-3.5 text-xs text-foreground">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-gold" />
          <span>
            Thank you for the {stars}-star rating! Our team appreciates your kind feedback and looks forward to serving you.
          </span>
        </div>
      )}

      {routing?.mode === "private_recovery" && (
        submittedPrivate || (storedRating !== null && storedRating <= 3) ? (
          <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              Thank you — your feedback was sent straight to Front Desk for immediate resolution.
            </span>
          </div>
        ) : (
          <form onSubmit={handlePrivateSubmit} className="space-y-2.5 pt-1">
            <p className="text-xs font-medium text-foreground">
              We want your stay to be perfect. What can we fix right away?
            </p>
            <Textarea
              rows={2}
              value={feedbackText}
              onChange={(e) => setFeedbackText(e.target.value)}
              placeholder="Tell us what went wrong so Front Desk can fix it immediately..."
              className="text-xs"
              required
            />
            <Button
              type="submit"
              size="sm"
              disabled={submitting || !feedbackText.trim()}
              className="gold-gradient text-charcoal gap-1.5"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Send to Front Desk
            </Button>
          </form>
        )
      )}
    </Card>
  );
}
