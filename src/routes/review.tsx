import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2, Phone, Sparkles } from "lucide-react";
import { Card } from "@/components/ui/card";
import {
  DEFAULT_PROPERTY_ID,
  getPropertyDisplayName,
  normalizePropertyId,
  resolvePropertyFromHost,
} from "@/lib/property-domain";
import { setBrowserTabBranding } from "@/lib/dynamic-favicon";
import {
  getPublicReviewContextFn,
  submitPublicReviewFeedbackFn,
} from "@/lib/review-assistant.functions";
import {
  AssistedReviewWriter,
  StarRatingPicker,
  type PrivateFeedbackSubmission,
} from "@/components/portal/assisted-review-writer";

type ReviewSearch = {
  property?: string;
  room?: string;
  source?: string;
};

export const Route = createFileRoute("/review")({
  validateSearch: (search: Record<string, unknown>): ReviewSearch => ({
    property: typeof search.property === "string" ? search.property : undefined,
    room: typeof search.room === "string" ? search.room : undefined,
    source: typeof search.source === "string" ? search.source : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Share Your Stay Experience" },
      { name: "description", content: "Quick stay feedback and review assistant." },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: PublicReviewPage,
});

function PublicReviewPage() {
  const { property, room, source } = Route.useSearch();
  const hostProperty =
    typeof window !== "undefined" ? resolvePropertyFromHost(window.location.hostname) : undefined;
  const resolvedPropertyId = normalizePropertyId(property ?? hostProperty ?? DEFAULT_PROPERTY_ID);

  const loadContext = useServerFn(getPublicReviewContextFn);
  const submitFeedback = useServerFn(submitPublicReviewFeedbackFn);

  const contextQ = useQuery({
    queryKey: ["public-review-context", resolvedPropertyId],
    queryFn: () => loadContext({ data: { property: resolvedPropertyId } }),
    staleTime: 300_000,
  });

  const propertyName = contextQ.data?.propertyName || getPropertyDisplayName(resolvedPropertyId);
  const googleReviewUrl = contextQ.data?.googleReviewUrl ?? null;

  useEffect(() => {
    setBrowserTabBranding(resolvedPropertyId, `Review · ${propertyName}`);
  }, [resolvedPropertyId, propertyName]);

  const [stars, setStars] = useState(0);
  const [hoverStars, setHoverStars] = useState(0);
  const [submittingPrivate, setSubmittingPrivate] = useState(false);
  const [submittedPrivate, setSubmittedPrivate] = useState(false);

  const normalizedSource: "nfc" | "qr" | "link" =
    source === "nfc" ? "nfc" : source === "qr" ? "qr" : "link";

  const handlePrivateSubmit = async (payload: PrivateFeedbackSubmission) => {
    if (submittingPrivate) return;
    setSubmittingPrivate(true);
    try {
      const res = await submitFeedback({
        data: {
          propertyId: resolvedPropertyId,
          rating: payload.stars,
          feedbackText: payload.feedbackText,
          roomNumber: payload.roomNumber || room || null,
          guestName: payload.guestName || null,
          phone: payload.phone || null,
          highlights: payload.highlights,
          source: normalizedSource,
        },
      });
      if (res?.rateLimited) {
        toast.info("We already received your recent feedback — please call Reception if urgent.");
        return;
      }
      setSubmittedPrivate(true);
      toast.success("Sent directly to Front Desk — our team will follow up right away.");
    } catch (err: any) {
      toast.error(err?.message ?? "Could not send feedback. Please contact Reception.");
    } finally {
      setSubmittingPrivate(false);
    }
  };

  return (
    <div className="min-h-screen bg-background flex items-start sm:items-center justify-center px-3.5 pt-6 pb-8 sm:px-4 sm:py-10">
      <div className="w-full max-w-lg space-y-4 sm:space-y-5">
        <div className="text-center space-y-1.5">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-gold/40 bg-gold-soft/20 px-3 py-1 text-xs font-medium text-gold">
            <Sparkles className="h-3.5 w-3.5" /> Guest Experience
          </div>
          <h1 className="font-display text-2xl sm:text-3xl text-foreground">{propertyName}</h1>
          <p className="text-sm text-muted-foreground">
            {room
              ? `Thank you for staying in Room ${room}. Tap a star below — it takes 15 seconds.`
              : "Thank you for visiting us. Tap a star below to share your experience in 15 seconds."}
          </p>
        </div>

        <Card className="p-4 sm:p-6 space-y-4 border-gold/30 shadow-lg">
          {contextQ.isLoading ? (
            <div className="flex items-center justify-center py-8 text-muted-foreground text-sm gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-gold" /> Loading review assistant…
            </div>
          ) : (
            <>
              <div className="space-y-2 text-center">
                <div className="text-sm font-medium text-foreground">How would you rate your stay?</div>
                <StarRatingPicker
                  stars={stars}
                  hoverStars={hoverStars}
                  onHover={setHoverStars}
                  onSelect={(v) => {
                    setStars(v);
                    if (v >= 4) setSubmittedPrivate(false);
                  }}
                />
              </div>

              {stars > 0 && (
                <AssistedReviewWriter
                  propertyId={resolvedPropertyId}
                  propertyName={propertyName}
                  googleReviewUrl={googleReviewUrl}
                  stars={stars}
                  defaultRoomNumber={room ?? ""}
                  showRoomNumberInput={true}
                  submittedPrivate={submittedPrivate}
                  submittingPrivate={submittingPrivate}
                  onSubmitPrivateFeedback={handlePrivateSubmit}
                />
              )}
            </>
          )}
        </Card>

        {contextQ.data?.phone && (
          <div className="text-center text-sm text-muted-foreground">
            Need immediate assistance?{" "}
            <a
              href={`tel:${contextQ.data.phone}`}
              className="inline-flex items-center gap-1.5 py-1.5 px-2 text-foreground font-medium hover:underline"
            >
              <Phone className="h-3.5 w-3.5 text-gold" /> Call Front Desk ({contextQ.data.phone})
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
